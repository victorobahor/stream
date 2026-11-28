import { describe, it, expect, afterEach } from 'vitest';
import { capitalize, formatSportLabel, isEPLMatch, getSportEmoji, isMatchLive, formatDate, getPosterUrl, LIVE_WINDOW_MS, notStartedMessage, finishedMessage, isInLiveWindow } from './format';
import { state } from './state';
import type { APIMatch } from './types';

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
  afterEach(() => {
    state.liveMatchIds.clear();
  });

  it('should return true if match ID is in liveMatchIds', () => {
    state.liveMatchIds.add('match-1');
    const match: APIMatch = { id: 'match-1', title: 'T', category: 'c', date: 0, popular: false, sources: [] };
    expect(isMatchLive(match)).toBe(true);
  });

  it('should return true for a match still inside the live window', () => {
    const match: APIMatch = {
      id: 'm1', title: 'T', category: 'c', date: Date.now() - LIVE_WINDOW_MS / 2, popular: false, sources: [],
    };
    expect(isMatchLive(match)).toBe(true);
  });

  it('should return false once the live window has passed', () => {
    const match: APIMatch = {
      id: 'm1', title: 'T', category: 'c', date: Date.now() - LIVE_WINDOW_MS - 60_000, popular: false, sources: [],
    };
    expect(isMatchLive(match)).toBe(false);
  });

  it('should return false if match has no date', () => {
    const match: APIMatch = { id: 'm1', title: 'T', category: 'c', date: 0, popular: false, sources: [] };
    match.date = 0;
    expect(isMatchLive(match)).toBe(false);
  });

  it('should return false for future matches', () => {
    const match: APIMatch = {
      id: 'm1', title: 'T', category: 'c', date: Date.now() + 3_600_000, popular: false, sources: [],
    };
    expect(isMatchLive(match)).toBe(false);
  });

  it('should respect explicit inprogress and offline provider statuses', () => {
    const channel: APIMatch = {
      id: '24-7-ch', title: 'NFL Network', category: '24-7', date: 0, popular: false, status: 'inprogress', sources: [],
    };
    const offlineInWindow: APIMatch = {
      id: 'wolves', title: 'Wolves vs Lincoln', category: 'football',
      date: Date.now() - 45 * 60_000, popular: false, status: 'offline', sources: [],
    };
    expect(isMatchLive(channel)).toBe(true);
    expect(isMatchLive(offlineInWindow)).toBe(false);
    expect(formatDate(offlineInWindow.date, { offline: true })).not.toBe('🔴 Live now');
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

describe('formatDate', () => {
  it('should return "Live now" for a match inside the live window', () => {
    const ts = Date.now() - 1_000_000;
    expect(formatDate(ts)).toBe('🔴 Live now');
  });

  it('should agree with isMatchLive about where the live window ends', () => {
    const justInside = Date.now() - (LIVE_WINDOW_MS - 60_000);
    const justOutside = Date.now() - (LIVE_WINDOW_MS + 60_000);
    const asMatch = (date: number): APIMatch =>
      ({ id: 'x', title: 'T', category: 'c', date, popular: false, sources: [] });

    expect(formatDate(justInside)).toBe('🔴 Live now');
    expect(isMatchLive(asMatch(justInside))).toBe(true);

    expect(formatDate(justOutside)).not.toBe('🔴 Live now');
    expect(isMatchLive(asMatch(justOutside))).toBe(false);
  });

  it('should return relative time for matches within 1 hour in the future', () => {
    const ts = Date.now() + 1_800_000; // 30 minutes
    const result = formatDate(ts);
    expect(result).toMatch(/^In \d+m$/);
  });

  it('should return time-only for matches today', () => {
    // Set to today, 6 hours from now (future) to avoid "Live now" window
    const ts2 = Date.now() + 6 * 3600_000;
    const result = formatDate(ts2);
    expect(result).toMatch(/\d+:\d+ [AP]M/);
  });

  it('should return date+time for matches on a different day', () => {
    const future = new Date();
    future.setDate(future.getDate() + 5);
    future.setHours(14, 30, 0, 0);
    const result = formatDate(future.getTime());
    expect(result).toMatch(/\w+ \d+.*\d+:\d+ [AP]M/);
  });
});

describe('notStartedMessage', () => {
  const now = Date.UTC(2026, 9, 28, 12, 0);
  const at = (offsetMin: number) => ({ id: 'm', title: 'T', category: 'c', date: now + offsetMin * 60_000, popular: false, sources: [] });

  it('explains failures well before kick-off', () => {
    expect(notStartedMessage(at(120), now)).toMatch(/hasn't started yet/);
  });

  it('stays silent near or after kick-off so real outages are reported', () => {
    expect(notStartedMessage(at(10), now)).toBeNull();
    expect(notStartedMessage(at(-30), now)).toBeNull();
    expect(notStartedMessage(null, now)).toBeNull();
  });
});

describe('isInLiveWindow', () => {
  it('ignores the sticky live set and missing dates', () => {
    expect(isInLiveWindow(Date.now() - 60_000)).toBe(true);
    expect(isInLiveWindow(Date.now() - LIVE_WINDOW_MS - 60_000)).toBe(false);
    expect(isInLiveWindow(Date.now() + 60_000)).toBe(false);
    expect(isInLiveWindow(undefined)).toBe(false);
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
