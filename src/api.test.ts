import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { APIMatch } from './types';
import {
  mapPool,
  filterToPlayableMatches,
  clearStreamsCache,
  rankSources,
  pickPreferredStream,
  mergeMatchLists,
  reconcileMatchTeams,
} from './api';
import type { Stream } from './types';

describe('rankSources', () => {
  it('should put admin ahead of delta', () => {
    const ranked = rankSources([
      { source: 'delta', id: 'd1' },
      { source: 'admin', id: 'a1' },
      { source: 'echo', id: 'e1' },
    ]);
    expect(ranked.map(s => s.source)).toEqual(['admin', 'echo', 'delta']);
  });
});

describe('pickPreferredStream', () => {
  const base = {
    id: 's',
    language: 'English',
    embedUrl: 'https://embed.st/embed/x/1',
    source: 'admin',
  };

  it('should prefer HD, then higher viewers', () => {
    const streams: Stream[] = [
      { ...base, streamNo: 1, hd: false, viewers: 500 },
      { ...base, streamNo: 2, hd: true, viewers: 10 },
      { ...base, streamNo: 3, hd: true, viewers: 200 },
    ];
    expect(pickPreferredStream(streams)?.streamNo).toBe(3);
  });

  it('should return undefined for an empty list', () => {
    expect(pickPreferredStream([])).toBeUndefined();
  });
});

describe('mapPool', () => {
  it('should preserve order and honor concurrency', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const result = await mapPool([1, 2, 3, 4, 5], 2, async (n) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(r => setTimeout(r, 10));
      inFlight--;
      return n * 2;
    });
    expect(result).toEqual([2, 4, 6, 8, 10]);
    expect(maxInFlight).toBeLessThanOrEqual(2);
  });

  it('should return an empty array for empty input', async () => {
    expect(await mapPool([], 4, async x => x)).toEqual([]);
  });
});

describe('filterToPlayableMatches', () => {
  const base = {
    title: 'Test',
    category: 'football',
    date: Date.now(),
    popular: false,
  };

  beforeEach(() => {
    clearStreamsCache();
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearStreamsCache();
  });

  function mockStreamResponses(map: Record<string, unknown>): void {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      const key = Object.keys(map).find(k => url.includes(k));
      const body = key ? map[key] : [];
      return new Response(JSON.stringify(body), { status: 200 });
    });
  }

  it('should drop matches whose sources all return empty streams', async () => {
    mockStreamResponses({
      '/api/stream/echo/dead': [],
    });
    const matches: APIMatch[] = [
      { ...base, id: '1', sources: [{ source: 'echo', id: 'dead' }] },
    ];
    expect(await filterToPlayableMatches(matches)).toEqual([]);
  });

  const liveStream = {
    id: 's1', streamNo: 1, language: 'en', hd: true, embedUrl: 'https://ppv.st/embed/x', source: 'ppv',
  };

  it('should drop legacy Streamed sources without a network request', async () => {
    mockStreamResponses({ '/api/stream/admin/live': [liveStream] });
    const matches: APIMatch[] = [
      { ...base, id: '1', sources: [{ source: 'admin', id: 'live' }] },
    ];
    expect(await filterToPlayableMatches(matches)).toEqual([]);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it('should trust ppv and strmfree rows without a network request', async () => {
    mockStreamResponses({});
    const matches: APIMatch[] = [
      { ...base, id: 'ppv:x', sources: [{ source: 'ppv', id: 'x', category: 'football' }] },
      { ...base, id: 'y', title: 'Other', sources: [{ source: 'strmfree', id: 'y', category: 'football' }] },
    ];
    expect(await filterToPlayableMatches(matches)).toHaveLength(2);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });
});

describe('mergeMatchLists', () => {
  // Dedupe keys bucket by 30m windows — pin inside a window so +1m never crosses.
  const DEDUPE_WINDOW_MS = 30 * 60 * 1000;
  const now = Math.floor(Date.now() / DEDUPE_WINDOW_MS) * DEDUPE_WINDOW_MS + 5 * 60 * 1000;

  it('should prefix PPV-only ids and keep Streamed cards', () => {
    const streamed: APIMatch[] = [
      {
        id: 's1',
        title: 'Alpha vs Beta',
        category: 'football',
        date: now,
        popular: true,
        sources: [{ source: 'admin', id: 's1' }],
        teams: { home: { name: 'Alpha', badge: 'a' }, away: { name: 'Beta', badge: 'b' } },
      },
    ];
    const ppv: APIMatch[] = [
      {
        id: 'other-match',
        title: 'Gamma vs Delta',
        category: 'football',
        date: now,
        popular: false,
        sources: [{ source: 'ppv', id: 'other-match', category: 'football' }],
        teams: { home: { name: 'Gamma', badge: 'g' }, away: { name: 'Delta', badge: 'd' } },
      },
    ];
    const merged = mergeMatchLists(streamed, ppv);
    expect(merged).toHaveLength(2);
    expect(merged.find(m => m.id === 's1')).toBeTruthy();
    expect(merged.find(m => m.id === 'ppv:other-match')).toBeTruthy();
  });

  it('should dedupe fuzzy matches onto the Streamed card', () => {
    const streamed: APIMatch[] = [
      {
        id: 's1',
        title: 'Alpha vs Beta',
        category: 'football',
        date: now,
        popular: true,
        sources: [{ source: 'admin', id: 's1' }],
        teams: { home: { name: 'Alpha', badge: 'a' }, away: { name: 'Beta', badge: 'b' } },
      },
    ];
    const ppv: APIMatch[] = [
      {
        id: 'alpha-vs-beta-99',
        title: 'Alpha vs Beta',
        category: 'football',
        date: now + 60_000,
        popular: true,
        sources: [{ source: 'ppv', id: 'alpha-vs-beta-99', category: 'football' }],
        teams: { home: { name: 'Alpha', badge: 'a' }, away: { name: 'Beta', badge: 'b' } },
      },
    ];
    const merged = mergeMatchLists(streamed, ppv);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('s1');
    expect(merged[0].sources.map(s => s.source)).toEqual(['admin', 'ppv']);
  });

  it('should merge club nicknames (Wolves → Wolverhampton Wanderers)', () => {
    const streamed: APIMatch[] = [
      {
        id: 'wolverhampton-wanderers-vs-port-vale-2503731',
        title: 'Wolverhampton Wanderers vs Port Vale',
        category: 'football',
        date: now,
        popular: true,
        sources: [{ source: 'admin', id: 'ppv-wolves' }],
        teams: {
          home: { name: 'Wolverhampton Wanderers', badge: 'a' },
          away: { name: 'Port Vale', badge: 'b' },
        },
      },
    ];
    const ppv: APIMatch[] = [
      {
        id: 'wolves-vs-port-vale-football-1567419',
        title: 'Wolves vs Port Vale',
        category: 'football',
        date: now,
        popular: true,
        sources: [{ source: 'ppv', id: 'wolves-vs-port-vale-football-1567419', category: 'football' }],
        teams: {
          home: { name: 'Wolves', badge: 'a' },
          away: { name: 'Port Vale', badge: 'b' },
        },
      },
      {
        id: 'wolverhampton-wanderers-vs-port-vale-2503731',
        title: 'Wolverhampton Wanderers vs Port Vale',
        category: 'football',
        date: now,
        popular: true,
        sources: [{ source: 'ppv', id: 'wolverhampton-wanderers-vs-port-vale-2503731', category: 'football' }],
        teams: {
          home: { name: 'Wolverhampton Wanderers', badge: 'a' },
          away: { name: 'Port Vale', badge: 'b' },
        },
      },
    ];
    const merged = mergeMatchLists(streamed, ppv);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('wolverhampton-wanderers-vs-port-vale-2503731');
    expect(merged[0].sources.filter(s => s.source === 'ppv')).toHaveLength(2);
  });

  it('should dedupe "Away at Home" PPV titles onto "Home vs Away" StreamFree cards and merge popular/status', () => {
    const strmfree: APIMatch[] = [
      {
        id: 'chicago-bears-vs-detroit-lions',
        title: 'Chicago Bears vs Detroit Lions',
        category: 'american-football',
        date: now,
        popular: false,
        sources: [{ source: 'strmfree', id: 'chicago-bears-vs-detroit-lions', category: 'american-football' }],
        teams: {
          home: { name: 'Chicago Bears', badge: '' },
          away: { name: 'Detroit Lions', badge: '' },
        },
      },
    ];
    const ppv: APIMatch[] = [
      {
        id: '32685',
        title: 'Chicago Bears at Detroit Lions',
        category: 'american-football',
        date: now,
        popular: true,
        status: 'inprogress',
        poster: 'https://static.ppvservices.st/bears.jpg',
        sources: [{ source: 'ppv', id: '32685', category: 'american-football' }],
      },
    ];
    const merged = mergeMatchLists(strmfree, ppv);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('chicago-bears-vs-detroit-lions');
    expect(merged[0].sources.map(s => s.source)).toEqual(['strmfree', 'ppv']);
    expect(merged[0].popular).toBe(true);
    expect(merged[0].status).toBe('inprogress');
    expect(merged[0].poster).toBe('https://static.ppvservices.st/bears.jpg');
  });

  it('should promote live PPV ahead of an offline StreamFree primary on merged cards', () => {
    const strmfree: APIMatch[] = [
      {
        id: 'wolves-vs-lincoln',
        title: 'Wolverhampton Wanderers vs Lincoln City',
        category: 'football',
        league: 'EFL Championship',
        date: now,
        popular: false,
        status: 'offline',
        sources: [{ source: 'strmfree', id: 'wolves-vs-lincoln', category: 'football' }],
      },
    ];
    const ppv: APIMatch[] = [
      {
        id: '99123',
        title: 'Wolves vs Lincoln City',
        category: 'football',
        date: now,
        popular: true,
        status: 'inprogress',
        sources: [{ source: 'ppv', id: '99123', category: 'football' }],
      },
    ];
    const merged = mergeMatchLists(strmfree, ppv);
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe('inprogress');
    expect(merged[0].sources.map(s => s.source)).toEqual(['ppv', 'strmfree']);
    expect(merged[0].league).toBe('EFL Championship');
  });

  it('should merge PPV rows that reuse a Streamed match id', () => {
    const streamed: APIMatch[] = [
      {
        id: 'same-id-1',
        title: 'Gamma United vs Delta',
        category: 'football',
        date: now,
        popular: false,
        sources: [{ source: 'admin', id: 'same-id-1' }],
        teams: {
          home: { name: 'Gamma United', badge: 'g' },
          away: { name: 'Delta', badge: 'd' },
        },
      },
    ];
    const ppv: APIMatch[] = [
      {
        id: 'same-id-1',
        title: 'Gamma vs Delta FC',
        category: 'football',
        date: now + 120_000,
        popular: false,
        sources: [{ source: 'ppv', id: 'same-id-1', category: 'football' }],
        teams: {
          home: { name: 'Gamma', badge: 'g' },
          away: { name: 'Delta FC', badge: 'd' },
        },
      },
    ];
    const merged = mergeMatchLists(streamed, ppv);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('same-id-1');
    expect(merged[0].sources.map(s => s.source)).toEqual(['admin', 'ppv']);
  });
});

describe('reconcileMatchTeams', () => {
  it('should fix flipped home/away names to match the title (PSG vs Man Utd)', () => {
    const match: APIMatch = {
      id: 'paris-saint-germain-vs-manchester-united-2558870',
      title: 'Paris Saint-Germain vs Manchester United',
      category: 'football',
      date: Date.now(),
      popular: false,
      sources: [{ source: 'echo', id: 'x' }],
      teams: {
        home: { name: 'Manchester United', badge: 'psg-badge' },
        away: { name: 'Paris Saint-Germain', badge: 'utd-badge' },
      },
    };
    const fixed = reconcileMatchTeams(match);
    expect(fixed.teams?.home?.name).toBe('Paris Saint-Germain');
    expect(fixed.teams?.away?.name).toBe('Manchester United');
    // Badges stay in their slots (they already followed title order).
    expect(fixed.teams?.home?.badge).toBe('psg-badge');
    expect(fixed.teams?.away?.badge).toBe('utd-badge');
  });

  it('should leave already-aligned teams alone', () => {
    const match: APIMatch = {
      id: 'a',
      title: 'Arsenal vs Chelsea',
      category: 'football',
      date: Date.now(),
      popular: false,
      sources: [],
      teams: {
        home: { name: 'Arsenal', badge: 'a' },
        away: { name: 'Chelsea', badge: 'c' },
      },
    };
    expect(reconcileMatchTeams(match)).toBe(match);
  });
});

describe('loadMatches', () => {
  const NOW = Date.UTC(2026, 11, 22, 18);
  const MINUTE = 60_000;

  const game: APIMatch = {
    id: 'chicago-bears-vs-detroit-lions',
    title: 'Chicago Bears vs Detroit Lions',
    category: 'american-football',
    date: NOW,
    popular: false,
    sources: [{ source: 'strmfree', id: 'chicago-bears-vs-detroit-lions', category: 'american-football' }],
  };
  const sameGameOnPpv: APIMatch = {
    ...game,
    id: '32685',
    title: 'Detroit Lions at Chicago Bears',
    sources: [{ source: 'ppv', id: '32685', category: 'american-football' }],
  };
  const strmfreeOnly: APIMatch = {
    ...game,
    id: 'sinner-vs-alcaraz',
    title: 'Sinner vs Alcaraz',
    category: 'tennis',
    sources: [{ source: 'strmfree', id: 'sinner-vs-alcaraz', category: 'tennis' }],
  };
  const ppvOnly: APIMatch = {
    ...game,
    id: '34104',
    title: 'WWE NXT',
    category: 'wrestling',
    sources: [{ source: 'ppv', id: '34104', category: 'wrestling' }],
  };

  /** What each provider answers with: its matches, or a failing status. */
  let strmfree: APIMatch[] | number;
  let ppv: APIMatch[] | number;
  let api: typeof import('./api');
  let state: typeof import('./state').state;

  const listed = () => state.allMatches.map(m => m.id);

  /** Not only the date, for tests about waiting. A second call would change nothing while the first holds. */
  const fakeEveryTimer = () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
  };

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    // A failing provider is logged; keep that out of the test output.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const answer = String(input) === '/api/ppv/matches' ? ppv : strmfree;
      return typeof answer === 'number' ? new Response('', { status: answer }) : new Response(JSON.stringify(answer));
    }));
    strmfree = [game, strmfreeOnly];
    ppv = [sameGameOnPpv, ppvOnly];
    // Each test starts like a new visit, with no earlier lists to fall back on.
    vi.resetModules();
    api = await import('./api');
    ({ state } = await import('./state'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('should load both providers into one list', async () => {
    const matches = await api.loadMatches();
    expect(state.allMatches).toBe(matches);
    expect(listed()).toEqual(['chicago-bears-vs-detroit-lions', 'sinner-vs-alcaraz', 'ppv:34104']);
    expect(state.matchesLoadedAt).toBe(NOW);
  });

  it('should ask the providers once for callers that arrive together', async () => {
    const [first, second] = await Promise.all([api.loadMatches(), api.loadMatches()]);
    expect(second).toBe(first);
    expect(fetch).toHaveBeenCalledTimes(2); // one per provider
    await api.loadMatches();
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('should find a match from two providers by the id of either', async () => {
    await api.loadMatches();
    const match = api.getMatchById('chicago-bears-vs-detroit-lions');
    expect(match?.sources.map(s => s.source)).toEqual(['strmfree', 'ppv']);
    expect(api.getMatchById('ppv:32685')).toBe(match);
    expect(api.getMatchById('ppv:34104')?.title).toBe('WWE NXT');
    expect(api.getMatchById('ppv:99999')).toBeUndefined();
  });

  it('should show the matches of StreamFree while PPV is down, and say that PPV is missing', async () => {
    ppv = 502;
    await api.loadMatches();
    expect(listed()).toEqual(['chicago-bears-vs-detroit-lions', 'sinner-vs-alcaraz']);
    expect(state.missingProviders).toEqual(['PPV']);

    ppv = [ppvOnly];
    await api.loadMatches();
    expect(state.missingProviders).toEqual([]);
  });

  it('should show the matches of PPV while StreamFree is down, and say that StreamFree is missing', async () => {
    strmfree = 502;
    await api.loadMatches();
    expect(listed()).toEqual(['ppv:32685', 'ppv:34104']);
    expect(state.missingProviders).toEqual(['StreamFree']);
  });

  it('should find a StreamFree match by its teams at the other provider while StreamFree is down', async () => {
    strmfree = 502;
    const nextWeek = { ...sameGameOnPpv, id: '32999', date: NOW + 7 * 24 * 60 * MINUTE, sources: [{ ...sameGameOnPpv.sources[0], id: '32999' }] };
    ppv = [nextWeek, sameGameOnPpv, ppvOnly];
    await api.loadMatches();
    expect(api.getMatchById('chicago-bears-vs-detroit-lions')?.id).toBe('ppv:32685');
    // Not on PPV, and not the name of two teams.
    expect(api.getMatchById('sinner-vs-alcaraz')).toBeUndefined();
    expect(api.getMatchById('wwe-nxt')).toBeUndefined();
  });

  it('should not wait long for one provider before showing the other’s matches, and add the rest later', async () => {
    fakeEveryTimer();
    let answer = () => {};
    const slow = new Promise<void>(resolve => { answer = resolve; });
    const quick = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input) === '/api/strmfree/matches') await slow;
      return quick(input, init);
    });
    const onLateMatches = vi.fn();
    api.whenLateMatchesArrive(onLateMatches);

    const first = api.loadMatches();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(state.matchesLoadedAt).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    await first;
    expect(listed()).toEqual(['ppv:32685', 'ppv:34104']);
    // Slow is not down.
    expect(state.missingProviders).toEqual([]);
    expect(api.isMoreToCome()).toBe(true);
    expect(onLateMatches).not.toHaveBeenCalled();

    answer();
    await api.restOfMatches();
    expect(listed()).toEqual(['chicago-bears-vs-detroit-lions', 'sinner-vs-alcaraz', 'ppv:34104']);
    expect(api.isMoreToCome()).toBe(false);
    expect(onLateMatches).toHaveBeenCalledTimes(1);
  });

  it('should wait for a slow provider when the other one is down', async () => {
    fakeEveryTimer();
    ppv = 502;
    const quick = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input) === '/api/strmfree/matches') await new Promise(resolve => setTimeout(resolve, 9_000));
      return quick(input, init);
    });
    const first = api.loadMatches();
    await vi.advanceTimersByTimeAsync(9_000);
    await expect(first).resolves.toHaveLength(2);
  });

  it('should keep the matches a provider had before it went down, but only for a while', async () => {
    await api.loadMatches();
    ppv = 502;
    // The app asks every minute, which must not keep an old list alive.
    for (const minutes of [1, 5, 9]) {
      vi.setSystemTime(NOW + minutes * MINUTE);
      await api.loadMatches();
      expect(listed()).toEqual(['chicago-bears-vs-detroit-lions', 'sinner-vs-alcaraz', 'ppv:34104']);
      expect(api.getMatchById('ppv:32685')?.id).toBe('chicago-bears-vs-detroit-lions');
    }
    vi.setSystemTime(NOW + 11 * MINUTE);
    await api.loadMatches();
    expect(listed()).toEqual(['chicago-bears-vs-detroit-lions', 'sinner-vs-alcaraz']);
    expect(api.getMatchById('ppv:34104')).toBeUndefined();
  });

  it('should reject when both providers are down, and leave the list as it was', async () => {
    const before = await api.loadMatches();
    strmfree = 502;
    ppv = 502;
    vi.setSystemTime(NOW + MINUTE);
    await expect(api.loadMatches()).rejects.toThrow();
    // Neither is missing from it: the list is only old.
    expect(state.missingProviders).toEqual([]);
    expect(state.allMatches).toBe(before);
    expect(state.matchesLoadedAt).toBe(NOW);
    expect(api.getMatchById('ppv:34104')).toBeDefined();
  });

  it('should try again after an outage', async () => {
    strmfree = 502;
    ppv = 502;
    await expect(api.loadMatches()).rejects.toThrow();
    strmfree = [game];
    await expect(api.loadMatches()).resolves.toHaveLength(1);
  });
});
