import type { MultiviewLayout } from './types';
import { debounce, log } from './helpers';
import { currentListRoute, retryLoad, searchAsTyped, showMore, submitSearch } from './home';
import { backTo } from './router';
import { currentView } from './views';

type ActionHandler = (value?: string) => void;

const VALID_LAYOUTS: readonly MultiviewLayout[] = ['1x2', '2x2'];

// Multi View is a separate chunk; importing it on demand keeps it off the
// critical path for visitors who only ever use the lists and the player.
function withGrid(run: (mod: typeof import('./multiview/grid')) => void): void {
  import('./multiview/grid').then(run).catch(err => log('error', 'Failed to load multiview:', err));
}
function withSlots(run: (mod: typeof import('./multiview/slots')) => void): void {
  import('./multiview/slots').then(run).catch(err => log('error', 'Failed to load multiview:', err));
}
function withModal(run: (mod: typeof import('./multiview/modal')) => void): void {
  import('./multiview/modal').then(run).catch(err => log('error', 'Failed to load stream picker:', err));
}

/** Buttons marked `data-action`. Links need no entry here: the router follows their address. */
const ACTION_MAP: Record<string, ActionHandler> = {
  skipToContent: () => document.getElementById('main-content')?.focus(),
  retryLoad: () => void retryLoad(),
  reloadPage: () => location.reload(),
  showMore: () => showMore(),
  changeMultiviewLayout: value => {
    if (!(VALID_LAYOUTS as readonly string[]).includes(value ?? '')) {
      log('warn', `Ignoring unknown multiview layout "${value}"`);
      return;
    }
    withGrid(m => m.changeMultiviewLayout(value as MultiviewLayout));
  },
  clearAllMultiviewSlots: () => withSlots(m => m.clearAllMultiviewSlots()),
  fullscreenMultiviewGrid: () => withSlots(m => m.fullscreenMultiviewGrid()),
  toggleMultiviewSidebar: () => withSlots(m => m.toggleMultiviewSidebar()),
  retryMatches: () => withGrid(m => void m.retryMatches()),
  closeMvModal: () => document.querySelector<HTMLDialogElement>('dialog[open]')?.close(),
};

const SEARCH_DELAY_MS = 200;

/** Reads the field when it runs, so typing just before changing page is not applied to the new one. */
function onType(run: (query: string) => void): (input: HTMLInputElement) => void {
  return debounce((input: HTMLInputElement) => run(input.value), SEARCH_DELAY_MS);
}

const SEARCH_HANDLERS: Record<string, (input: HTMLInputElement) => void> = {
  'search-input': onType(searchAsTyped),
  'multiview-search': onType(query => {
    import('./multiview/sidebar')
      .then(m => m.handleMultiviewSearch(query))
      .catch(err => log('error', 'Failed to search multiview matches:', err));
  }),
  'mv-modal-search': onType(query => withModal(m => m.filterMvModalMatches(query))),
};

/** Keys pressed while typing or choosing an option belong to that control. */
function isFormControl(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'));
}

/** The search field for what is on screen: the open dialog's, Multi View's, or the header's. */
function focusSearch(): boolean {
  const ids = document.querySelector('dialog[open]')
    ? ['mv-modal-search']
    : [...(currentView() === 'multiview' ? ['multiview-search'] : []), 'search-input'];
  const input = ids.map(id => document.getElementById(id)).find(node => node?.getClientRects().length);
  input?.focus();
  return !!input;
}

function handleKeydown(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isFormControl(e.target)) return;
  if (e.key === '/') {
    if (focusSearch()) e.preventDefault();
    return;
  }
  const isBusy = document.fullscreenElement || document.querySelector('dialog[open]');
  if (e.key === 'Escape' && currentView() === 'player' && !isBusy) backTo(currentListRoute());
}

let delegatesAttached = false;

export function attachGlobalDelegates(): void {
  // Every action would fire twice on a second call.
  if (delegatesAttached) return;
  delegatesAttached = true;

  document.addEventListener('click', e => {
    const target = (e.target as Element).closest<HTMLElement>('[data-action]');
    const handler = target && ACTION_MAP[target.dataset.action ?? ''];
    if (!handler) return;
    e.preventDefault();
    handler(target.dataset.value);
  });

  document.addEventListener('input', e => {
    const input = e.target as HTMLInputElement;
    SEARCH_HANDLERS[input.id]?.(input);
  });

  document.getElementById('search-form')?.addEventListener('submit', e => {
    e.preventDefault();
    const input = document.getElementById('search-input') as HTMLInputElement;
    submitSearch(input.value);
    // Put the on-screen keyboard away so the results are visible.
    if (matchMedia('(pointer: coarse)').matches) input.blur();
  });

  document.addEventListener('keydown', handleKeydown);

  // Fetch Multi View when someone is about to open it, so it appears at once.
  const link = document.getElementById('nav-multiview');
  for (const type of ['pointerenter', 'focus'] as const) {
    link?.addEventListener(type, () => withGrid(() => {}), { once: true });
  }
}
