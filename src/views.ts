import { state } from './state';
import { stopNativePlayback } from './mediaStop';

export type ViewName = 'home' | 'player' | 'multiview';

const VIEW_IDS: Record<ViewName, string> = {
  home: 'home-view',
  player: 'player-view',
  multiview: 'multiview-view',
};
const HEADING_IDS: Record<ViewName, string> = {
  home: 'section-title',
  player: 'player-teams',
  multiview: 'multiview-title',
};

let current: ViewName = 'home';

export function currentView(): ViewName {
  return current;
}

/** Put one view on screen and stop whatever the last one was playing. */
export function showView(name: ViewName): void {
  // Leaving a view ends its playback; Multi View starts its own again on return.
  // Pressing its link while there must not cut off the screens.
  if (name !== 'multiview' || current !== 'multiview') stopNativePlayback();
  state.currentMatch = null;
  state.selectedStream = null;
  // Otherwise the lock screen would go on naming the last match.
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
  current = name;
  for (const [key, id] of Object.entries(VIEW_IDS)) {
    document.getElementById(id)?.classList.toggle('hidden', key !== name);
  }
  document.body.classList.toggle('player-active', name === 'player');
  document.body.classList.toggle('multiview-active', name === 'multiview');

  // The tabs and the search field describe the list on screen. A match or Multi View has none.
  if (name !== 'home') {
    for (const tab of document.querySelectorAll('.tab')) {
      tab.classList.remove('active');
      tab.removeAttribute('aria-current');
    }
    const search = document.getElementById('search-input') as HTMLInputElement | null;
    if (search) search.value = '';
  }
  const multiviewLink = document.getElementById('nav-multiview');
  if (name === 'multiview') multiviewLink?.setAttribute('aria-current', 'page');
  else multiviewLink?.removeAttribute('aria-current');
}

export function setTitle(title: string): void {
  document.title = `${title} — StreamZone`;
}

/** After a view change, start keyboard and screen-reader users at the new page's heading. */
export function focusHeading(name: ViewName): void {
  document.getElementById(HEADING_IDS[name])?.focus({ preventScroll: true });
}
