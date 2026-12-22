import type { APIMatch } from './types';
import { DAY_MS, daysFromToday, formatDay, formatWhen, formatCountdown, isEPLMatch, isInLiveWindow, isMatchFinished, isMatchLive, formatTime } from './format';
import { filterMatchesBySport, sortMatchesForDisplay } from './helpers';
import { parseTitleTeams } from './api';

/** Sport id the providers use for always-on channels. */
export const CHANNELS_SPORT = '24-7';

/**
 * An always-on channel rather than a fixture. PPV files them under `24-7`
 * with no date; StreamFree keeps the channel's sport and a long-past date.
 */
export function isChannel(match: APIMatch, now: number = Date.now()): boolean {
  if (match.category === CHANNELS_SPORT || !match.date) return true;
  const isFixture = !!(match.teams?.home || match.teams?.away) || !!parseTitleTeams(match.title);
  return !isFixture && now - match.date > DAY_MS;
}

/** Narrow to one sport. "24/7" also takes in channels a provider files under their sport. */
export function filterBySport(matches: APIMatch[], sport: string, now: number = Date.now()): APIMatch[] {
  return sport === CHANNELS_SPORT ? matches.filter(m => isChannel(m, now)) : filterMatchesBySport(matches, sport);
}

export type MatchStatusKind = 'channel' | 'off-air' | 'live' | 'soon' | 'upcoming' | 'waiting' | 'past';

export interface MatchStatus {
  kind: MatchStatusKind;
  /** Short text for a chip; empty when there is nothing worth saying. */
  label: string;
}

/** Where a match stands right now, in the words shown on its card. */
export function matchStatus(match: APIMatch, now: number = Date.now()): MatchStatus {
  const live = isMatchLive(match, now);
  if (isChannel(match, now)) return live ? { kind: 'channel', label: '' } : { kind: 'off-air', label: 'Off air' };
  if (live) return { kind: 'live', label: 'Live' };
  if (match.date > now) {
    const countdown = formatCountdown(match.date, now);
    return match.date - now < 3_600_000 && countdown
      ? { kind: 'soon', label: countdown }
      : { kind: 'upcoming', label: formatTime(match.date) };
  }
  // Due by now, but the provider has confirmed there is no picture yet.
  if (isInLiveWindow(match.date, now)) return { kind: 'waiting', label: 'No stream yet' };
  return { kind: 'past', label: formatWhen(match.date, now) };
}

export type SectionKind = 'live' | 'day' | 'channels' | 'past';

export interface MatchSection {
  key: string;
  kind: SectionKind;
  title: string;
  matches: APIMatch[];
}

/** Kick-off order; the bigger match goes first when two start together. */
export function byStartTime(a: APIMatch, b: APIMatch): number {
  return (
    a.date - b.date ||
    Number(b.popular) - Number(a.popular) ||
    Number(isEPLMatch(b)) - Number(isEPLMatch(a)) ||
    a.title.localeCompare(b.title)
  );
}

/** News and round-the-clock cartoon loops: listed, but after the sports channels. */
const NOT_SPORT = /^24\/7\b|\bnews\b|\bcnn\b/i;

/** Channels that are on, sport before the rest; the most watched first, then by name. */
export function byChannel(now: number): (a: APIMatch, b: APIMatch) => number {
  return (a, b) =>
    Number(isMatchLive(b, now)) - Number(isMatchLive(a, now)) ||
    Number(NOT_SPORT.test(a.title)) - Number(NOT_SPORT.test(b.title)) ||
    Number(b.popular) - Number(a.popular) ||
    a.title.localeCompare(b.title);
}

/** Split a list the way people look for a match: on now, then by day, then the rest. */
export function groupMatches(matches: APIMatch[], now: number = Date.now()): MatchSection[] {
  const live: APIMatch[] = [];
  const channels: APIMatch[] = [];
  const past: APIMatch[] = [];
  const days = new Map<number, APIMatch[]>();

  for (const match of matches) {
    if (isChannel(match, now)) channels.push(match);
    else if (isMatchLive(match, now)) live.push(match);
    else if (isMatchFinished(match, now)) past.push(match);
    else {
      const day = daysFromToday(match.date, now);
      const list = days.get(day);
      if (list) list.push(match);
      else days.set(day, [match]);
    }
  }

  const sections: MatchSection[] = [
    { key: 'live', kind: 'live', title: 'On now', matches: sortMatchesForDisplay(live) },
    ...[...days.entries()].sort(([a], [b]) => a - b).map(([day, list]): MatchSection => ({
      key: `day-${day}`,
      kind: 'day',
      title: day === 0 && live.length > 0 ? 'Later today' : formatDay(list[0].date, now),
      matches: list.sort(byStartTime),
    })),
    { key: 'channels', kind: 'channels', title: '24/7 channels', matches: channels.sort(byChannel(now)) },
    { key: 'past', kind: 'past', title: 'Earlier', matches: past.sort((a, b) => b.date - a.date) },
  ];
  return sections.filter(section => section.matches.length > 0);
}

/** Providers can be late: this long after its start, a match without a stream may still get one. */
const LATE_MS = 30 * 60_000;

/** Still to begin, or due for so short a time that its stream may yet open. */
export function mayStillOpen(match: APIMatch, now: number = Date.now()): boolean {
  return match.date > now - LATE_MS;
}

/** Fixtures still to come, soonest first, after those due by now whose stream has not opened. */
export function upcomingMatches(matches: APIMatch[], now: number = Date.now()): APIMatch[] {
  return matches.filter(m => !isChannel(m, now) && mayStillOpen(m, now) && !isMatchLive(m, now)).sort(byStartTime);
}

/** On a busy afternoon the late ones would otherwise fill a short list. */
const LATE_LIMIT = 3;

/** The first of those, for a short list. */
export function nextUp(matches: APIMatch[], limit: number, now: number = Date.now()): APIMatch[] {
  const upcoming = upcomingMatches(matches, now);
  const late = upcoming.filter(m => m.date <= now).slice(0, LATE_LIMIT);
  return [...late, ...upcoming.filter(m => m.date > now)].slice(0, limit);
}
