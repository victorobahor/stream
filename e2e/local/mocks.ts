import { test as base, type Page } from '@playwright/test';
import { setTimeout as wait } from 'node:timers/promises';
import type { APIMatch, Stream } from '../../src/types';

export { expect, type Page } from '@playwright/test';

/** Early afternoon, so nothing below crosses midnight. The page's clock starts here and runs on. */
const NOW = Date.parse('2026-03-10T13:00:00Z');
export const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Provider = 'strmfree' | 'ppv';

function listing(source: Provider, id: string, title: string, category: string, startsIn: number, extra: Partial<APIMatch>): APIMatch {
  return {
    id, title, category, date: NOW + startsIn, popular: false,
    poster: `https://posters.example/${id}.jpg`,
    sources: [{ source, id, category }],
    ...extra,
  };
}

/** StreamFree knows both teams, and names a match after them. */
export function strmfreeMatch(home: string, away: string, category: string, startsIn: number, extra: Partial<APIMatch> = {}): APIMatch {
  const id = `${home}-vs-${away}`.toLowerCase().replaceAll(' ', '-');
  const badge = `https://badges.example/${id}.png`;
  return listing('strmfree', id, `${home} vs ${away}`, category, startsIn, {
    teams: { home: { name: home, badge }, away: { name: away, badge } },
    ...extra,
  });
}

/** PPV has a number and a title. */
export function ppvMatch(id: string, title: string, category: string, startsIn: number, extra: Partial<APIMatch> = {}): APIMatch {
  return listing('ppv', id, title, category, startsIn, extra);
}

const live = { status: 'inprogress' };

function catalog(): Record<Provider, APIMatch[]> {
  return {
    strmfree: [
      strmfreeMatch('Arsenal', 'Chelsea', 'football', -40 * MINUTE, { ...live, league: 'Premier League', popular: true }),
      strmfreeMatch('Borussia Mönchengladbach', 'Wolverhampton Wanderers', 'football', -10 * MINUTE, { ...live, league: 'UEFA Europa League' }),
      strmfreeMatch('Boston Celtics', 'Miami Heat', 'basketball', -70 * MINUTE, { ...live, league: 'NBA' }),
      strmfreeMatch('Real Madrid', 'Barcelona', 'football', 20 * MINUTE, { league: 'La Liga' }),
      strmfreeMatch('Carlos Alcaraz', 'Jannik Sinner', 'tennis', 5 * HOUR, { league: 'ATP Indian Wells' }),
      strmfreeMatch('Atlético Madrid', 'Alavés', 'football', DAY + 7 * HOUR, { league: 'La Liga' }),
      strmfreeMatch('Brisbane Lions', 'Carlton Blues', 'afl', -5 * HOUR),
      // Channels sit under their sport here, with a date long past.
      listing('strmfree', 'sky-sports-f1', 'Sky Sports F1', 'motor-sports', -90 * DAY, live),
    ],
    ppv: [
      // Also on StreamFree, so the two become one match with two providers.
      ppvMatch('34001', 'Arsenal vs. Chelsea', 'football', -40 * MINUTE, live),
      ppvMatch('34002', 'Toronto Maple Leafs at Boston Bruins', 'hockey', DAY + 9 * HOUR),
      ppvMatch('34003', 'Green Bay Packers at Chicago Bears', 'american-football', 4 * DAY + 5 * HOUR),
      ppvMatch('18172', 'NFL Network', '24-7', 0, { ...live, date: 0 }),
      ppvMatch('18173', 'Golf Channel', '24-7', 0, { ...live, date: 0 }),
      ppvMatch('18174', 'Sky Sports News', '24-7', 0, { ...live, date: 0 }),
    ],
  };
}

const SPORTS = [
  { id: '24-7', name: '24/7 Channels' },
  { id: 'football', name: 'Football' },
  { id: 'basketball', name: 'Basketball' },
  { id: 'american-football', name: 'American Football' },
  { id: 'hockey', name: 'Ice Hockey' },
  { id: 'motor-sports', name: 'Motorsports' },
  { id: 'afl', name: 'Australian Football' },
  { id: 'tennis', name: 'Tennis' },
];

/** Two for every match, because a single stream leaves nothing to choose. */
function streams(provider: Provider, id: string): Stream[] {
  const [names, page] = provider === 'ppv'
    ? [['Sky Sports Main Event', 'Stream'], `https://ppv.st/embed/${id}`]
    : [['1080p', '720p'], `https://strmfree.st/embed/sport/${id}`];
  return names.map((language, i) => (
    { id: `${id}-${i}`, streamNo: i + 1, language, hd: i === 0, embedUrl: `${page}-${i}`, source: provider }
  ));
}

/** The server's side of the app. A test may change it before or during a visit. */
interface FakeApi extends Record<Provider, APIMatch[]> {
  /** Providers that are not answering. */
  down: Provider[];
  /** Providers whose matches are still on their way, for as long as they are in here. */
  slow: Provider[];
  /** Every stream the page asked to play. These tests need no picture, so none of them opens. */
  opened: string[];
  /** Leave those requests hanging instead of refusing them, so the page goes on connecting. */
  keepConnecting: boolean;
}

export const test = base.extend<{ api: FakeApi }>({
  locale: 'en-GB',
  timezoneId: 'Europe/London',
  api: [async ({ context, baseURL }, use) => {
    const api: FakeApi = { ...catalog(), down: [], slow: [], opened: [], keepConnecting: false };
    await context.clock.install({ time: NOW });
    // On the context rather than the page, so that new tabs are covered too.
    await context.route(url => url.origin !== baseURL, route => route.abort());
    await context.route('**/api/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/hls/open') {
        api.opened.push(url.searchParams.get('u') ?? '');
        return api.keepConnecting ? undefined : route.fulfill({ status: 502, json: { error: 'No playable source' } });
      }
      const [provider, resource, id] = url.pathname.split('/').slice(2) as [Provider, string, string?];
      while (resource === 'matches' && api.slow.includes(provider)) await wait(50);
      if (api.down.includes(provider)) return route.fulfill({ status: 502, json: { error: 'Provider down' } });
      if (resource === 'sports') return route.fulfill({ json: SPORTS });
      if (resource === 'matches') return route.fulfill({ json: api[provider] });
      if (resource === 'stream' && id) return route.fulfill({ json: streams(provider, decodeURIComponent(id)) });
      return route.fulfill({ status: 404 });
    });
    await use(api);
    api.slow = [];
    // The app may still be trying streams. Leave it before the context closes, and never by
    // removing the routes: the next request would reach the real server, and through it a provider.
    for (const page of context.pages()) await page.goto('about:blank');
  }, { auto: true }],
});

/** Notes what screen readers are told from now on. Call the result to read it. */
export async function listen(page: Page): Promise<() => Promise<string[]>> {
  const log = await page.evaluateHandle(() => {
    const said: string[] = [];
    for (const region of document.querySelectorAll('[role="status"]')) {
      new MutationObserver(() => said.push(region.textContent!.trim())).observe(region, { childList: true });
    }
    return said;
  });
  return () => log.jsonValue();
}
