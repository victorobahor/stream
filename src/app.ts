import { loadSports, whenLateMatchesArrive } from './api';
import { attachGlobalDelegates } from './delegates';
import { el, log } from './helpers';
import { isListStale, refreshList, REFRESH_MS, renderList, showList } from './home';
import { refreshWatch, showWatch } from './player';
import { navigate, parseRoute, startRouter, type Navigation, type Route } from './router';
import { resumePlayback, suspendPlayback } from './mediaStop';
import { currentView, focusHeading, setTitle, showView } from './views';

// ── Views ──

/**
 * A tab left open while the site was updated asks for files that no longer exist.
 * Every view has its own address, so loading it again brings back what was on screen.
 */
async function reloadIfUpdated(): Promise<void> {
  const running = document.querySelector<HTMLScriptElement>('script[type="module"]')?.src;
  const page = await fetch(location.pathname, { cache: 'no-cache' });
  if (running && page.ok && !(await page.text()).includes(new URL(running).pathname)) location.reload();
}

/** Multi View is its own bundle, so visitors who never open it never download it. */
async function showMultiview(navigation: Navigation): Promise<void> {
  showView('multiview');
  setTitle('Multi View');
  window.scrollTo(0, 0);
  if (navigation.type !== 'load') focusHeading('multiview');
  let grid: typeof import('./multiview/grid') | undefined;
  try {
    grid = await import('./multiview/grid');
  } catch (err) {
    log('error', 'Failed to load Multi View:', err);
  }
  el('multiview-view')?.classList.toggle('is-broken', !grid);
  // The viewer may have moved on while the bundle was downloading.
  if (navigation.isCurrent()) await grid?.openMultiview(navigation);
}

function showRoute(route: Route, navigation: Navigation): void {
  // Back can leave a page while its dialog is open; the dialog goes with it.
  document.querySelector<HTMLDialogElement>('dialog[open]')?.close();
  if (route.view === 'list') showList(route, navigation);
  else if (route.view === 'watch') void showWatch(route.matchId, navigation);
  else void showMultiview(navigation);
}

// ── Refresh ──

/** Draw the current view again from what is in memory. */
async function redraw(): Promise<void> {
  const view = currentView();
  if (view === 'home') renderList();
  else if (view === 'player') refreshWatch();
  else (await import('./multiview/grid')).refreshMultiview();
}

/** Keep lists current while someone is looking at them. */
async function refresh(): Promise<void> {
  if (document.hidden) return;
  // Someone watching a match needs no new catalog until they go back to a list.
  if (currentView() !== 'player') await refreshList();
  await redraw();
}

/** Sport names on cards and chips come from a list that arrives after the first draw. */
async function useSportNames(): Promise<void> {
  try {
    await loadSports();
  } catch (err) {
    log('warn', 'Failed to load sports:', err);
    return;
  }
  await redraw();
}

function startAutoRefresh(): void {
  const run = () => void refresh().catch(err => log('warn', 'Refresh failed:', err));
  setInterval(run, REFRESH_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && isListStale()) run();
  });
  window.addEventListener('online', run);
}

// ── Init ──

function init(): void {
  // Registered first so nothing the policy blocks goes unreported.
  document.addEventListener('securitypolicyviolation', e => {
    log('warn', 'CSP blocked', e.blockedURI, e.violatedDirective);
  });

  // Sent by Vite when a file that is loaded on demand cannot be fetched. Leave the
  // page alone when it can do without: Multi View is also fetched ahead of time.
  window.addEventListener('vite:preloadError', () => {
    const isConnecting = currentView() === 'player' && el('player-container')?.dataset.stage === 'loading';
    if (currentView() !== 'multiview' && !isConnecting) return;
    reloadIfUpdated().catch(err => log('warn', 'Could not check for an update:', err));
  });
  whenLateMatchesArrive(() => void redraw());

  // `pagehide`, not `beforeunload`, which would keep the page out of the
  // back/forward cache. Sessions on the server are released here. Registered before
  // the router's own: between two listeners the cancelled requests report back, and
  // by then they must not count as streams that failed.
  window.addEventListener('pagehide', suspendPlayback);
  window.addEventListener('pageshow', event => {
    resumePlayback();
    // Restored from that cache: playback was stopped on the way out, so reopen the page.
    if (event.persisted && currentView() !== 'home') navigate(parseRoute(location), { replace: true });
  });

  attachGlobalDelegates();
  startRouter(showRoute);
  startAutoRefresh();

  void useSportNames();
}

init();
