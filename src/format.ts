import type { APIMatch, SportEmojiMap, Stream } from './types';
import { state } from './state';

const ONE_HOUR_MS = 3_600_000;

/**
 * Single definition of "live": a match that started within this window is
 * treated as in progress by both the card timestamp and the LIVE badge.
 * Wide enough to cover a full football/tennis/basketball fixture.
 */
export const LIVE_WINDOW_MS = 3 * ONE_HOUR_MS;

// ── Date / time ──

const MINUTE_MS = 60_000;
export const DAY_MS = 24 * ONE_HOUR_MS;

/**
 * Clock times follow the reader's own settings (19:00 or 7:00 PM). Day and
 * month names stay English, like the rest of the page.
 */
const wordsLocale = globalThis.navigator?.languages?.find(l => /^en\b/i.test(l)) ?? 'en-GB';
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
const longDay = new Intl.DateTimeFormat(wordsLocale, { weekday: 'long', day: 'numeric', month: 'long' });
const shortDay = new Intl.DateTimeFormat(wordsLocale, { weekday: 'short', day: 'numeric', month: 'short' });
const weekday = new Intl.DateTimeFormat(wordsLocale, { weekday: 'short' });
const dayAndMonth = new Intl.DateTimeFormat(wordsLocale, { day: 'numeric', month: 'short' });

export function plural(count: number, singular: string, many = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : many}`;
}

/** Keeps a time and its AM or PM, or a number and its unit, on one line. */
const NBSP = '\u00A0';

export function formatTime(ts: number): string {
  return clock.format(ts).replace(/\s/g, NBSP);
}

/** Whole calendar days between now and `ts`: 0 today, 1 tomorrow, -1 yesterday. */
export function daysFromToday(ts: number, now: number = Date.now()): number {
  const day = (t: number) => {
    const d = new Date(t);
    // Compare calendar dates in UTC so a clock change never adds or drops a day.
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
  };
  return day(ts) - day(now);
}

/** Heading for a day: "Today", "Tomorrow", "Saturday 26 December". */
export function formatDay(ts: number, now: number = Date.now()): string {
  const days = daysFromToday(ts, now);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  return longDay.format(ts);
}

/** Day for tight spaces: "" for today, then "Tomorrow", "Sat 26 Dec". */
export function formatShortDay(ts: number, now: number = Date.now()): string {
  const days = daysFromToday(ts, now);
  if (days === 0) return '';
  return Math.abs(days) === 1 ? formatDay(ts, now) : shortDay.format(ts);
}

/** Short and complete on its own: "19:00", "Tomorrow, 19:00", "Sat 26 Dec, 19:00". */
export function formatWhen(ts: number, now: number = Date.now()): string {
  const day = formatShortDay(ts, now);
  return day ? `${day}, ${formatTime(ts)}` : formatTime(ts);
}

/** The shortest that names the day too: "19:00", "Sat 19:00", and "2 Jan" from a week away. */
export function formatDayTime(ts: number, now: number = Date.now()): string {
  const days = daysFromToday(ts, now);
  if (days === 0) return formatTime(ts);
  return days > 0 && days < 7 ? `${weekday.format(ts)} ${formatTime(ts)}` : dayAndMonth.format(ts);
}

/** Fits after "starts": "today at 19:00", "on Saturday 26 December at 19:00". */
export function formatStart(ts: number, now: number = Date.now()): string {
  const day = formatDay(ts, now);
  return `${/^(Today|Tomorrow|Yesterday)$/.test(day) ? day.toLowerCase() : `on ${day}`} at ${formatTime(ts)}`;
}

/** "in 38 min", "in 2 h 5 min", "in 3 days"; null once the time has come. */
export function formatCountdown(ts: number, now: number = Date.now()): string | null {
  const minutes = Math.ceil((ts - now) / MINUTE_MS);
  if (minutes <= 0) return null;
  if (minutes < 60) return `in ${minutes}${NBSP}min`;
  const hours = Math.floor(minutes / 60);
  const days = daysFromToday(ts, now);
  // The day the clocks go back has 25 hours, so 24 hours from now can still be today.
  if (hours < 24 || days < 1) {
    const rest = minutes % 60;
    return hours < 6 && rest ? `in ${hours}${NBSP}h ${rest}${NBSP}min` : `in ${hours}${NBSP}h`;
  }
  return days === 1 ? 'tomorrow' : `in ${days}${NBSP}days`;
}

/** Upcoming games have no provider player yet; give them a grace window before kick-off. */
const PRE_KICKOFF_GRACE_MS = 15 * MINUTE_MS;

/** Why a stream failed when the game has not kicked off yet, or null once it is near/under way. */
export function notStartedMessage(match: APIMatch | null | undefined, now: number = Date.now()): string | null {
  if (!match?.date || match.status === 'inprogress' || match.date - now <= PRE_KICKOFF_GRACE_MS) return null;
  return `This match hasn't started yet. It starts ${formatStart(match.date, now)}. Streams usually open shortly before the start.`;
}

/** Kicked off longer ago than any live window — providers keep these listed for the day. */
export function isMatchFinished(match: APIMatch | null | undefined, now: number = Date.now()): boolean {
  // StreamFree's 24/7 channels carry stale timestamps but are flagged live.
  return !!match?.date && match.status !== 'inprogress' && now - match.date >= LIVE_WINDOW_MS;
}

/** Why every stream failed for a game that is probably over, or null. */
export function finishedMessage(match: APIMatch | null | undefined, now: number = Date.now()): string | null {
  if (!isMatchFinished(match, now)) return null;
  return 'This match has probably finished. Streams are taken down soon after the end.';
}

export function capitalize(str: string): string {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

let lastSportsRef: typeof state.sports | null = null;
const sportLabelCache = new Map<string, string>();

/**
 * Human label for a sport id or raw category (`american-football` → `American Football`).
 * Prefers the API sports list name when available, cached for list rendering.
 */
export function formatSportLabel(sport: string): string {
  const raw = (sport || '').trim();
  if (!raw) return 'Sport';
  const key = raw.toLowerCase();

  // Rebuild the O(1) cache if the API sports list reference changes
  if (state.sports !== lastSportsRef) {
    sportLabelCache.clear();
    lastSportsRef = state.sports;
    for (const s of state.sports) {
      if (s.name) {
        if (s.id) sportLabelCache.set(s.id.toLowerCase(), s.name);
        sportLabelCache.set(s.name.toLowerCase(), s.name);
      }
    }
  }

  const cached = sportLabelCache.get(key);
  if (cached) return cached;
  if (key === '24-7') return '24/7 Channels';

  return raw
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

// ── Match utilities ──

/** True when the kick-off time is within the live window. */
export function isInLiveWindow(date: number | undefined, now: number = Date.now()): boolean {
  if (!date) return false;
  const diff = now - date;
  return diff >= 0 && diff < LIVE_WINDOW_MS;
}

/** On air: the provider says so, or it started recently and nobody says otherwise. */
export function isMatchLive(match: APIMatch, now: number = Date.now()): boolean {
  if (match.status === 'offline') return false;
  return match.status === 'inprogress' || isInLiveWindow(match.date, now);
}

/** The name shown everywhere: both teams when the provider lists them, else its title. */
export function matchTitle(match: APIMatch): string {
  const home = match.teams?.home?.name;
  const away = match.teams?.away?.name;
  return home && away ? `${home} vs ${away}` : match.title || 'Match';
}

/**
 * A short name for each stream: quality, language or broadcaster, whatever the
 * provider supplies. Names are numbered only when two would read the same.
 */
export function streamNames(streams: Stream[]): string[] {
  const names = streams.map((stream, i) => {
    // StreamFree writes "1080p · Source 2", but "source" already means provider here.
    const label = (stream.language || '').replace(/\s*·\s*source \d+$/i, '').trim();
    const name = /^(stream|unknown)?$/i.test(label) ? `Stream ${i + 1}` : label;
    return stream.hd && !/\b(hd|fhd|4k|\d{3,4}p)\b/i.test(name) ? `${name} HD` : name;
  });
  const used = new Map<string, number>();
  return names.map(name => {
    if (names.indexOf(name) === names.lastIndexOf(name)) return name;
    const count = (used.get(name) ?? 0) + 1;
    used.set(name, count);
    return `${name} (${count})`;
  });
}

const EPL_TEAMS_REGEX =
  /arsenal|aston villa|brentford|brighton|bournemouth|chelsea|crystal palace|everton|fulham|ipswich|leicester|liverpool|manchester city|man city|manchester united|man united|man utd|newcastle|nottingham forest|southampton|tottenham|spurs|west ham|wolves|wolverhampton|luton|burnley|sheffield united/;

// Memoised off to the side so the API object is never mutated.
const eplCache = new WeakMap<APIMatch, boolean>();

export function isEPLMatch(match: APIMatch): boolean {
  const cached = eplCache.get(match);
  if (cached !== undefined) return cached;

  const result = computeIsEPL(match);
  eplCache.set(match, result);
  return result;
}

function computeIsEPL(match: APIMatch): boolean {
  if ((match.category || '').toLowerCase() !== 'football') return false;
  if (match.league) return /premier\s+league|\bepl\b/i.test(match.league);
  const title = (match.title || '').toLowerCase();
  if (title.includes('premier league') || title.includes('epl')) return true;
  const home = (match.teams?.home?.name || '').toLowerCase();
  const away = (match.teams?.away?.name || '').toLowerCase();
  return EPL_TEAMS_REGEX.test(home) || EPL_TEAMS_REGEX.test(away);
}

const SPORT_EMOJI_MAP: SportEmojiMap = {
  football: '⚽',
  soccer: '⚽',
  basketball: '🏀',
  tennis: '🎾',
  baseball: '⚾',
  hockey: '🏒',
  american_football: '🏈',
  cricket: '🏏',
  golf: '⛳',
  rugby: '🏉',
  volleyball: '🏐',
  boxing: '🥊',
  mma: '🥋',
  ufc: '🥋',
  formula1: '🏎️',
  motorsport: '🏎️',
  cycling: '🚴',
  darts: '🎯',
  snooker: '🎱',
  handball: '🤾',
  swimming: '🏊',
  athletics: '🏃',
  fighting: '🥊',
  fight: '🥊',
  wrestling: '🤼',
  afl: '🏉',
  billiards: '🎱',
  '24_7': '📺',
  motor_sports: '🏎️',
  default: '🏆',
};

export function getSportEmoji(sport: string): string {
  return SPORT_EMOJI_MAP[(sport || '').toLowerCase().replace(/[- ]/g, '_')] || SPORT_EMOJI_MAP.default;
}

// ── Poster URL ──

/**
 * Provider poster (absolute URL only). Relative paths were Streamed image-API
 * paths; that host is gone, so they would only ever 404.
 */
export function getPosterUrl(match: APIMatch): string | null {
  return match.poster && /^https:\/\//i.test(match.poster) ? match.poster : null;
}
