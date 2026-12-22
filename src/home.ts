import type { APIMatch, Category } from './types';
import { state } from './state';
import { loadMatches } from './api';
import { h, keepFocus, reconcile } from './dom';
import { el, filterMatchesByCategory, filterMatchesBySearch, log } from './helpers';
import { formatCountdown, formatSportLabel, formatStart, formatTime, getPosterUrl, getSportEmoji, matchTitle, plural } from './format';
import { CHANNELS_SPORT, filterBySport, groupMatches, nextUp, upcomingMatches, type MatchSection } from './schedule';
import { renderMatchCard, renderScheduleRow } from './cards';
import { ALL_SPORTS, renderSportChips, syncSportChips } from './chips';
import { listRoute, navigate, rememberPlace, replaceAddress, routeHref, watchHref, type ListRoute, type Navigation } from './router';
import { focusHeading, setTitle, showView, currentView } from './views';
import { announce } from './toast';

const TITLES: Record<Category, string> = {
  live: 'Live matches',
  all: 'All matches',
  today: 'Today’s matches',
  popular: 'Popular matches',
};

/** Cards drawn at first, and added by each "Show more". */
const PAGE_SIZE = 60;
/** Lists older than this are refreshed when a tab is opened. */
export const REFRESH_MS = 60_000;
const UP_NEXT_LIMIT = 8;
const ELSEWHERE_LIMIT = 12;
/** Artwork on the first screen; the rest waits until it is scrolled near. */
const EAGER_CARDS = 4;

let limit = PAGE_SIZE;

/** The list on screen now, or the last one before a match was opened. */
export function currentListRoute(): ListRoute {
  return listRoute(state.currentCategory, { sport: state.currentSport, query: state.searchQuery });
}

export function currentListTitle(): string {
  return TITLES[state.currentCategory];
}

// ── Selecting ──

function selectMatches(now: number): APIMatch[] {
  // Channels have no kick-off, so Today and Popular would always hide them.
  const category = state.currentSport === CHANNELS_SPORT && state.currentCategory !== 'live' ? 'all' : state.currentCategory;
  const inTab = filterMatchesByCategory(state.allMatches, category, now);
  return filterMatchesBySearch(filterBySport(inTab, state.currentSport, now), state.searchQuery);
}

/** The first `count` matches across sections, dropping sections that end up empty. */
function takeFirst(sections: MatchSection[], count: number): MatchSection[] {
  let left = count;
  return sections.flatMap(section => {
    const matches = section.matches.slice(0, Math.max(0, left));
    left -= section.matches.length;
    return matches.length ? [{ ...section, matches }] : [];
  });
}

// ── Rendering ──

function countMatches(sections: MatchSection[]): number {
  return sections.reduce((sum, section) => sum + section.matches.length, 0);
}

/** Channels are counted apart: two of them are not "2 matches". */
function countLabel(sections: MatchSection[]): string {
  const total = countMatches(sections);
  if (state.searchQuery) return plural(total, 'result');
  const channels = countMatches(sections.filter(section => section.kind === 'channels'));
  const matches = total - channels;
  const isLive = state.currentCategory === 'live';
  const parts = [
    matches ? (isLive ? `${matches} live` : plural(matches, 'match', 'matches')) : '',
    channels ? plural(channels, 'channel') : '',
  ].filter(Boolean);
  return parts.join(' · ') || (isLive ? 'Nothing on air' : '0 matches');
}

function renderSection(section: MatchSection, total: number, now: number, firstCard: number, existing?: HTMLElement): HTMLElement {
  const isChannels = section.kind === 'channels';
  const node = existing ?? h('section', { class: 'match-section', 'data-kind': section.kind },
    h('div', { class: 'section-heading' }, h('h2', {}), h('span', {}), isChannels && h(
      'a',
      { class: 'text-link', href: routeHref(listRoute('live', { sport: CHANNELS_SPORT })) },
      'See all',
      h('span', { class: 'visually-hidden' }, ' channels'),
    )),
    h('ul', { role: 'list', class: `card-grid ${isChannels ? 'card-grid-channels' : 'card-grid-events'}` }),
  );
  // Beside "Up next", small screens keep the channels to one row so it is not pushed out of sight.
  node.classList.toggle('is-shelf', isChannels && hasUpNext());
  // The page heading already says "24/7 Channels" when that is the filter.
  node.firstElementChild!.classList.toggle('visually-hidden', isChannels && state.currentSport === CHANNELS_SPORT);
  const [heading, count] = node.firstElementChild!.children;
  if (heading.textContent !== section.title) heading.textContent = section.title;
  if (count.textContent !== String(total)) count.textContent = String(total);

  let index = firstCard;
  reconcile(node.lastElementChild as HTMLElement, section.matches, match => match.id, (match, item) => {
    const position = index++;
    const options = { now, eager: position < EAGER_CARDS, priority: position === 0 };
    const card = renderMatchCard(match, options, item?.firstElementChild as HTMLElement | undefined);
    return item ?? h('li', {}, card);
  });
  return node;
}

function renderSections(sections: MatchSection[], now: number): void {
  const grid = el('matches-grid');
  if (!grid) return;
  const visible = takeFirst(sections, limit);
  const totals = new Map(sections.map(section => [section.key, section.matches.length]));
  let firstCard = 0;
  reconcile(grid, visible, section => `${section.key}:${section.kind}`, (section, existing) => {
    const node = renderSection(section, totals.get(section.key) ?? 0, now, firstCard, existing);
    firstCard += section.matches.length;
    return node;
  });
  grid.classList.toggle('hidden', visible.length === 0);

  const hidden = countMatches(sections) - limit;
  const more = el('show-more');
  if (more) {
    more.classList.toggle('hidden', hidden <= 0);
    more.textContent = `Show ${Math.min(PAGE_SIZE, hidden)} more`;
  }
}

function sportName(): string {
  return state.currentSport === ALL_SPORTS ? '' : formatSportLabel(state.currentSport).toLowerCase();
}

/** What the search finds outside the tab that is open. */
function searchElsewhere(shown: MatchSection[]): APIMatch[] {
  if (!state.searchQuery) return [];
  const inTab = new Set(shown.flatMap(section => section.matches.map(m => m.id)));
  return filterMatchesBySearch(state.allMatches, state.searchQuery).filter(m => !inTab.has(m.id));
}

/** What to say when a tab has nothing to watch, and where to go from there. */
function emptyMessage(elsewhere: number): { heading: string; text: string } {
  if (state.searchQuery) {
    if (elsewhere === 0) {
      return { heading: `No matches for “${state.searchQuery}”`, text: 'Check the spelling, or try a team, league or sport.' };
    }
    const place = { live: 'on air', today: 'today', popular: 'in Popular', all: 'here' }[state.currentCategory];
    const found = elsewhere === 1 ? 'There is 1 match' : `There are ${elsewhere} matches`;
    return { heading: `Nothing ${place} for “${state.searchQuery}”`, text: `${found} in the full schedule.` };
  }
  if (state.currentSport === CHANNELS_SPORT) {
    return { heading: 'No channels on air right now', text: 'They usually come back within a few hours.' };
  }
  const sport = sportName();
  const what = sport ? `${sport} ` : '';
  if (state.currentCategory === 'live') {
    return { heading: `No live ${what}matches right now`, text: '' };
  }
  if (state.currentCategory === 'today') return { heading: `No ${what}matches today`, text: '' };
  if (state.currentCategory === 'popular') return { heading: `No popular ${what}matches right now`, text: '' };
  return { heading: `No ${what}matches listed right now`, text: 'New matches are added as they are announced.' };
}

/** The emptiness notice. It stays up beside the 24/7 channels as long as there is no match. */
function renderEmpty(sections: MatchSection[], now: number): void {
  const box = el('empty-state');
  if (!box) return;
  const hasMatches = sections.some(section => section.kind !== 'channels');
  const onlyChannelsWanted = state.currentSport === CHANNELS_SPORT || !!state.searchQuery;
  const isEmpty = sections.length === 0 || (!hasMatches && !onlyChannelsWanted);
  box.classList.toggle('hidden', !isEmpty);
  if (!isEmpty) {
    box.replaceChildren();
    return;
  }

  const elsewhere = searchElsewhere(sections).length;
  const { heading, text } = emptyMessage(elsewhere);
  const next = state.searchQuery || state.currentCategory === 'all'
    ? undefined
    : upcomingMatches(filterBySport(state.allMatches, state.currentSport, now), now).find(m => m.date > now);

  const details = h('div', { class: 'next-details' }, h('h2', {}, heading));
  if (next) {
    const countdown = formatCountdown(next.date, now);
    // "Starts tomorrow at 19:00" already says when.
    const start = [formatStart(next.date, now), countdown === 'tomorrow' ? '' : countdown].filter(Boolean).join(', ');
    details.append(
      h('p', { class: 'next-match' },
        h('span', {}, 'Next up'),
        h('strong', {}, matchTitle(next)),
        h('span', {}, `Starts ${start}`),
      ),
      h('a', { class: 'btn btn-primary', href: watchHref(next.id) }, 'View match'),
    );
  } else if (text) {
    details.append(h('p', {}, text));
  }
  if (elsewhere) {
    details.append(h('a', { class: 'btn btn-primary', href: routeHref(listRoute('all', { query: state.searchQuery })) }, 'See every result'));
  } else if (state.searchQuery) {
    const cleared = listRoute(state.currentCategory, { sport: state.currentSport });
    details.append(h('a', { class: 'btn', href: routeHref(cleared) }, 'Clear search'));
  } else if (!next && (state.currentCategory !== 'all' || sportName())) {
    details.append(h('a', { class: 'btn', href: '/all' }, 'See all matches'));
  }

  const poster = next && getPosterUrl(next);
  const fresh = [details, ...(poster ? [h('img', { class: 'next-art', src: poster, alt: '', width: 320, height: 180 })] : [])];
  // Minute-by-minute refreshes should not rebuild a button someone is about to press.
  const unchanged = box.children.length === fresh.length && fresh.every((node, i) => node.isEqualNode(box.children[i]));
  if (unchanged) return;
  const hadFocus = box.contains(document.activeElement);
  box.replaceChildren(...fresh);
  if (hadFocus) box.querySelector<HTMLElement>('.btn')?.focus({ preventScroll: true });
}

/** Live lists what is coming too, unless the viewer asked for something narrower. */
function hasUpNext(): boolean {
  return state.currentCategory === 'live' && state.currentSport !== CHANNELS_SPORT && !state.searchQuery;
}

/** Beside Live: what is coming. While searching: matches the current tab leaves out. */
function renderSchedule(shown: MatchSection[], now: number): void {
  const aside = el('schedule');
  const list = el('schedule-list');
  if (!aside || !list) return;

  let title = 'Up next';
  let rows: APIMatch[] = [];
  let link: { label: string; route: ListRoute } | null = null;
  if (state.searchQuery) {
    title = 'Also in the schedule';
    rows = groupMatches(searchElsewhere(shown), now).flatMap(section => section.matches).slice(0, ELSEWHERE_LIMIT);
    // With nothing in this tab, the notice beside this list already has that button.
    if (shown.length) link = { label: 'See every result', route: listRoute('all', { query: state.searchQuery }) };
  } else if (hasUpNext()) {
    rows = nextUp(filterBySport(state.allMatches, state.currentSport, now), UP_NEXT_LIMIT, now);
    link = { label: 'Full schedule', route: listRoute('all', { sport: state.currentSport }) };
  }

  aside.classList.toggle('hidden', rows.length === 0);
  const heading = el('schedule-title');
  if (heading) heading.textContent = title;
  const anchor = el('schedule-link') as HTMLAnchorElement | null;
  anchor?.classList.toggle('hidden', !link);
  if (anchor && link) {
    anchor.href = routeHref(link.route);
    anchor.textContent = link.label;
  }
  reconcile(list, rows, match => match.id, (match, item) => {
    const row = renderScheduleRow(match, now);
    if (!item) return h('li', {}, row);
    const before = item.firstElementChild!;
    if (!before.isEqualNode(row)) before.replaceChildren(...row.childNodes);
    return item;
  });
}

/** Draw the current tab from the catalog in memory. */
export function renderList(options: { announceCount?: boolean } = {}): void {
  if (!state.matchesLoadedAt) return;
  const now = Date.now();
  const sections = groupMatches(selectMatches(now), now);
  const view = el('home-view')!;
  const hadFocus = view.contains(document.activeElement);
  renderSportsBar();
  el('skeleton-grid')?.classList.add('hidden');
  el('error-state')?.classList.add('hidden');
  renderNote();
  keepFocus(view, '#matches-grid a, #schedule-list a', link => link.getAttribute('href'), () => {
    renderEmpty(sections, now);
    renderSections(sections, now);
    renderSchedule(sections, now);
  });
  // The error, the notice or the last match may have gone from under the keyboard.
  const focused = document.activeElement;
  if (hadFocus && (!view.contains(focused) || focused?.closest('.hidden'))) focusHeading('home');
  const label = countLabel(sections);
  const count = el('match-count');
  if (count) count.textContent = label;
  if (!options.announceCount) return;
  const elsewhere = sections.length ? 0 : searchElsewhere(sections).length;
  announce(elsewhere ? `${label}, ${plural(elsewhere, 'match', 'matches')} in the full schedule` : label);
}

function renderTitle(): void {
  const sport = state.currentSport;
  // Channels are not matches, and are the same in every tab.
  const title = sport === CHANNELS_SPORT ? '' : TITLES[state.currentCategory];
  const label = sport === ALL_SPORTS ? '' : formatSportLabel(sport);
  el('section-title')?.replaceChildren(
    title,
    title && label ? ': ' : '',
    ...(label ? [h('span', { 'aria-hidden': 'true' }, getSportEmoji(sport)), ` ${label}`] : []),
  );
  setTitle([title, label].filter(Boolean).join(': '));
}

/** Point the tabs, chips and search field at the list on screen. */
function syncControls(navigation?: Navigation): void {
  const { currentCategory: category, currentSport: sport, searchQuery: query } = state;
  document.querySelectorAll<HTMLAnchorElement>('.tab').forEach(tab => {
    const tabCategory = tab.dataset.category as Category;
    const isCurrent = tabCategory === category;
    tab.classList.toggle('active', isCurrent);
    if (isCurrent) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
    // The chosen sport carries over, so Football stays Football from Live to Today.
    tab.href = routeHref(listRoute(tabCategory, { sport }));
  });
  syncSportChips(el('sports-bar'), sport);
  const input = el('search-input') as HTMLInputElement | null;
  if (input && navigation?.type !== 'replace') input.value = query;
  renderTitle();
}

/** Drawn with every list: which sports have matches, and their names, can both change. */
function renderSportsBar(): void {
  renderSportChips(el('sports-bar'), {
    chipClass: 'sport-chip',
    allLabel: 'All Sports',
    withEmoji: true,
    activeId: state.currentSport,
    onSelect: sport => navigate(listRoute(state.currentCategory, { sport, query: state.searchQuery })),
  });
  renderTitle();
}

// ── Loading ──

function showLoading(): void {
  for (const id of ['matches-grid', 'empty-state', 'error-state', 'schedule', 'show-more']) el(id)?.classList.add('hidden');
  el('skeleton-grid')?.classList.remove('hidden');
  const count = el('match-count');
  if (count) count.textContent = 'Loading…';
}

/** What the viewer should know about the list on screen: it is old, or half of it is missing. */
function noteText(): string {
  if (state.loadFailed) return `Couldn’t refresh. Showing matches from ${formatTime(state.matchesLoadedAt)}. `;
  if (state.missingProviders.length === 0) return '';
  return `Some matches are missing because ${state.missingProviders.join(' and ')} isn’t answering. `;
}

function renderNote(): void {
  const note = el('list-stale');
  const text = noteText();
  // Another failed refresh changes nothing here, and someone may be on the button.
  if (!note || (note.firstChild?.textContent ?? '') === text) return;
  const hadFocus = note.contains(document.activeElement);
  note.classList.toggle('hidden', !text);
  note.replaceChildren(...(text ? [text, h('button', { type: 'button', 'data-action': 'retryLoad' }, 'Try again')] : []));
  if (text) announce(text);
  if (hadFocus) note.querySelector('button')?.focus();
}

function showLoadError(): void {
  el('skeleton-grid')?.classList.add('hidden');
  el('error-state')?.classList.remove('hidden');
  const message = el('error-msg');
  const text = navigator.onLine
    ? 'The match providers aren’t answering. Try again in a moment.'
    : 'You’re offline. Reconnect and the matches will load.';
  // Writing the same words again would have them read out again every minute.
  if (message && message.textContent !== text) message.textContent = text;
  const count = el('match-count');
  if (count) count.textContent = '';
}

/** Fetch the catalog and redraw. Matches already on screen stay there meanwhile. False when that failed. */
export async function refreshList(): Promise<boolean> {
  // An error notice stays up meanwhile: someone may be on its button.
  if (!state.matchesLoadedAt && el('error-state')?.classList.contains('hidden')) showLoading();
  try {
    await loadMatches();
    if (currentView() === 'home') renderList();
    return true;
  } catch (err) {
    log('error', 'Failed to load matches:', err);
    if (state.matchesLoadedAt) renderNote();
    else showLoadError();
    return false;
  }
}

/** "Try again", in place of the list or beside one that is out of date. */
export async function retryLoad(): Promise<void> {
  const button = el('list-stale')?.querySelector('button');
  // Beside a list the button stays. The full notice makes way for the loading state, so wait at the heading.
  if (button) {
    button.textContent = 'Trying…';
  } else {
    focusHeading('home');
    showLoading();
  }
  const loaded = await refreshList();
  if (button?.isConnected) {
    // The same trouble as before, so say it again.
    button.textContent = 'Try again';
    announce(noteText());
  } else if (!loaded && document.activeElement === el('section-title')) {
    el('error-state')?.querySelector('button')?.focus();
  }
}

export function isListStale(): boolean {
  return Date.now() - state.matchesLoadedAt >= REFRESH_MS;
}

// ── Actions ──

/** Route handler for the four tabs. */
export function showList(route: ListRoute, navigation: Navigation): void {
  const cameFromElsewhere = currentView() !== 'home';
  const isNewList = route.category !== state.currentCategory || route.sport !== state.currentSport || route.query !== state.searchQuery;
  state.currentCategory = route.category;
  state.currentSport = route.sport;
  state.searchQuery = route.query;
  // Coming back or reloading restores the list as it was left, "Show more" included.
  if (navigation.type === 'pop' || navigation.type === 'load') limit = navigation.limit ?? PAGE_SIZE;
  else if (isNewList) limit = PAGE_SIZE;

  showView('home');
  // On a slow connection the search field works before this script does.
  const typed = navigation.type === 'load' && !route.query ? (el('search-input') as HTMLInputElement | null)?.value : '';
  syncControls(navigation);
  renderList({ announceCount: !cameFromElsewhere && navigation.type !== 'load' });
  if (typed) {
    (el('search-input') as HTMLInputElement).value = typed;
    searchAsTyped(typed);
  }
  // Pressing the tab you are on goes back to the top; anything else returns to its place.
  const scrollY = navigation.type === 'replace' ? 0 : navigation.scrollY;
  const wasLoaded = state.matchesLoadedAt > 0;
  window.scrollTo(0, wasLoaded ? scrollY : 0);
  if (isListStale()) void refreshList().then(() => {
    // After a reload the list only exists now, so its place can be found again.
    if (!wasLoaded && scrollY && navigation.isCurrent()) window.scrollTo(0, scrollY);
  });

  if (navigation.type === 'load') return;
  // Back from a match: return to its card, otherwise start at the heading.
  const opener = cameFromElsewhere && navigation.type === 'pop' && navigation.from
    ? el('home-view')?.querySelector<HTMLElement>(`a[href="${CSS.escape(navigation.from)}"]`)
    : null;
  if (opener) opener.focus({ preventScroll: true });
  // Also when the link just used, such as "Clear search", went away with the old list.
  else if (cameFromElsewhere || document.activeElement === document.body) focusHeading('home');
}

/** Filter as the viewer types, keeping the address in step without filling up Back. */
export function searchAsTyped(query: string): void {
  if (currentView() !== 'home' || query.trim() === state.searchQuery) return;
  state.searchQuery = query.trim();
  limit = PAGE_SIZE;
  rememberPlace({ limit });
  replaceAddress(currentListRoute());
  renderList({ announceCount: true });
}

/** Enter in the header search. From a match or Multi View it opens the results. */
export function submitSearch(query: string): void {
  if (currentView() === 'home') searchAsTyped(query);
  else navigate(listRoute('all', { query: query.trim() }));
}

export function showMore(): void {
  const before = el('matches-grid')?.querySelectorAll('.match-card').length ?? 0;
  limit += PAGE_SIZE;
  rememberPlace({ limit });
  renderList();
  // Carry on from the first new match rather than from where the button was.
  el('matches-grid')?.querySelectorAll<HTMLElement>('.match-card a')[before]?.focus();
}
