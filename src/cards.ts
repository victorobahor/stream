import type { APIMatch } from './types';
import { h } from './dom';
import { setHostImage } from './helpers';
import { formatCountdown, formatDayTime, formatShortDay, formatSportLabel, formatTime, getPosterUrl, getSportEmoji, isEPLMatch, matchTitle } from './format';
import { CHANNELS_SPORT, matchStatus } from './schedule';
import { watchHref } from './router';

/** "⚽ Football", with the emoji kept away from screen readers. */
export function sportLabel(category: string, className = 'sport-label'): HTMLElement {
  return h('span', { class: className },
    h('span', { 'aria-hidden': 'true' }, getSportEmoji(category)), ` ${formatSportLabel(category)}`);
}

/** Both teams as separate elements, so long names wrap between them first. */
export function titleContent(match: APIMatch): Node[] {
  const { home, away } = match.teams ?? {};
  if (!home?.name || !away?.name) return [document.createTextNode(matchTitle(match))];
  const team = (name: string) => h('span', { class: 'team' }, h('span', { class: 'team-name' }, name));
  return [team(home.name), document.createTextNode(' vs '), team(away.name)];
}

// ── Artwork ──

/** Stand-in when a match has no artwork, or its artwork fails to load. */
function crests(match: APIMatch): HTMLElement {
  const box = h('div', { class: 'card-crests', 'aria-hidden': 'true' });
  const badges = [match.teams?.home?.badge, match.teams?.away?.badge].filter((url): url is string => !!url);
  const showEmoji = () => box.replaceChildren(getSportEmoji(match.category));
  if (badges.length === 0) showEmoji();
  for (const url of badges) {
    const img = h('img', { alt: '', width: 96, height: 96, loading: 'lazy', decoding: 'async' });
    box.append(img);
    setHostImage(img, url, () => {
      img.remove();
      if (!box.querySelector('img')) showEmoji();
    });
  }
  return box;
}

export interface CardOptions {
  now: number;
  /** Load the artwork straight away: it is on the first screen. */
  eager?: boolean;
  /** The very first artwork, which decides how fast the page feels. */
  priority?: boolean;
  /** Name the day on the card, for lists without day headings. */
  withDay?: boolean;
}

function artwork(match: APIMatch, options: CardOptions): HTMLElement {
  const art = h('div', { class: 'card-art' });
  const url = getPosterUrl(match);
  if (!url) {
    art.append(crests(match));
    return art;
  }
  const img = h('img', {
    class: 'card-poster',
    alt: '',
    width: 320,
    height: 180,
    decoding: 'async',
    loading: options.eager ? 'eager' : 'lazy',
    fetchpriority: options.priority ? 'high' : null,
  });
  setHostImage(img, url, () => img.replaceWith(crests(match)));
  art.append(img);
  return art;
}

// ── Cards ──

function cardMeta(match: APIMatch, isChannelCard: boolean): HTMLElement {
  const meta = h('p', { class: 'card-meta' });
  // Under a "24/7 channels" heading the sport would only repeat it.
  const hideSport = isChannelCard && match.category === CHANNELS_SPORT;
  meta.append(sportLabel(match.category || 'Sport', hideSport ? 'sport-label visually-hidden' : 'sport-label'));
  if (isEPLMatch(match)) meta.append(h('span', { class: 'epl-badge' }, 'Premier League'));
  else if (match.league && !isChannelCard) meta.append(h('span', {}, match.league));
  if (match.popular) meta.append(h('span', { class: 'popular-badge' }, 'Popular'));
  // Worth knowing only when there is a second provider to fall back on.
  if (match.sources.length > 1) meta.append(h('span', { class: 'source-label' }, `${match.sources.length} sources`));
  return meta;
}

const artworkKeys = new WeakMap<HTMLElement, string>();

/**
 * Build a match card, or bring an existing one up to date. Only the parts that
 * changed are replaced, so a refresh never reloads artwork or drops focus.
 */
export function renderMatchCard(match: APIMatch, options: CardOptions, existing?: HTMLElement): HTMLElement {
  const status = matchStatus(match, options.now);
  const isChannelCard = status.kind === 'channel' || status.kind === 'off-air';

  const card = existing ?? h('article', {});
  card.className = `match-card${status.kind === 'past' || status.kind === 'off-air' ? ' is-past' : ''}`;
  card.dataset.id = match.id;

  const title = h('h3', { class: 'card-title' }, h('a', { href: watchHref(match.id) }, ...titleContent(match)));
  const meta = cardMeta(match, isChannelCard);
  const label = options.withDay && status.kind === 'upcoming' ? formatDayTime(match.date, options.now) : status.label;
  const chip = h('span', { class: `chip card-chip${chipModifier(status.kind)}` }, label);

  if (!existing) {
    card.append(title, meta, chip, artwork(match, options));
  } else {
    const [oldTitle, oldMeta, oldChip, oldArt] = card.children;
    for (const [before, after] of [[oldTitle, title], [oldMeta, meta], [oldChip, chip]]) {
      if (!before.isEqualNode(after)) before.replaceWith(after);
    }
    if (artworkKeys.get(card) !== artworkKey(match)) oldArt.replaceWith(artwork(match, options));
  }
  artworkKeys.set(card, artworkKey(match));
  return card;
}

function artworkKey(match: APIMatch): string {
  return [getPosterUrl(match), match.teams?.home?.badge, match.teams?.away?.badge].join(' ');
}

export function chipModifier(kind: string): string {
  if (kind === 'live') return ' chip-live';
  if (kind === 'soon') return ' chip-soon';
  return '';
}

/** One line of the schedule: when, who, and which sport. */
export function renderScheduleRow(match: APIMatch, now: number): HTMLElement {
  const status = matchStatus(match, now);
  const when = h('span', { class: 'row-when' });
  const isLate = status.kind === 'waiting';
  if (match.date > now || isLate) {
    when.append(
      formatTime(match.date),
      h('small', {}, isLate ? status.label : formatShortDay(match.date, now) || formatCountdown(match.date, now)),
    );
  } else {
    when.append(status.kind === 'channel' ? '24/7' : status.label);
  }
  return h('a', { class: 'schedule-row', href: watchHref(match.id) },
    when,
    h('span', {},
      h('span', { class: 'row-title' }, ...titleContent(match)),
      h('span', { class: 'row-meta' }, sportLabel(match.category), match.league ? ` · ${match.league}` : ''),
    ),
  );
}
