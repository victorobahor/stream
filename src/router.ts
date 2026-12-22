import type { Category } from './types';

/**
 * Real addresses for every view, so Back, reload, bookmarks and "open in new
 * tab" behave the way they do on any other site.
 *
 *   /  /all  /today  /popular     lists, with ?sport= and ?q=
 *   /watch/<match id>             one match
 *   /multi-view                   several matches at once
 */
export interface ListRoute {
  view: 'list';
  category: Category;
  sport: string;
  query: string;
}

export type Route = ListRoute | { view: 'watch'; matchId: string } | { view: 'multiview' };

const LIST_PATHS: Record<Category, string> = { live: '/', all: '/all', today: '/today', popular: '/popular' };
const MULTIVIEW_PATH = '/multi-view';
const WATCH_PREFIX = '/watch/';

export function listRoute(category: Category, options: { sport?: string; query?: string } = {}): ListRoute {
  return { view: 'list', category, sport: options.sport || 'all', query: options.query || '' };
}

export function parseRoute(url: { pathname: string; search: string }): Route {
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (path === MULTIVIEW_PATH) return { view: 'multiview' };
  if (path.startsWith(WATCH_PREFIX)) {
    const raw = path.slice(WATCH_PREFIX.length);
    let matchId = raw;
    try {
      matchId = decodeURIComponent(raw);
    } catch {
      // A mistyped percent sign: look the text up as it is.
    }
    return { view: 'watch', matchId };
  }
  const params = new URLSearchParams(url.search);
  const category = (Object.keys(LIST_PATHS) as Category[]).find(key => LIST_PATHS[key] === path) ?? 'live';
  return listRoute(category, {
    sport: params.get('sport')?.trim().toLowerCase(),
    query: params.get('q')?.trim(),
  });
}

export function routeHref(route: Route): string {
  if (route.view === 'multiview') return MULTIVIEW_PATH;
  // A colon is legal in a path and keeps `ppv:123` readable.
  if (route.view === 'watch') return WATCH_PREFIX + encodeURIComponent(route.matchId).replace(/%3A/gi, ':');
  const params = new URLSearchParams();
  if (route.sport !== 'all') params.set('sport', route.sport);
  if (route.query) params.set('q', route.query);
  const search = params.toString();
  return LIST_PATHS[route.category] + (search ? `?${search}` : '');
}

export function watchHref(matchId: string): string {
  return routeHref({ view: 'watch', matchId });
}

// ── History ──

export type NavigationType = 'load' | 'push' | 'replace' | 'pop';

/** How a page was left when it was last on screen. */
export interface Place {
  scrollY: number;
  /** Matches its list had open, "Show more" included. */
  limit?: number;
}

export interface Navigation extends Place {
  type: NavigationType;
  /** Address of the page the viewer came from, inside this app. */
  from: string | null;
  /** False once another navigation has started; check it after every await. */
  isCurrent: () => boolean;
}

type RouteHandler = (route: Route, navigation: Navigation) => void;

interface EntryState {
  id: string;
  /** Address of the entry before this one, when this app created it. */
  previous?: string;
}

const PLACES_KEY = 'streamzone_places';

let handler: RouteHandler | null = null;
let navigationCount = 0;
let entryCount = 0;
let entry: EntryState = { id: '' };
let currentHref = '';
let places = new Map<string, Place>();

function newEntryId(): string {
  return `${Date.now().toString(36)}-${entryCount++}`;
}

function locationHref(): string {
  return location.pathname + location.search;
}

/** Keep something about the page on screen for when the viewer comes back to it. */
export function rememberPlace(place: Partial<Place>): void {
  places.set(entry.id, { scrollY: 0, ...places.get(entry.id), ...place });
}

function dispatch(type: NavigationType, from: string | null): void {
  const count = ++navigationCount;
  currentHref = locationHref();
  handler?.(parseRoute(location), {
    type,
    from,
    ...(places.get(entry.id) ?? { scrollY: 0 }),
    isCurrent: () => count === navigationCount,
  });
}

export function navigate(route: Route, options: { replace?: boolean } = {}): void {
  const href = routeHref(route);
  const from = currentHref;
  if (options.replace || href === from) {
    history.replaceState(entry, '', href);
    dispatch('replace', from);
    return;
  }
  rememberPlace({ scrollY: window.scrollY });
  entry = { id: newEntryId(), previous: from };
  history.pushState(entry, '', href);
  dispatch('push', from);
}

/** Change the address only; the caller has already updated the page. */
export function replaceAddress(route: Route): void {
  history.replaceState(entry, '', routeHref(route));
  currentHref = locationHref();
}

/** Go back when `route` is the previous page, so its scroll position returns; else go there. */
export function backTo(route: Route): void {
  // Links from elsewhere may spell the same page differently, or add tracking parameters.
  const previous = entry.previous && routeHref(parseRoute(new URL(entry.previous, location.origin)));
  if (previous === routeHref(route)) history.back();
  else navigate(route);
}

/** Follow same-site links inside the app, leaving new tabs and downloads to the browser. */
function handleLinkClick(event: MouseEvent): void {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
  if (!link || link.target || link.hasAttribute('download') || link.origin !== location.origin) return;
  if (link.hash) return;
  event.preventDefault();
  if (link.dataset.back !== undefined) backTo(parseRoute(link));
  else navigate(parseRoute(link));
}

export function startRouter(onRoute: RouteHandler): void {
  handler = onRoute;
  // Views share one document, so the browser cannot know how tall a list was.
  history.scrollRestoration = 'manual';
  try {
    places = new Map(JSON.parse(sessionStorage.getItem(PLACES_KEY) || '[]') as [string, Place][]);
  } catch {
    // Storage is blocked or damaged: start from the top.
  }

  const saved = history.state as EntryState | null;
  entry = saved?.id ? saved : { id: newEntryId() };
  history.replaceState(entry, '');

  document.addEventListener('click', handleLinkClick);
  window.addEventListener('scroll', () => rememberPlace({ scrollY: window.scrollY }), { passive: true });
  window.addEventListener('popstate', event => {
    const from = currentHref;
    entry = (event.state as EntryState | null)?.id ? (event.state as EntryState) : { id: newEntryId() };
    dispatch('pop', from);
  });
  window.addEventListener('pagehide', () => {
    try {
      sessionStorage.setItem(PLACES_KEY, JSON.stringify([...places].slice(-50)));
    } catch {
      // Losing a scroll position is not worth an error.
    }
  });

  dispatch('load', null);
}
