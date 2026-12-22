import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  capitalize,
  daysFromToday,
  finishedMessage,
  formatCountdown,
  formatDay,
  formatDayTime,
  formatShortDay,
  formatSportLabel,
  formatStart,
  formatTime,
  formatWhen,
  getPosterUrl,
  getSportEmoji,
  isEPLMatch,
  isInLiveWindow,
  isMatchFinished,
  isMatchLive,
  LIVE_WINDOW_MS,
  matchTitle,
  notStartedMessage,
  streamNames,
} from './format';
import { state } from './state';
import type { APIMatch, Stream } from './types';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A time on the reader's own clock in December 2026, whatever zone the tests run in. */
const december = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
/** Tuesday evening. */
const NOW = december(22, 18);

/** A clock time the way the reader's settings write it: "19:00" or "7:00 PM". */
const clock = (ts: number, timeZone?: string) =>
  new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone }).format(ts).replace(/\s/g, '\u00a0');

describe('capitalize', () => {
  it('should capitalize first letter', () => {
    expect(capitalize('football')).toBe('Football');
  });

  it('should handle empty string', () => {
    expect(capitalize('')).toBe('');
  });

  it('should handle already capitalized', () => {
    expect(capitalize('Football')).toBe('Football');
  });
});

describe('formatSportLabel', () => {
  afterEach(() => {
    state.sports = [];
  });

  it('should title-case kebab sport ids', () => {
    expect(formatSportLabel('american-football')).toBe('American Football');
  });

  it('should prefer the API sports list name', () => {
    state.sports = [{ id: 'american-football', name: 'American Football' }];
    expect(formatSportLabel('american-football')).toBe('American Football');
  });

  it('should name the channels even without the sports list', () => {
    expect(formatSportLabel('24-7')).toBe('24/7 Channels');
  });

  it('should handle empty input', () => {
    expect(formatSportLabel('')).toBe('Sport');
  });
});

describe('isEPLMatch', () => {
  it('should identify EPL matches by title', () => {
    const match: APIMatch = {
      id: '1',
      title: 'Premier League: Arsenal vs Chelsea',
      category: 'football',
      date: Date.now(),
      popular: false,
      sources: [],
    };
    expect(isEPLMatch(match)).toBe(true);
  });

  it('should identify EPL matches by team names', () => {
    const match: APIMatch = {
      id: '1',
      title: 'Match',
      category: 'football',
      date: Date.now(),
      popular: false,
      sources: [],
      teams: {
        home: { name: 'Arsenal', badge: 'ars' },
        away: { name: 'Chelsea', badge: 'che' },
      },
    };
    expect(isEPLMatch(match)).toBe(true);
  });

  it('should return false for non-football matches', () => {
    const match: APIMatch = {
      id: '1',
      title: 'Lakers vs Celtics',
      category: 'basketball',
      date: Date.now(),
      popular: false,
      sources: [],
    };
    expect(isEPLMatch(match)).toBe(false);
  });

  it('should return false for non-EPL football matches', () => {
    const match: APIMatch = {
      id: '1',
      title: 'Barcelona vs Real Madrid',
      category: 'football',
      date: Date.now(),
      popular: false,
      sources: [],
    };
    expect(isEPLMatch(match)).toBe(false);
  });

  it('should trust provider league metadata over team-name heuristics', () => {
    const championshipWolves: APIMatch = {
      id: 'wolves-lincoln',
      title: 'Wolverhampton Wanderers vs Lincoln City',
      category: 'football',
      league: 'EFL Championship',
      date: Date.now(),
      popular: false,
      sources: [],
      teams: {
        home: { name: 'Wolverhampton Wanderers', badge: '' },
        away: { name: 'Lincoln City', badge: '' },
      },
    };
    const eplMatch: APIMatch = {
      ...championshipWolves,
      id: 'wolves-arsenal',
      league: 'Premier League',
    };
    expect(isEPLMatch(championshipWolves)).toBe(false);
    expect(isEPLMatch(eplMatch)).toBe(true);
  });

  it('should not write its result back onto the API object', () => {
    const match: APIMatch = {
      id: '1',
      title: 'Premier League: Arsenal vs Chelsea',
      category: 'football',
      date: Date.now(),
      popular: false,
      sources: [],
    };
    const before = JSON.stringify(match);
    expect(isEPLMatch(match)).toBe(true);
    expect(isEPLMatch(match)).toBe(true); // cached path
    expect(JSON.stringify(match)).toBe(before);
  });
});

describe('getSportEmoji', () => {
  it('should return correct emoji for known sports', () => {
    expect(getSportEmoji('football')).toBe('⚽');
    expect(getSportEmoji('basketball')).toBe('🏀');
    expect(getSportEmoji('tennis')).toBe('🎾');
    expect(getSportEmoji('24-7')).toBe('📺');
    expect(getSportEmoji('wrestling')).toBe('🤼');
  });

  it('should return default emoji for unknown sports', () => {
    expect(getSportEmoji('unknown')).toBe('🏆');
  });

  it('should handle empty string', () => {
    expect(getSportEmoji('')).toBe('🏆');
  });

  it('should be case insensitive', () => {
    expect(getSportEmoji('Football')).toBe('⚽');
    expect(getSportEmoji('FOOTBALL')).toBe('⚽');
  });
});

describe('isMatchLive', () => {
  const started = (ago: number, over: Partial<APIMatch> = {}): APIMatch =>
    ({ id: 'm1', title: 'T', category: 'c', date: NOW - ago, popular: false, sources: [], ...over });

  it('should return true for a match still inside the live window', () => {
    expect(isMatchLive(started(0), NOW)).toBe(true);
    expect(isMatchLive(started(LIVE_WINDOW_MS / 2), NOW)).toBe(true);
    expect(isMatchLive(started(LIVE_WINDOW_MS - 1), NOW)).toBe(true);
  });

  it('should return false once the live window has passed', () => {
    expect(isMatchLive(started(LIVE_WINDOW_MS), NOW)).toBe(false);
    expect(isMatchLive(started(LIVE_WINDOW_MS + MINUTE), NOW)).toBe(false);
  });

  it('should return false if match has no date', () => {
    expect(isMatchLive(started(0, { date: 0 }), NOW)).toBe(false);
  });

  it('should return false for future matches', () => {
    expect(isMatchLive(started(-1), NOW)).toBe(false);
    expect(isMatchLive(started(-HOUR), NOW)).toBe(false);
  });

  it('should respect explicit inprogress and offline provider statuses', () => {
    const channel = started(0, { title: 'NFL Network', category: '24-7', date: 0, status: 'inprogress' });
    const enduranceRace = started(8 * HOUR, { status: 'inprogress' });
    const buildUp = started(-10 * MINUTE, { status: 'inprogress' });
    const offlineInWindow = started(45 * MINUTE, { title: 'Wolves vs Lincoln', status: 'offline' });
    expect(isMatchLive(channel, NOW)).toBe(true);
    expect(isMatchLive(enduranceRace, NOW)).toBe(true);
    expect(isMatchLive(buildUp, NOW)).toBe(true);
    expect(isMatchLive(offlineInWindow, NOW)).toBe(false);
  });

  it('should go by the current time when none is given', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    try {
      expect(isMatchLive(started(HOUR))).toBe(true);
      vi.setSystemTime(NOW + LIVE_WINDOW_MS);
      expect(isMatchLive(started(HOUR))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('getPosterUrl', () => {
  const withPoster = (poster: string): APIMatch =>
    ({ id: '1', title: 'T', category: 'football', date: 0, popular: false, sources: [], poster });

  it('should pass absolute poster URLs through', () => {
    expect(getPosterUrl(withPoster('https://cdn.example/p.webp'))).toBe('https://cdn.example/p.webp');
  });

  it('should drop relative Streamed image paths and badge-pair composites (host is gone)', () => {
    expect(getPosterUrl(withPoster('/api/images/proxy/abc123.webp'))).toBeNull();
    expect(getPosterUrl(withPoster('http://cdn.example/p.webp'))).toBeNull();
    const match: APIMatch = {
      id: '1', title: 'T', category: 'football', date: 0, popular: false, sources: [],
      teams: { home: { name: 'H', badge: 'h1' }, away: { name: 'A', badge: 'a1' } },
    };
    expect(getPosterUrl(match)).toBeNull();
  });

  it('should return null when there is nothing to show', () => {
    expect(getPosterUrl({ id: '1', title: 'T', category: 'c', date: 0, popular: false, sources: [] })).toBeNull();
  });
});

describe('formatTime', () => {
  it('should follow the clock settings of the reader', () => {
    expect(formatTime(december(26, 19))).toBe(clock(december(26, 19)));
    // Whether or not it says AM or PM, it never breaks in two.
    expect(formatTime(december(26, 19))).not.toContain(' ');
  });
});

describe('daysFromToday', () => {
  it('should count midnights, not hours', () => {
    expect(daysFromToday(december(22), NOW)).toBe(0);
    expect(daysFromToday(december(22, 23, 59), NOW)).toBe(0);
    expect(daysFromToday(december(23), NOW)).toBe(1);
    expect(daysFromToday(december(23, 23, 59), NOW)).toBe(1);
    expect(daysFromToday(december(21, 23, 59), NOW)).toBe(-1);
    expect(daysFromToday(december(21), NOW)).toBe(-1);
  });

  it('should count across the end of a month and a year', () => {
    expect(daysFromToday(december(32, 9), NOW)).toBe(10);
  });
});

describe('formatDay', () => {
  it('should use words for the days around today', () => {
    expect(formatDay(december(22, 23, 59), NOW)).toBe('Today');
    expect(formatDay(december(23), NOW)).toBe('Tomorrow');
    expect(formatDay(december(21, 23, 59), NOW)).toBe('Yesterday');
  });

  it('should name any other day in full', () => {
    for (const word of [/Saturday/, /26/, /December/]) expect(formatDay(december(26, 15), NOW)).toMatch(word);
    for (const word of [/Sunday/, /20/, /December/]) expect(formatDay(december(20, 15), NOW)).toMatch(word);
  });
});

describe('formatShortDay', () => {
  it('should leave today out', () => {
    expect(formatShortDay(december(22, 23, 59), NOW)).toBe('');
  });

  it('should use words for the days either side', () => {
    expect(formatShortDay(december(23), NOW)).toBe('Tomorrow');
    expect(formatShortDay(december(21, 23, 59), NOW)).toBe('Yesterday');
  });

  it('should shorten any other day', () => {
    const day = formatShortDay(december(26, 15), NOW);
    for (const word of [/\bSat\b/, /26/, /\bDec\b/]) expect(day).toMatch(word);
  });
});

describe('formatWhen', () => {
  it('should return time-only for matches today', () => {
    expect(formatWhen(december(22, 21), NOW)).toBe(clock(december(22, 21)));
  });

  it('should return day and time for matches on a different day', () => {
    expect(formatWhen(december(23, 0, 30), NOW)).toBe(`Tomorrow, ${clock(december(23, 0, 30))}`);
    expect(formatWhen(december(21, 15), NOW)).toBe(`Yesterday, ${clock(december(21, 15))}`);

    const later = formatWhen(december(26, 15), NOW);
    expect(later).toMatch(/Sat.*26/);
    expect(later.endsWith(`, ${clock(december(26, 15))}`)).toBe(true);
  });
});

describe('formatDayTime', () => {
  it('should return time-only for matches today', () => {
    expect(formatDayTime(december(22, 21), NOW)).toBe(clock(december(22, 21)));
  });

  it('should add the weekday while it can only mean one day', () => {
    expect(formatDayTime(december(23, 0, 30), NOW)).toBe(`Wed ${clock(december(23, 0, 30))}`);
    expect(formatDayTime(december(28, 20), NOW)).toBe(`Mon ${clock(december(28, 20))}`);
  });

  it('should give the date instead from a week away, and for days gone by', () => {
    for (const [day, date] of [[29, /29/], [21, /21/]] as const) {
      const text = formatDayTime(december(day, 20), NOW);
      expect(text).toMatch(date);
      expect(text).toMatch(/Dec/);
      expect(text).not.toContain(clock(december(day, 20)));
    }
  });
});

describe('formatStart', () => {
  it('should read on after "starts"', () => {
    expect(formatStart(december(22, 21), NOW)).toBe(`today at ${clock(december(22, 21))}`);
    expect(formatStart(december(23, 0, 5), NOW)).toBe(`tomorrow at ${clock(december(23, 0, 5))}`);

    const later = formatStart(december(26, 15), NOW);
    expect(later).toMatch(/^on Saturday/);
    for (const word of [/26/, /December/]) expect(later).toMatch(word);
    expect(later.endsWith(` at ${clock(december(26, 15))}`)).toBe(true);
  });
});

describe('formatCountdown', () => {
  it('should return null once the time has come', () => {
    expect(formatCountdown(NOW, NOW)).toBeNull();
    expect(formatCountdown(NOW - HOUR, NOW)).toBeNull();
  });

  it('should round part of a minute up, so it never says 0 min', () => {
    expect(formatCountdown(NOW + 1, NOW)).toBe('in 1\u00a0min');
    expect(formatCountdown(NOW + 37 * MINUTE + 1, NOW)).toBe('in 38\u00a0min');
    expect(formatCountdown(NOW + 59 * MINUTE, NOW)).toBe('in 59\u00a0min');
  });

  it('should add the minutes only while they matter', () => {
    expect(formatCountdown(NOW + HOUR, NOW)).toBe('in 1\u00a0h');
    expect(formatCountdown(NOW + 2 * HOUR + 5 * MINUTE, NOW)).toBe('in 2\u00a0h 5\u00a0min');
    expect(formatCountdown(NOW + 5 * HOUR + 59 * MINUTE, NOW)).toBe('in 5\u00a0h 59\u00a0min');
    expect(formatCountdown(NOW + 6 * HOUR + 30 * MINUTE, NOW)).toBe('in 6\u00a0h');
    expect(formatCountdown(NOW + 23 * HOUR + 59 * MINUTE, NOW)).toBe('in 23\u00a0h');
  });

  it('should count in calendar days from 24 hours on', () => {
    expect(formatCountdown(december(23, 18), NOW)).toBe('tomorrow');
    expect(formatCountdown(december(23, 23, 59), NOW)).toBe('tomorrow');
    expect(formatCountdown(december(24), NOW)).toBe('in 2\u00a0days');
    expect(formatCountdown(december(26, 15), NOW)).toBe('in 4\u00a0days');
  });

  it('should keep each number and its unit on one line', () => {
    expect(formatCountdown(NOW + 2 * HOUR + 5 * MINUTE, NOW)!.split(' ')).toEqual(['in', '2\u00a0h', '5\u00a0min']);
  });
});

describe('dates for readers elsewhere', () => {
  /** The module as it loads for one reader: it looks at their zone and languages once. */
  async function formatFor(reader: { timeZone?: string; languages?: string[] }): Promise<typeof import('./format')> {
    if (reader.timeZone) vi.stubEnv('TZ', reader.timeZone);
    if (reader.languages) vi.stubGlobal('navigator', { languages: reader.languages });
    vi.resetModules();
    return import('./format');
  }

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('should still say tomorrow on the short day when clocks go forward', async () => {
    const { daysFromToday, formatDay } = await formatFor({ timeZone: 'Europe/London' });
    // 00:30 on 29 March 2026 and 00:30 on 30 March, 23 hours apart.
    const now = Date.UTC(2026, 2, 29, 0, 30);
    const match = Date.UTC(2026, 2, 29, 23, 30);
    expect(daysFromToday(match, now)).toBe(1);
    expect(formatDay(match, now)).toBe('Tomorrow');
    expect(daysFromToday(now, match)).toBe(-1);
  });

  it('should still say today on the long day when clocks go back', async () => {
    const { daysFromToday, formatDay } = await formatFor({ timeZone: 'Europe/London' });
    // 00:30 and 23:30 on 25 October 2026, 24 hours apart.
    const now = Date.UTC(2026, 9, 24, 23, 30);
    const match = Date.UTC(2026, 9, 25, 23, 30);
    expect(daysFromToday(match, now)).toBe(0);
    expect(formatDay(match, now)).toBe('Today');
    expect(daysFromToday(Date.UTC(2026, 9, 26, 0, 30), now)).toBe(1);
  });

  it('should count hours rather than "0 days" to a match late on that long day', async () => {
    const { formatCountdown } = await formatFor({ timeZone: 'Europe/London' });
    // 00:15 and 23:30 on 25 October 2026, 24 hours and a quarter apart.
    expect(formatCountdown(Date.UTC(2026, 9, 25, 23, 30), Date.UTC(2026, 9, 24, 23, 15))).toBe('in 24\u00a0h');
  });

  it('should give the start as the day and time it is for the reader', async () => {
    // 19:00 on Tuesday in London is half past midnight on Wednesday in Kolkata.
    const match = Date.UTC(2026, 11, 22, 19, 0);
    const morning = Date.UTC(2026, 11, 22, 8, 0);
    const london = await formatFor({ timeZone: 'Europe/London' });
    expect(london.formatStart(match, morning)).toBe(`today at ${clock(match, 'Europe/London')}`);
    const kolkata = await formatFor({ timeZone: 'Asia/Kolkata' });
    expect(kolkata.formatStart(match, morning)).toBe(`tomorrow at ${clock(match, 'Asia/Kolkata')}`);
  });

  it('should keep day and month names in English, in the order the reader is used to', async () => {
    const day = december(26, 15);
    expect((await formatFor({ languages: ['en-US'] })).formatDay(day, NOW)).toBe('Saturday, December 26');
    expect((await formatFor({ languages: ['de-DE', 'en-US'] })).formatDay(day, NOW)).toBe('Saturday, December 26');
    expect((await formatFor({ languages: ['de-DE'] })).formatDay(day, NOW)).toMatch(/^Saturday,? 26 December$/);
  });
});

describe('notStartedMessage', () => {
  const now = Date.UTC(2026, 9, 28, 12, 0);
  const at = (offsetMin: number) => ({ id: 'm', title: 'T', category: 'c', date: now + offsetMin * 60_000, popular: false, sources: [] });

  it('explains failures well before kick-off', () => {
    expect(notStartedMessage(at(120), now)).toMatch(/hasn't started yet/);
  });

  it('says when the match starts', () => {
    const match = { ...at(0), date: december(23, 20) };
    expect(notStartedMessage(match, NOW)).toContain(`starts tomorrow at ${clock(match.date)}`);
  });

  it('stays silent near or after kick-off so real outages are reported', () => {
    expect(notStartedMessage(at(10), now)).toBeNull();
    expect(notStartedMessage(at(-30), now)).toBeNull();
    expect(notStartedMessage(null, now)).toBeNull();
  });

  it('starts expecting a stream 15 minutes before kick-off', () => {
    expect(notStartedMessage({ ...at(15), date: at(15).date + 1 }, now)).not.toBeNull();
    expect(notStartedMessage(at(15), now)).toBeNull();
  });

  it('believes a provider that is already showing the match', () => {
    expect(notStartedMessage({ ...at(120), status: 'inprogress' }, now)).toBeNull();
  });
});

describe('isInLiveWindow', () => {
  it('goes by the kick-off time alone and ignores missing dates', () => {
    expect(isInLiveWindow(NOW, NOW)).toBe(true);
    expect(isInLiveWindow(NOW - LIVE_WINDOW_MS + 1, NOW)).toBe(true);
    expect(isInLiveWindow(NOW - LIVE_WINDOW_MS, NOW)).toBe(false);
    expect(isInLiveWindow(NOW + 1, NOW)).toBe(false);
    expect(isInLiveWindow(undefined, NOW)).toBe(false);
    expect(isInLiveWindow(0, NOW)).toBe(false);
  });
});

describe('isMatchFinished', () => {
  const started = (ago: number, status?: string): APIMatch =>
    ({ id: 'x', title: 'T', category: 'c', date: NOW - ago, popular: false, sources: [], status });

  it('should agree with isMatchLive about where the live window ends', () => {
    const justInside = started(LIVE_WINDOW_MS - 1);
    const justOutside = started(LIVE_WINDOW_MS);
    expect([isMatchLive(justInside, NOW), isMatchFinished(justInside, NOW)]).toEqual([true, false]);
    expect([isMatchLive(justOutside, NOW), isMatchFinished(justOutside, NOW)]).toEqual([false, true]);
  });

  it('should not write off a match that is only waiting for its stream', () => {
    expect(isMatchFinished(started(HOUR, 'offline'), NOW)).toBe(false);
    expect(isMatchFinished(started(LIVE_WINDOW_MS, 'offline'), NOW)).toBe(true);
  });

  it('should never finish a match the provider says is on, or one without a date', () => {
    expect(isMatchFinished(started(10 * HOUR, 'inprogress'), NOW)).toBe(false);
    expect(isMatchFinished({ ...started(0), date: 0 }, NOW)).toBe(false);
    expect(isMatchFinished(null, NOW)).toBe(false);
  });
});

describe('finishedMessage', () => {
  const now = Date.UTC(2026, 9, 28, 12, 0);
  const at = (offsetMin: number) => ({ id: 'm', title: 'T', category: 'c', date: now + offsetMin * 60_000, popular: false, sources: [] });

  it('flags games that kicked off before the live window', () => {
    expect(finishedMessage(at(-11 * 60), now)).toMatch(/probably finished/);
    expect(finishedMessage(at(-60), now)).toBeNull();
    expect(finishedMessage(at(60), now)).toBeNull();
  });

  it('never flags a provider-confirmed live stream with a stale timestamp', () => {
    expect(finishedMessage({ ...at(-90 * 24 * 60), status: 'inprogress' }, now)).toBeNull();
  });
});

describe('matchTitle', () => {
  const match: APIMatch = {
    id: '1',
    title: 'NBA: Lakers @ Bulls',
    category: 'basketball',
    date: NOW,
    popular: false,
    sources: [],
    teams: { home: { name: 'Bulls', badge: '' }, away: { name: 'Lakers', badge: '' } },
  };

  it('should name both teams when the provider lists them', () => {
    expect(matchTitle(match)).toBe('Bulls vs Lakers');
  });

  it('should use the title when a team is missing', () => {
    expect(matchTitle({ ...match, teams: { home: { name: 'Bulls', badge: '' } } })).toBe('NBA: Lakers @ Bulls');
    expect(matchTitle({ ...match, teams: undefined })).toBe('NBA: Lakers @ Bulls');
  });

  it('should never be empty', () => {
    expect(matchTitle({ ...match, teams: undefined, title: '' })).toBe('Match');
  });
});

describe('streamNames', () => {
  const stream = (language: string, hd = false): Stream =>
    ({ id: 's', streamNo: 1, language, hd, embedUrl: 'https://ppv.st/embed/x', source: 'ppv' });

  it('should keep the names the provider gives', () => {
    expect(streamNames([stream('English'), stream('NFL Network (ESPN)')])).toEqual(['English', 'NFL Network (ESPN)']);
  });

  it('should number only the names that would read the same', () => {
    expect(streamNames([stream('English'), stream('Spanish'), stream('English')]))
      .toEqual(['English (1)', 'Spanish', 'English (2)']);
  });

  it('should drop the source number StreamFree adds', () => {
    expect(streamNames([stream('1080p · Source 2', true)])).toEqual(['1080p']);
    expect(streamNames([stream('1080p', true), stream('1080p · Source 2', true), stream('720p')]))
      .toEqual(['1080p (1)', '1080p (2)', '720p']);
  });

  it('should number streams that have no name by their place in the list', () => {
    const unnamed = { ...stream(''), language: undefined as unknown as string };
    expect(streamNames([stream('Spanish'), stream(''), stream('Stream'), stream('unknown'), unnamed]))
      .toEqual(['Spanish', 'Stream 2', 'Stream 3', 'Stream 4', 'Stream 5']);
  });

  it('should mark HD streams unless the name already gives the quality', () => {
    expect(streamNames([stream('English', true), stream('English'), stream('', true)]))
      .toEqual(['English HD', 'English', 'Stream 3 HD']);
    const already = ['Sky Sports HD', '4K', '1080p', 'FHD English'];
    expect(streamNames(already.map(name => stream(name, true)))).toEqual(already);
  });

  it('should handle an empty list', () => {
    expect(streamNames([])).toEqual([]);
  });
});
