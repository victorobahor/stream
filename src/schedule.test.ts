import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIMatch } from './types';
import { isMatchLive, LIVE_WINDOW_MS } from './format';
import { byStartTime, filterBySport, groupMatches, matchStatus, nextUp, upcomingMatches } from './schedule';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A time on the reader's own clock in December 2026, whatever zone the tests run in. */
const december = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
/** Tuesday evening. */
const NOW = december(22, 18);

function match(id: string, date: number, over: Partial<APIMatch> = {}): APIMatch {
  return { id, title: `${id} vs Rivals`, category: 'tennis', date, popular: false, sources: [{ source: 'ppv', id }], ...over };
}

/** An always-on channel the way PPV lists it: its own category and no date. */
function ppvChannel(title: string, status: string | undefined = 'inprogress'): APIMatch {
  return match(title, 0, { title, category: '24-7', status });
}

/** The way StreamFree lists one: under its sport, with a date long gone. */
function strmfreeChannel(title: string, status: string | undefined = 'inprogress'): APIMatch {
  return match(title, december(-60), { title, category: 'motor-sports', status });
}

const ids = (matches: APIMatch[]) => matches.map(m => m.id);

describe('matchStatus', () => {
  const kindAt = (offset: number, status?: string) => matchStatus(match('a', NOW + offset, { status }), NOW).kind;

  it('follows a match from the day before until long after', () => {
    expect(kindAt(DAY)).toBe('upcoming');
    expect(kindAt(HOUR)).toBe('upcoming');
    expect(kindAt(HOUR - 1)).toBe('soon');
    expect(kindAt(1)).toBe('soon');
    expect(kindAt(0)).toBe('live');
    expect(kindAt(-LIVE_WINDOW_MS + 1)).toBe('live');
    expect(kindAt(-LIVE_WINDOW_MS)).toBe('past');
    expect(kindAt(-5 * DAY)).toBe('past');
  });

  it('waits when the provider says there is no stream yet', () => {
    expect(kindAt(10 * MINUTE, 'offline')).toBe('soon');
    expect(kindAt(0, 'offline')).toBe('waiting');
    expect(kindAt(-LIVE_WINDOW_MS + 1, 'offline')).toBe('waiting');
    expect(kindAt(-LIVE_WINDOW_MS, 'offline')).toBe('past');
  });

  it('believes a provider that is showing the match, early or late', () => {
    expect(kindAt(HOUR, 'inprogress')).toBe('live');
    expect(kindAt(-10 * HOUR, 'inprogress')).toBe('live');
  });

  it('says Live exactly when the match counts as live everywhere else', () => {
    for (const status of [undefined, 'inprogress', 'offline']) {
      for (const offset of [DAY, HOUR, 1, 0, -1, -HOUR, -LIVE_WINDOW_MS + 1, -LIVE_WINDOW_MS, -DAY]) {
        const m = match('a', NOW + offset, { status });
        expect(matchStatus(m, NOW).label === 'Live', `${status} at ${offset}`).toBe(isMatchLive(m, NOW));
      }
    }
  });

  it('words each one for its card', () => {
    const labelAt = (date: number, status?: string) => matchStatus(match('a', date, { status }), NOW).label;
    const clock = (ts: number) => new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(ts).replace(/\s/g, '\u00a0');

    expect(labelAt(NOW + 38 * MINUTE)).toBe('in 38\u00a0min');
    expect(labelAt(NOW + HOUR - 1)).toBe('in 1\u00a0h');
    // Its section names the day, so the time is enough.
    expect(labelAt(december(22, 21))).toBe(clock(december(22, 21)));
    expect(labelAt(december(26, 15))).toBe(clock(december(26, 15)));
    expect(labelAt(NOW - HOUR, 'offline')).toBe('No stream yet');
    expect(labelAt(december(22, 9))).toBe(clock(december(22, 9)));
    expect(labelAt(december(21, 9))).toBe(`Yesterday, ${clock(december(21, 9))}`);
  });

  it('needs no words for a channel that is on, and says when one is off', () => {
    for (const channel of [ppvChannel, strmfreeChannel]) {
      expect(matchStatus(channel('Sky Sports F1'), NOW)).toEqual({ kind: 'channel', label: '' });
      expect(matchStatus(channel('Sky Sports F1', 'offline'), NOW)).toEqual({ kind: 'off-air', label: 'Off air' });
    }
    expect(matchStatus({ ...ppvChannel('Rally TV'), status: undefined }, NOW).kind).toBe('off-air');
  });

  it('takes anything in the 24/7 category, or without a date, for a channel', () => {
    expect(matchStatus({ ...ppvChannel('24/7 South Park'), date: NOW + HOUR }, NOW).kind).toBe('channel');
    // The dash makes this one read like two teams.
    const mainEvent = match('main-event', 0, { title: 'Sky Sports - Main Event', category: 'football', status: 'inprogress' });
    expect(matchStatus(mainEvent, NOW).kind).toBe('channel');
  });

  it('takes a show without teams for a channel only when its date is more than a day old', () => {
    const show = (offset: number) => matchStatus(match('nxt', NOW + offset, { title: 'WWE NXT', category: 'wrestling' }), NOW).kind;
    expect(show(5 * HOUR)).toBe('upcoming');
    expect(show(-HOUR)).toBe('live');
    expect(show(-DAY)).toBe('past');
    expect(show(-DAY - 1)).toBe('off-air');
  });

  it('never takes a match with teams for a channel, however old', () => {
    const teams = { home: { name: 'Bulls', badge: '' }, away: { name: 'Lakers', badge: '' } };
    expect(matchStatus(match('a', NOW - 9 * DAY, { title: 'Bulls vs Lakers' }), NOW).kind).toBe('past');
    expect(matchStatus(match('a', NOW - 9 * DAY, { title: 'Christmas game', teams }), NOW).kind).toBe('past');
  });
});

describe('groupMatches', () => {
  // Live matches are put in order by the clock itself, so hold it still.
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('lists what is on, then day by day, then channels, then what is over', () => {
    const sections = groupMatches([
      match('finished', NOW - 5 * HOUR),
      ppvChannel('NFL Network'),
      match('saturday', december(26, 15)),
      match('after midnight', december(23, 0, 30)),
      match('tonight', december(22, 21)),
      match('on now', NOW - HOUR),
    ], NOW);

    expect(sections.map(s => [s.kind, ...ids(s.matches)])).toEqual([
      ['live', 'on now'],
      ['day', 'tonight'],
      ['day', 'after midnight'],
      ['day', 'saturday'],
      ['channels', 'NFL Network'],
      ['past', 'finished'],
    ]);
    const titles = sections.map(s => s.title);
    expect(titles).toEqual(['On now', 'Later today', 'Tomorrow', expect.stringMatching(/Saturday/), '24/7 channels', 'Earlier']);
    expect(titles[3]).toMatch(/26/);
    expect(titles[3]).toMatch(/December/);
    // Sections are matched up by key when the list is redrawn.
    expect(new Set(sections.map(s => s.key)).size).toBe(sections.length);
  });

  it('says Today rather than Later today while nothing is on', () => {
    const [today, ...rest] = groupMatches([match('tonight', december(22, 21)), ppvChannel('NFL Network')], NOW);
    expect(today.title).toBe('Today');
    expect(rest.map(s => s.kind)).toEqual(['channels']);
  });

  it('leaves out sections with nothing in them', () => {
    expect(groupMatches([], NOW)).toEqual([]);
    expect(groupMatches([match('on now', NOW)], NOW).map(s => s.kind)).toEqual(['live']);
  });

  it('keeps a match that is waiting for its stream among today’s, not with the finished ones', () => {
    const sections = groupMatches([match('late', NOW - 20 * MINUTE, { status: 'offline' })], NOW);
    expect(sections.map(s => [s.title, ...ids(s.matches)])).toEqual([['Today', 'late']]);
  });

  it('puts popular matches first among those on now', () => {
    const [live] = groupMatches([
      match('small', NOW - 2 * HOUR),
      match('confirmed', NOW - HOUR, { status: 'inprogress' }),
      match('big', NOW - MINUTE, { popular: true }),
    ], NOW);
    expect(ids(live.matches)).toEqual(['big', 'small', 'confirmed']);
  });

  it('lists a day by start time, and finished matches from the latest back', () => {
    const sections = groupMatches([
      match('late', december(23, 21)),
      match('ended last', NOW - 4 * HOUR),
      match('early', december(23, 12)),
      match('ended first', NOW - 9 * HOUR),
      match('ended between', NOW - 6 * HOUR),
      match('afternoon', december(23, 15)),
    ], NOW);
    expect(sections.map(s => ids(s.matches))).toEqual([
      ['early', 'afternoon', 'late'],
      ['ended last', 'ended between', 'ended first'],
    ]);
  });

  it('lists channels that are on first, sport before news and loops, and the most watched first in each', () => {
    const popular = { popular: true };
    const [channels] = groupMatches([
      { ...ppvChannel('Sky Sports News'), ...popular },
      ppvChannel('CNN'),
      ppvChannel('24/7 Family Guy'),
      ppvChannel('Arena Sport', 'offline'),
      { ...ppvChannel('Rally TV'), ...popular },
      strmfreeChannel('Sky Sports F1'),
      ppvChannel('NFL Network'),
    ], NOW);
    expect(ids(channels.matches)).toEqual([
      'Rally TV', 'NFL Network', 'Sky Sports F1',
      'Sky Sports News', '24/7 Family Guy', 'CNN',
      'Arena Sport',
    ]);
  });

  it('does not reorder the list it is given', () => {
    const catalog = [match('b', december(23, 21)), match('a', december(23, 12)), ppvChannel('Z'), ppvChannel('A')];
    const before = ids(catalog);
    groupMatches(catalog, NOW);
    expect(ids(catalog)).toEqual(before);
  });
});

describe('upcomingMatches', () => {
  it('lists what has still to start, soonest first, after what is due but has no stream yet', () => {
    const upcoming = upcomingMatches([
      match('saturday', december(26, 15)),
      match('starting now', NOW),
      match('on now', NOW - HOUR),
      match('waiting', NOW, { status: 'offline' }),
      match('finished', NOW - 5 * HOUR),
      match('tonight', NOW + 1),
      ppvChannel('NFL Network'),
      { ...ppvChannel('24/7 South Park'), date: NOW + HOUR, status: undefined },
      strmfreeChannel('Sky Sports F1'),
      match('tomorrow', december(23, 12)),
    ], NOW);
    expect(ids(upcoming)).toEqual(['waiting', 'tonight', 'tomorrow', 'saturday']);
  });

  it('gives a late stream half an hour', () => {
    const late = [match('late', NOW, { status: 'offline' })];
    expect(ids(upcomingMatches(late, NOW + 30 * MINUTE - 1))).toEqual(['late']);
    expect(upcomingMatches(late, NOW + 30 * MINUTE)).toEqual([]);
  });

  it('leaves out a match that is already being shown', () => {
    expect(upcomingMatches([match('early', NOW + 10 * MINUTE, { status: 'inprogress' })], NOW)).toEqual([]);
  });
});

describe('nextUp', () => {
  const late = Array.from({ length: 5 }, (_, i) => match(`late ${i}`, NOW - (5 - i) * MINUTE, { status: 'offline' }));
  const later = Array.from({ length: 5 }, (_, i) => match(`later ${i}`, NOW + (i + 1) * HOUR));

  it('is as long as asked for, and has room for what comes next however many streams are late', () => {
    expect(ids(nextUp([...later, ...late], 6, NOW))).toEqual(['late 0', 'late 1', 'late 2', 'later 0', 'later 1', 'later 2']);
  });

  it('is only what comes next when nothing is late', () => {
    expect(ids(nextUp(later, 3, NOW))).toEqual(['later 0', 'later 1', 'later 2']);
  });
});

describe('filterBySport', () => {
  const catalog = [
    match('grand prix', NOW + HOUR, { category: 'motor-sports' }),
    match('open', NOW + HOUR),
    ppvChannel('NFL Network'),
    strmfreeChannel('Sky Sports F1'),
  ];

  it('narrows to one sport, with the channels filed under it', () => {
    expect(ids(filterBySport(catalog, 'tennis', NOW))).toEqual(['open']);
    expect(ids(filterBySport(catalog, 'motor-sports', NOW))).toEqual(['grand prix', 'Sky Sports F1']);
    expect(filterBySport(catalog, 'golf', NOW)).toEqual([]);
  });

  it('keeps everything for all sports', () => {
    expect(filterBySport(catalog, 'all', NOW)).toEqual(catalog);
  });

  it('finds every channel for 24/7, whichever sport it is filed under', () => {
    expect(ids(filterBySport(catalog, '24-7', NOW))).toEqual(['NFL Network', 'Sky Sports F1']);
  });
});

describe('byStartTime', () => {
  const order = (...matches: APIMatch[]) => ids(matches.sort(byStartTime));

  it('puts the earlier start first, however big the other match is', () => {
    expect(order(match('big', NOW + 1, { popular: true }), match('small', NOW))).toEqual(['small', 'big']);
  });

  it('puts the bigger match first when two start together', () => {
    const premierLeague = { category: 'football', league: 'Premier League' };
    expect(order(
      match('b', NOW),
      match('a', NOW),
      match('epl', NOW, premierLeague),
      match('popular', NOW, { popular: true }),
      match('popular epl', NOW, { ...premierLeague, popular: true }),
    )).toEqual(['popular epl', 'popular', 'epl', 'a', 'b']);
  });
});
