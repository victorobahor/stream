import type { APIMatch, Stream } from './types';
import { state } from './state';
import { h, reconcile } from './dom';
import { el, log, setHostImage } from './helpers';
import {
  capitalize,
  finishedMessage,
  formatCountdown,
  formatDay,
  formatSportLabel,
  formatStart,
  formatTime,
  getPosterUrl,
  isEPLMatch,
  isMatchLive,
  matchTitle,
  notStartedMessage,
  streamNames,
} from './format';
import {
  getMatchById,
  invalidateStreamsCache,
  loadMatches,
  loadStreams,
  pickPreferredStream,
  restOfMatches,
  sourceLabel,
} from './api';
import { renderMatchCard, sportLabel, titleContent } from './cards';
import { MAIN_PLAYER_KEY, playNativeHls, stopNativeHls } from './hlsPlayer';
import { currentListRoute, currentListTitle } from './home';
import { isPlaybackSuspended } from './mediaStop';
import { routeHref, type Navigation } from './router';
import { byChannel, byStartTime, isChannel, mayStillOpen } from './schedule';
import { announce } from './toast';
import { currentView, focusHeading, setTitle, showView } from './views';

/** Embeds that already failed for this match, so failover never tries one twice. */
const failedEmbeds = new Set<string>();
let availableStreams: Stream[] = [];
/** Newest stream-list request and newest playback attempt; older ones are ignored. */
let listRequestId = 0;
let attemptId = 0;

// ── Stage: the picture, or what is happening instead ──

interface StageAction {
  label: string;
  /** Either a page to open or something to do here. */
  href?: string;
  run?: () => void;
}

/** After this long, say that waiting is normal. */
const SLOW_MS = 10_000;
const COUNTDOWN_TICK_MS = 15_000;

let slowTimer: ReturnType<typeof setTimeout> | undefined;
let countdownTimer: ReturnType<typeof setInterval> | undefined;

function setText(id: string, text: string): void {
  const node = el(id);
  if (node && node.textContent !== text) node.textContent = text;
}

function setStage(mode: 'message' | 'loading' | 'picture' | 'none'): void {
  clearTimeout(slowTimer);
  clearInterval(countdownTimer);
  const stage = el('player-container');
  if (!stage) return;
  // Pressing a button on the stage removes it; keep the keyboard's place here.
  if (el('player-actions')?.contains(document.activeElement)) stage.focus({ preventScroll: true });
  stage.dataset.stage = mode;
  stage.classList.toggle('hidden', mode === 'none');
  el('player-placeholder')?.classList.toggle('hidden', mode !== 'message');
  el('player-loading')?.classList.toggle('hidden', mode !== 'loading');
  // Controls under a "connecting" message would look usable and not be.
  const video = el('stream-video') as HTMLVideoElement | null;
  if (video) video.controls = mode === 'picture';
}

function actionButtons(actions: StageAction[]): HTMLElement[] {
  return actions.map(({ label, href, run }, i) => {
    const className = i === 0 ? 'btn btn-primary' : 'btn';
    const node = href ? h('a', { class: className, href }, label) : h('button', { type: 'button', class: className }, label);
    if (run) node.addEventListener('click', run);
    return node;
  });
}

function showLoading(text: string): void {
  setStage('loading');
  const say = (message: string) => {
    setText('player-loading-text', message);
    announce(message);
  };
  say(text);
  slowTimer = setTimeout(() => {
    if (currentView() === 'player') say('Still connecting. Some streams take up to a minute.');
  }, SLOW_MS);
}

function showMessage(text: string, options: { title?: string; actions?: StageAction[] } = {}): void {
  const { title = '', actions = [] } = options;
  setStage('message');
  setText('player-message-title', title);
  setText('player-message-text', text);
  el('player-actions')?.replaceChildren(...actionButtons(actions));
  announce(title ? `${title}. ${text}` : text);
}

function showPlaybackError(reason?: string): void {
  const match = state.currentMatch;
  const hasAlternatives = (match?.sources.length ?? 0) > 1 || availableStreams.length > 1;
  const retry: StageAction = { label: 'Try again', run: restart };
  showMessage(
    reason ?? (hasAlternatives
      ? 'This stream could not be played right now. Try another one below, or try again in a moment.'
      : 'This stream could not be played right now. Try again in a moment.'),
    { actions: finishedMessage(match) ? [{ label: 'See what’s on now', href: '/' }, retry] : [retry] },
  );
}

/** Before the match: count down instead of trying streams that cannot be open yet. */
function showWaiting(match: APIMatch, triedStream = false): void {
  const words = () => {
    const countdown = formatCountdown(match.date) ?? 'soon';
    const start = formatStart(match.date);
    const isTomorrow = countdown === 'tomorrow';
    return {
      title: `Starts ${isTomorrow ? start : countdown}`,
      text: [
        triedStream ? 'That stream isn’t open yet.' : '',
        isTomorrow ? '' : `${capitalize(start.replace(/^on /, ''))}.`,
        'Streams usually open shortly before the start.',
      ].filter(Boolean).join(' '),
    };
  };
  const { title, text } = words();
  showMessage(text, { title });

  countdownTimer = setInterval(() => {
    if (currentView() !== 'player') {
      clearInterval(countdownTimer);
      return;
    }
    if (notStartedMessage(match)) {
      const next = words();
      setText('player-message-title', next.title);
      setText('player-message-text', next.text);
      return;
    }
    showMessage('The stream may be open already.', {
      title: 'Starting soon',
      actions: [{ label: 'Watch now', run: restart }],
    });
  }, COUNTDOWN_TICK_MS);
}

/** Browsers hold sound back until the first click on a site, as after opening a shared link. */
function askToPlay(video: HTMLVideoElement, isCurrent: () => boolean): void {
  showMessage('Your browser waits for a click or tap before it plays sound.', {
    title: 'Ready to play',
    actions: [{ label: 'Play', run: () => void video.play().catch(() => {}) }],
  });
  // Not on the button: a keyboard's play key starts it too.
  video.addEventListener('playing', () => { if (isCurrent()) setStage('picture'); }, { once: true });
}

/** Open the match's provider at `index`, forgetting what failed before. */
function openSource(index: number): void {
  const match = state.currentMatch;
  if (!match) return;
  failedEmbeds.clear();
  state.activeSourceIndex = index;
  if (notStartedMessage(match)) showWaiting(match);
  void loadSource();
}

/** Start over from the first provider. */
function restart(): void {
  openSource(0);
}

// ── Stream list ──

function renderProviders(match: APIMatch): void {
  const bar = el('source-bar');
  if (!bar) return;
  // With one provider there is nothing to choose.
  const sources = match.sources.length > 1 ? match.sources : [];
  bar.classList.toggle('hidden', sources.length === 0);
  bar.replaceChildren(...sources.map((source, i) => {
    const chip = h('button', { type: 'button', class: 'source-chip', 'aria-pressed': 'false' }, sourceLabel(source.source));
    chip.addEventListener('click', () => {
      if (i === state.activeSourceIndex) return;
      stopNativeHls(MAIN_PLAYER_KEY);
      openSource(i);
    });
    return chip;
  }));
}

function markPressed(parentId: string, index: number): void {
  Array.from(el(parentId)?.children ?? []).forEach((button, i) => {
    button.classList.toggle('active', i === index);
    button.setAttribute('aria-pressed', String(i === index));
  });
}

function renderStreamTabs(streams: Stream[]): void {
  const names = streamNames(streams);
  el('stream-tabs')?.replaceChildren(...streams.map((stream, i) => {
    const tab = h('button', { type: 'button', class: 'stream-tab', 'aria-pressed': 'false' }, names[i]);
    tab.addEventListener('click', () => {
      // Choosing by hand is a fresh start, even for a stream that failed before.
      failedEmbeds.clear();
      playStream(stream);
    });
    return tab;
  }));
  setText('stream-count', streams.length ? `${streams.length} stream${streams.length === 1 ? '' : 's'}` : 'Streams');
}

/** List the active provider's streams, then play the best one unless the match is still to come. */
async function loadSource(loadingText = 'Finding streams…'): Promise<void> {
  const match = state.currentMatch;
  const source = match?.sources[state.activeSourceIndex];
  if (!match) return;
  const requestId = ++listRequestId;
  const isWaiting = !!notStartedMessage(match);
  attemptId++;
  state.selectedStream = null;
  availableStreams = [];
  // The buttons are about to be replaced; keep the keyboard's place on the page.
  if (el('stream-tabs')?.contains(document.activeElement)) el('player-container')?.focus({ preventScroll: true });
  renderStreamTabs([]);
  markPressed('source-bar', state.activeSourceIndex);
  el('no-streams')?.classList.add('hidden');
  if (!isWaiting) showLoading(loadingText);

  let streams: Stream[] = [];
  let couldNotLoad = false;
  if (source) {
    el('streams-loading')?.classList.remove('hidden');
    try {
      streams = (await loadStreams(source.source, source.id, source.category)).filter(s => !!s?.embedUrl);
    } catch (err) {
      log('warn', `Stream list failed for ${source.source}/${source.id}:`, err);
      couldNotLoad = true;
    }
    // The viewer has moved on, or picked another provider meanwhile.
    if (requestId !== listRequestId || state.currentMatch !== match) return;
    el('streams-loading')?.classList.add('hidden');
  }

  if (streams.length === 0) {
    if (source) invalidateStreamsCache(source.source, source.id, source.category);
    if (tryNextSource()) return;
    el('no-streams')?.classList.remove('hidden');
    if (isWaiting) return;
    showPlaybackError(couldNotLoad
      ? 'The stream provider isn’t answering. Try again in a moment.'
      : finishedMessage(match) ?? 'No stream is available for this match yet. Check back shortly.');
    return;
  }

  availableStreams = streams;
  renderStreamTabs(streams);
  if (isWaiting) return;
  const best = pickPreferredStream(streams.filter(s => !failedEmbeds.has(s.embedUrl)));
  if (best) playStream(best);
  else if (!tryNextSource()) showPlaybackError();
}

/** Move to the match's next provider. False when there are none left. */
function tryNextSource(): boolean {
  const match = state.currentMatch;
  const next = state.activeSourceIndex + 1;
  if (!match || next >= match.sources.length) return false;
  const failed = match.sources[state.activeSourceIndex];
  invalidateStreamsCache(failed.source, failed.id, failed.category);
  state.activeSourceIndex = next;
  void loadSource(`${sourceLabel(failed.source)} isn’t working. Trying ${sourceLabel(match.sources[next].source)}…`);
  return true;
}

// ── Playback ──

function setMediaSession(match: APIMatch): void {
  if (!('mediaSession' in navigator)) return;
  const poster = getPosterUrl(match);
  navigator.mediaSession.metadata = new MediaMetadata({
    title: matchTitle(match),
    artist: match.league || formatSportLabel(match.category),
    artwork: poster ? [{ src: poster }] : [],
  });
}

function playStream(stream: Stream, loadingText = 'Connecting to stream…'): void {
  const match = state.currentMatch;
  const video = el('stream-video') as HTMLVideoElement | null;
  if (!match || !video) return;
  const attempt = ++attemptId;
  const isCurrent = () => attempt === attemptId && state.currentMatch === match && !isPlaybackSuspended();
  state.selectedStream = stream;
  markPressed('stream-tabs', availableStreams.indexOf(stream));
  stopNativeHls(MAIN_PLAYER_KEY);
  showLoading(loadingText);

  let unavailableReason: string | undefined;
  const failed = () => {
    if (!isCurrent()) return;
    failedEmbeds.add(stream.embedUrl);
    const source = match.sources[state.activeSourceIndex];
    if (source) invalidateStreamsCache(source.source, source.id, source.category);
    // Before kick-off every stream misses the same way; cycling through them
    // only burns server time and ends on a misleading error.
    if (notStartedMessage(match)) {
      markPressed('stream-tabs', -1);
      showWaiting(match, true);
      return;
    }
    const next = pickPreferredStream(availableStreams.filter(s => !failedEmbeds.has(s.embedUrl)));
    if (next) playStream(next, 'That stream didn’t start. Trying another…');
    else if (!tryNextSource()) showPlaybackError(finishedMessage(match) ?? unavailableReason);
  };

  void playNativeHls(stream.embedUrl, {
    key: MAIN_PLAYER_KEY,
    video,
    onReady: () => {
      if (!isCurrent()) return;
      setMediaSession(match);
      if (video.paused) {
        askToPlay(video, isCurrent);
        return;
      }
      setStage('picture');
      announce('Playing');
    },
    onError: failed,
    onUnavailable: message => { unavailableReason = message; },
  }).then(ok => { if (!ok) failed(); }).catch(failed);
}

// ── Match details ──

function renderMeta(match: APIMatch): void {
  const channel = isChannel(match);
  const meta: Node[] = [];
  if (isMatchLive(match)) meta.push(h('span', { class: 'chip chip-live' }, 'Live'));
  if (!channel) {
    meta.push(h('time', { datetime: new Date(match.date).toISOString() }, `${formatDay(match.date)} at ${formatTime(match.date)}`));
  }
  meta.push(sportLabel(match.category));
  const league = match.league || (isEPLMatch(match) ? 'Premier League' : '');
  if (league) meta.push(h('span', {}, league));
  el('player-meta')?.replaceChildren(...meta);
}

function renderMatchInfo(match: APIMatch): void {
  el('player-teams')?.replaceChildren(...titleContent(match));
  renderMeta(match);
  const poster = el('player-poster') as HTMLImageElement | null;
  if (poster) {
    const url = getPosterUrl(match);
    poster.classList.toggle('hidden', !url);
    if (url) setHostImage(poster, url, () => poster.classList.add('hidden'));
  }
}

const RELATED_LIMIT = 8;

/** What else to watch: the same sport first, on now before later, and channels last. */
function pickRelated(match: APIMatch | null, now: number): APIMatch[] {
  const rank = (m: APIMatch) => {
    const live = isMatchLive(m, now);
    if (match && m.category === match.category) return live ? 0 : 1;
    if (!live) return 4;
    return isChannel(m, now) ? 3 : 2;
  };
  return state.allMatches
    .filter(m => m.id !== match?.id && (isMatchLive(m, now) || mayStillOpen(m, now)))
    .sort((a, b) => rank(a) - rank(b) || (isChannel(a, now) && isChannel(b, now) ? byChannel(now)(a, b) : byStartTime(a, b)))
    .slice(0, RELATED_LIMIT);
}

function renderRelated(match: APIMatch | null): void {
  const list = el('related-list');
  if (!list) return;
  const now = Date.now();
  const related = pickRelated(match, now);
  el('related')?.classList.toggle('hidden', related.length === 0);
  reconcile(list, related, m => m.id, (m, item) => {
    const card = renderMatchCard(m, { now, withDay: true }, item?.firstElementChild as HTMLElement | undefined);
    return item ?? h('li', {}, card);
  });
}

/** Everything that needs a real match: hidden while loading, and when there is none. */
function setDetailsVisible(visible: boolean): void {
  for (const id of ['player-meta', 'stream-selector']) el(id)?.classList.toggle('hidden', !visible);
  if (!visible) el('player-poster')?.classList.add('hidden');
  el('player-missing')?.replaceChildren();
}

/** Runs every minute, from memory: "Live" and "in 5 min" stay true while someone watches. */
export function refreshWatch(): void {
  const match = state.currentMatch;
  if (!match) return;
  renderMeta(match);
  renderRelated(match);
}

function openMatch(match: APIMatch): void {
  state.currentMatch = match;
  setTitle(matchTitle(match));
  setDetailsVisible(true);
  renderMatchInfo(match);
  renderProviders(match);
  renderRelated(match);
  openSource(0);
}

function showWithoutMatch(heading: string): void {
  setTitle(heading);
  setText('player-teams', heading);
  setDetailsVisible(false);
}

/** No match to show: say so under the heading, instead of on an empty stage. */
function showMissing(heading: string, text: string, actions: StageAction[]): void {
  setStage('none');
  showWithoutMatch(heading);
  el('player-missing')?.replaceChildren(h('p', {}, text), h('div', { class: 'player-actions' }, ...actionButtons(actions)));
  announce(`${heading}. ${text}`);
}

function outageText(): string {
  if (!navigator.onLine) return 'You’re offline. Reconnect, then try again.';
  return !state.loadFailed && state.missingProviders.length === 1
    ? `${state.missingProviders[0]} isn’t answering, and it may be the one that has this match. Try again in a moment.`
    : 'The match providers aren’t answering. Try again in a moment.';
}

/** Route handler for `/watch/<id>`, including links opened directly. */
export async function showWatch(matchId: string, navigation: Navigation): Promise<void> {
  showView('player');
  window.scrollTo(0, 0);
  const back = el('player-back') as HTMLAnchorElement | null;
  if (back) back.href = routeHref(currentListRoute());
  setText('player-back-label', currentListTitle());

  if (!getMatchById(matchId)) {
    showWithoutMatch('Loading match…');
    el('related')?.classList.add('hidden');
    showLoading('Finding this match…');
    try {
      await loadMatches();
      if (!getMatchById(matchId)) await restOfMatches();
    } catch (err) {
      log('warn', 'Failed to load matches:', err);
    }
    if (!navigation.isCurrent()) return;
  }

  const match = getMatchById(matchId);
  if (match) {
    openMatch(match);
  } else if (state.loadFailed || state.missingProviders.length > 0) {
    // Only a complete list can tell that a match is gone.
    showMissing('This match didn’t load', outageText(), [
      {
        label: 'Try again',
        run: () => {
          // The button goes away meanwhile, and this is no longer the page load it began as.
          focusHeading('player');
          void showWatch(matchId, { ...navigation, type: 'replace' });
        },
      },
      ...(state.allMatches.length ? [{ label: 'See what’s on now', href: '/' }] : []),
    ]);
    renderRelated(null);
  } else {
    showMissing('This match isn’t listed any more', 'It may have finished, or the provider may have taken it down.', [
      { label: 'See what’s on now', href: '/' },
      { label: 'All matches', href: '/all' },
    ]);
    renderRelated(null);
  }
  // A reload keeps the browser's own starting point; a click moves to the new page.
  if (navigation.type !== 'load') focusHeading('player');
}
