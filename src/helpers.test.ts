import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import {
  sanitizeUrl,
  matchTextIncludes,
  filterMatchesBySport,
  filterMatchesByCategory,
  debounce,
  filterMatchesBySearch,
  sortMatchesForDisplay,
  isAllowedEmbedHost,
} from './helpers';
import { state } from './state';
import type { APIMatch } from './types';

const HOUR = 3_600_000;
/** Tuesday evening on the reader's own clock, whatever zone the tests run in. */
const NOW = new Date(2026, 11, 22, 18, 0).getTime();

describe('sanitizeUrl', () => {
  it('should allow https URLs', () => {
    expect(sanitizeUrl('https://example.com')).toBe('https://example.com');
  });

  it('should allow http URLs', () => {
    expect(sanitizeUrl('http://example.com')).toBe('http://example.com');
  });

  it('should block javascript: protocol', () => {
    expect(sanitizeUrl('javascript:alert(1)')).toBe('about:blank');
  });

  it('should block data: protocol', () => {
    expect(sanitizeUrl('data:text/html,<script>alert(1)</script>')).toBe('about:blank');
  });

  it('should block vbscript: protocol', () => {
    expect(sanitizeUrl('vbscript:alert(1)')).toBe('about:blank');
  });

  it('should block javascript URLs bypassing via control characters', () => {
    expect(sanitizeUrl('\x01javascript:alert(1)')).toBe('about:blank');
    expect(sanitizeUrl('java\x00script:alert(1)')).toBe('about:blank');
    expect(sanitizeUrl('\njavascript:alert(1)')).toBe('about:blank');
    expect(sanitizeUrl(' javascript:alert(1)')).toBe('about:blank');
  });

  it('should return empty string for falsy values', () => {
    expect(sanitizeUrl('')).toBe('');
    expect(sanitizeUrl(null)).toBe('');
    expect(sanitizeUrl(undefined)).toBe('');
  });

  it('should handle relative URLs', () => {
    expect(sanitizeUrl('/path/to/resource')).toBe('/path/to/resource');
  });
});

describe('isAllowedEmbedHost', () => {
  it('should accept provider embeds the native proxy can resolve', () => {
    expect(isAllowedEmbedHost('https://strmfree.st/embed/racing/skyf11080p')).toBe(true);
    expect(isAllowedEmbedHost('https://strmfree.pk/embed/soccer/match1080p')).toBe(true);
    expect(isAllowedEmbedHost('https://ppv.st/embed/cfb/2026-10-31/nd-navy')).toBe(true);
  });

  it('should reject other hosts, paths, and schemes', () => {
    expect(isAllowedEmbedHost('https://ppv.st/api/streams')).toBe(false);
    expect(isAllowedEmbedHost('https://strmfree.st/api/v1/streams')).toBe(false);
    expect(isAllowedEmbedHost('http://strmfree.st/embed/racing/x')).toBe(false);
    expect(isAllowedEmbedHost('https://evil.example/embed/x/1')).toBe(false);
    expect(isAllowedEmbedHost('javascript:alert(1)')).toBe(false);
  });
});

describe('filterMatchesBySearch', () => {
  const matches: APIMatch[] = [
    {
      id: '1',
      title: 'Arsenal vs Chelsea',
      category: 'football',
      date: Date.now(),
      popular: false,
      sources: [],
      teams: {
        home: { name: 'Arsenal', badge: 'ars' },
        away: { name: 'Chelsea', badge: 'che' },
      },
    },
    {
      id: '2',
      title: 'Lakers vs Bulls',
      category: 'basketball',
      date: Date.now(),
      popular: false,
      sources: [],
      teams: {
        home: { name: 'Lakers', badge: 'lak' },
        away: { name: 'Bulls', badge: 'bul' },
      },
    }
  ];

  it('should return all matches when search query is empty', () => {
    expect(filterMatchesBySearch(matches, '')).toEqual(matches);
  });

  it('should return matched matches based on query', () => {
    const result = filterMatchesBySearch(matches, 'arsenal');
    expect(result.length).toBe(1);
    expect(result[0].id).toBe('1');
  });

  it('should return empty array when no matches found', () => {
    expect(filterMatchesBySearch(matches, 'liverpool')).toEqual([]);
  });

  it('should need every word, not just one of them', () => {
    expect(filterMatchesBySearch(matches, 'arsenal bulls')).toEqual([]);
  });
});

describe('matchTextIncludes', () => {
  afterEach(() => {
    state.sports = [];
  });

  const match: APIMatch = {
    id: '1',
    title: 'Arsenal vs Chelsea',
    category: 'football',
    league: 'Premier League',
    date: NOW,
    popular: false,
    sources: [],
    teams: {
      home: { name: 'Arsenal', badge: 'ars' },
      away: { name: 'Chelsea', badge: 'che' },
    },
  };

  it('should match title', () => {
    expect(matchTextIncludes(match, 'arsenal')).toBe(true);
  });

  it('should match home team name', () => {
    expect(matchTextIncludes({ ...match, title: 'London derby' }, 'arsenal')).toBe(true);
  });

  it('should match away team name', () => {
    expect(matchTextIncludes({ ...match, title: 'London derby' }, 'chelsea')).toBe(true);
  });

  it('should match category', () => {
    expect(matchTextIncludes(match, 'football')).toBe(true);
  });

  it('should match league', () => {
    expect(matchTextIncludes(match, 'premier league')).toBe(true);
  });

  it('should match the sport by the name on screen as well as its id', () => {
    state.sports = [{ id: 'hockey', name: 'Ice Hockey' }];
    const hockey = { ...match, category: 'hockey' };
    expect(matchTextIncludes(hockey, 'hockey')).toBe(true);
    expect(matchTextIncludes(hockey, 'ice hockey')).toBe(true);
    expect(matchTextIncludes({ ...match, category: '24-7' }, '24/7')).toBe(true);
  });

  it('should ignore case', () => {
    expect(matchTextIncludes(match, 'ARSENAL')).toBe(true);
    expect(matchTextIncludes({ ...match, title: 'ARSENAL VS CHELSEA', teams: undefined }, 'arsenal')).toBe(true);
  });

  it('should ignore accents in the query and in the match', () => {
    const atletico = { ...match, title: 'Atlético Madrid vs Alavés', teams: undefined };
    expect(matchTextIncludes(atletico, 'atletico')).toBe(true);
    expect(matchTextIncludes(atletico, 'atlético')).toBe(true);
    expect(matchTextIncludes({ ...match, title: 'Atletico Madrid vs Alaves', teams: undefined }, 'atlético')).toBe(true);
  });

  it('should find letters that are more than a plain letter with an accent', () => {
    const cup = { ...match, title: 'Bodø/Glimt vs Łódź', teams: undefined };
    for (const query of ['bodo glimt', 'Bodø', 'lodz', 'ŁÓDŹ']) expect(matchTextIncludes(cup, query), query).toBe(true);
    const league = { ...match, title: 'Preußen Münster vs Næstved', teams: undefined };
    expect(matchTextIncludes(league, 'preussen naestved')).toBe(true);
  });

  it('should find the words in any order, and from any part of the match', () => {
    expect(matchTextIncludes(match, 'chelsea arsenal')).toBe(true);
    expect(matchTextIncludes(match, 'football premier chel')).toBe(true);
    expect(matchTextIncludes(match, 'chelsea liverpool')).toBe(false);
  });

  it('should not mind how the two teams are joined', () => {
    for (const query of ['arsenal v chelsea', 'Arsenal vs. Chelsea', 'chelsea at arsenal', 'chelsea @ arsenal', 'arsenal - chelsea', '  arsenal   chelsea  ']) {
      expect(matchTextIncludes(match, query), query).toBe(true);
    }
    expect(matchTextIncludes({ ...match, title: 'Chelsea at Arsenal', teams: undefined }, 'arsenal vs chelsea')).toBe(true);
  });

  it('should return false for non-matching query', () => {
    expect(matchTextIncludes(match, 'liverpool')).toBe(false);
  });
});

describe('filterMatchesBySport', () => {
  const matches: APIMatch[] = [
    {
      id: '1',
      title: 'Match 1',
      category: 'football',
      date: Date.now(),
      popular: false,
      sources: [],
    },
    {
      id: '2',
      title: 'Match 2',
      category: 'BASKETBALL',
      date: Date.now(),
      popular: false,
      sources: [],
    },
    {
      id: '3',
      title: 'Match 3',
      category: 'tennis',
      date: Date.now(),
      popular: false,
      sources: [],
    },
    {
      id: '4',
      title: 'Match 4',
      category: 'undefined' as unknown as string,
      date: Date.now(),
      popular: false,
      sources: [],
    },
  ];

  it('should return all matches when sportFilter is "all"', () => {
    expect(filterMatchesBySport(matches, 'all')).toEqual(matches);
  });

  it('should filter matches by exact category match', () => {
    const result = filterMatchesBySport(matches, 'football');
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('1');
  });

  it('should filter matches case-insensitively', () => {
    const resultLowercaseFilter = filterMatchesBySport(matches, 'basketball');
    expect(resultLowercaseFilter).toHaveLength(1);
    expect(resultLowercaseFilter[0].id).toBe('2');

    const resultUppercaseFilter = filterMatchesBySport(matches, 'TENNIS');
    expect(resultUppercaseFilter).toHaveLength(1);
    expect(resultUppercaseFilter[0].id).toBe('3');
  });

  it('should handle matches with missing categories gracefully', () => {
    const matchesMissingCat: APIMatch[] = [{ ...matches[0], category: undefined as unknown as string }];
    const result = filterMatchesBySport(matchesMissingCat, 'football');
    expect(result).toHaveLength(0);
  });

  it('should return empty array when no matches match the filter', () => {
    const result = filterMatchesBySport(matches, 'rugby');
    expect(result).toHaveLength(0);
  });
});

describe('filterMatchesByCategory', () => {
  const now = NOW;
  const matches: APIMatch[] = [
    {
      id: 'live1',
      title: 'Live',
      category: 'football',
      date: now - 60_000,
      popular: true,
      sources: [{ source: 'strmfree', id: '1' }],
    },
    {
      id: 'motocross',
      title: 'Long motorsport',
      category: 'motor-sports',
      date: now - 5 * HOUR,
      popular: true,
      status: 'inprogress',
      sources: [{ source: 'strmfree', id: '2' }],
    },
    {
      id: 'ppv:upcoming',
      title: 'SRC only',
      category: 'tennis',
      date: now + HOUR,
      popular: false,
      status: undefined,
      sources: [{ source: 'ppv', id: 'upcoming', category: 'tennis' }],
    },
    {
      id: 'ppv:live-src',
      title: 'SRC live',
      category: 'basketball',
      date: now - 60_000,
      popular: true,
      status: 'inprogress',
      sources: [{ source: 'ppv', id: 'live-src', category: 'basketball' }],
    },
  ];

  it('should keep a long event on Live for as long as the provider says it is on', () => {
    const result = filterMatchesByCategory(matches, 'live', now);
    expect(result.map(m => m.id)).toContain('motocross');
    expect(result.map(m => m.id)).toContain('live1');

    const unconfirmed = matches.map(m => ({ ...m, status: undefined }));
    expect(filterMatchesByCategory(unconfirmed, 'live', now).map(m => m.id)).not.toContain('motocross');
  });

  it('should date-gate live cards the provider has not confirmed', () => {
    const result = filterMatchesByCategory(matches, 'live', now);
    expect(result.map(m => m.id)).not.toContain('ppv:upcoming');
    expect(result.map(m => m.id)).toContain('ppv:live-src');
    expect(filterMatchesByCategory(matches, 'live', now + HOUR).map(m => m.id)).toContain('ppv:upcoming');
  });

  it('should exclude matches the provider verified as offline from live', () => {
    const withOffline: APIMatch[] = [
      ...matches,
      {
        id: 'wolves-lincoln',
        title: 'Wolverhampton Wanderers vs Lincoln City',
        category: 'football',
        date: now - 30 * 60_000,
        popular: false,
        status: 'offline',
        sources: [{ source: 'strmfree', id: 'wolves-lincoln', category: 'football' }],
      },
    ];
    expect(filterMatchesByCategory(withOffline, 'live', now).map(m => m.id)).not.toContain('wolves-lincoln');
  });

  it('should show the whole calendar day for today, and nothing beyond it', () => {
    const at = (id: string, day: number, hour: number, minute: number): APIMatch =>
      ({ ...matches[2], id, date: new Date(2026, 11, day, hour, minute).getTime() });
    const slate = [at('yesterday', 21, 23, 59), at('first', 22, 0, 0), at('last', 22, 23, 59), at('tomorrow', 23, 0, 0)];
    expect(filterMatchesByCategory(slate, 'today', now).map(m => m.id)).toEqual(['first', 'last']);
  });

  it('should keep a match from late last night in today until it is over', () => {
    const lateGame = { ...matches[2], id: 'late', date: new Date(2026, 11, 21, 23, 0).getTime() };
    const at = (hour: number) => new Date(2026, 11, 22, hour, 30).getTime();
    expect(filterMatchesByCategory([lateGame], 'today', at(0))).toEqual([lateGame]);
    expect(filterMatchesByCategory([lateGame], 'today', at(2))).toEqual([]);
  });

  it('should keep a long event from last night in today for as long as the provider says it is on', () => {
    const began = new Date(2026, 11, 21, 21, 0).getTime();
    const fightNight = { ...matches[2], id: 'fight-night', date: began, status: 'inprogress' };
    const at3am = new Date(2026, 11, 22, 3, 0).getTime();
    expect(filterMatchesByCategory([fightNight], 'today', at3am)).toEqual([fightNight]);
    expect(filterMatchesByCategory([{ ...fightNight, status: undefined }], 'today', at3am)).toEqual([]);
    // StreamFree's channels are also "in progress", with a date long past.
    const channel = { ...fightNight, date: began - 90 * 24 * HOUR };
    expect(filterMatchesByCategory([channel], 'today', at3am)).toEqual([]);
  });

  it('should leave channels, which have no date, out of today', () => {
    const channel = { ...matches[3], id: 'ppv:channel', category: '24-7', date: 0 };
    expect(filterMatchesByCategory([channel], 'today', now)).toEqual([]);
  });

  it('should keep popular-only for popular', () => {
    const result = filterMatchesByCategory(matches, 'popular', now);
    expect(result.map(m => m.id).sort()).toEqual(['live1', 'motocross', 'ppv:live-src'].sort());
  });

  it('should pass through for all', () => {
    expect(filterMatchesByCategory(matches, 'all', now)).toHaveLength(4);
  });
});

describe('debounce', () => {
  it('should debounce function calls', async () => {
    let callCount = 0;
    const fn = debounce(() => { callCount++; }, 100);

    fn();
    fn();
    fn();

    expect(callCount).toBe(0);

    await new Promise(resolve => setTimeout(resolve, 150));
    expect(callCount).toBe(1);
  });
});

describe('debounce', () => {
  it('should forward the arguments of the last call', async () => {
    let lastArg = '';
    const fn = debounce((arg: string) => { lastArg = arg; }, 100);

    fn('a');
    fn('b');
    fn('c');

    expect(lastArg).toBe('');

    await new Promise(resolve => setTimeout(resolve, 150));
    expect(lastArg).toBe('c');
  });
});

describe('sortMatchesForDisplay', () => {
  const build = (id: string, over: Partial<APIMatch> = {}): APIMatch => ({
    id,
    title: `Match ${id}`,
    category: 'football',
    date: NOW + 24 * HOUR,
    popular: false,
    sources: [],
    ...over,
  });

  // The order depends on what is live, so hold the clock still.
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should put live matches first, even before popular ones still to come', () => {
    const upcoming = build('upcoming', { popular: true });
    const live = build('live', { date: NOW - HOUR });
    expect(sortMatchesForDisplay([upcoming, live]).map(m => m.id)).toEqual(['live', 'upcoming']);
  });

  it('should sink games that finished earlier today below upcoming ones, even popular ones', () => {
    const finished = build('finished', { date: NOW - 11 * HOUR, popular: true });
    const upcoming = build('upcoming', { date: NOW + 2 * HOUR });
    expect(sortMatchesForDisplay([finished, upcoming]).map(m => m.id)).toEqual(['upcoming', 'finished']);
  });

  it('should rank popular above non-popular at the same liveness', () => {
    const cold = build('cold', { popular: false });
    const hot = build('hot', { popular: true });
    expect(sortMatchesForDisplay([cold, hot]).map(m => m.id)).toEqual(['hot', 'cold']);
  });

  it('should rank EPL above other matches at the same liveness', () => {
    const other = build('other', { title: 'Barcelona vs Real Madrid' });
    const epl = build('epl', { title: 'Premier League: Arsenal vs Chelsea' });
    expect(sortMatchesForDisplay([other, epl]).map(m => m.id)).toEqual(['epl', 'other']);
  });

  it('should fall back to the soonest kickoff', () => {
    const later = build('later', { date: NOW + 48 * HOUR });
    const sooner = build('sooner', { date: NOW + 2 * HOUR });
    expect(sortMatchesForDisplay([later, sooner]).map(m => m.id)).toEqual(['sooner', 'later']);
  });

  it('should not mutate the input array', () => {
    const input = [build('b', { date: NOW + 48 * HOUR }), build('a', { date: NOW + 2 * HOUR })];
    sortMatchesForDisplay(input);
    expect(input.map(m => m.id)).toEqual(['b', 'a']);
  });
});
