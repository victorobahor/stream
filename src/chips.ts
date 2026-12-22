import type { Sport } from './types';
import { state } from './state';
import { h, reconcile } from './dom';
import { formatSportLabel, getSportEmoji } from './format';
import { enableChipScroll, refreshChipScroll, revealChip } from './chipScroll';

export const ALL_SPORTS = 'all';

/** Offered first, and even between match days: it is what most people come here for. */
const MAIN_SPORT = 'football';

interface SportChipOptions {
  /** Class applied to every chip. */
  chipClass: string;
  /** Label for the leading "everything" chip. */
  allLabel: string;
  /** Prefix chip labels with the sport emoji. */
  withEmoji?: boolean;
  /** Currently selected sport id. */
  activeId: string;
  /** Called with the newly selected sport id. */
  onSelect: (id: string) => void;
}

/** The API occasionally returns bare strings instead of `{id, name}`. */
function sportId(sport: Sport | string): string {
  return typeof sport === 'string' ? sport : sport.id || sport.name;
}

/** Sports with something listed; a chip that can only open an empty page is left out. */
function offeredSports(activeId: string): string[] {
  const listed = new Set(state.allMatches.map(m => (m.category || '').toLowerCase()));
  // Without the sports list the catalog itself still says which sports exist.
  const known = state.sports.length ? state.sports.map(sportId) : [...listed];
  return [...new Set([MAIN_SPORT, ...known, activeId])].filter(
    id => id && id !== ALL_SPORTS && (listed.has(id.toLowerCase()) || id === MAIN_SPORT || id === activeId),
  );
}

/** Latest select handler per container, so the delegated listener never goes stale. */
const selectHandlers = new WeakMap<HTMLElement, (id: string) => void>();

/** Move the pressed state onto the chip for `activeId` within `container`. */
export function syncSportChips(container: HTMLElement | null, activeId: string): void {
  if (!container) return;
  for (const chip of container.querySelectorAll<HTMLElement>('[data-sport-id]')) {
    const isActive = chip.dataset.sportId === activeId;
    // Only a change scrolls the row, so a refresh never moves it under someone's finger.
    if (isActive && !chip.classList.contains('active')) revealChip(container, chip);
    chip.classList.toggle('active', isActive);
    chip.setAttribute('aria-pressed', String(isActive));
  }
}

/**
 * Render the sport filter chips into `container`. Chips already there are kept,
 * so re-rendering does not lose focus or the row's scroll position.
 */
export function renderSportChips(container: HTMLElement | null, opts: SportChipOptions): void {
  if (!container) return;

  const order = () => Array.from(container.children, chip => (chip as HTMLElement).dataset.sportId).join();
  const orderBefore = order();
  reconcile(container, [ALL_SPORTS, ...offeredSports(opts.activeId)], id => id, (id, existing) => {
    const chip = existing ?? h('button', { type: 'button', class: opts.chipClass, 'data-sport-id': id, 'aria-pressed': 'false' });
    const label = id === ALL_SPORTS ? opts.allLabel : formatSportLabel(id);
    const emoji = opts.withEmoji && id !== ALL_SPORTS ? getSportEmoji(id) : '';
    const text = emoji ? `${emoji} ${label}` : label;
    if (chip.textContent !== text) {
      chip.replaceChildren(...(emoji ? [h('span', { 'aria-hidden': 'true' }, emoji), ` ${label}`] : [label]));
    }
    return chip;
  });

  enableChipScroll(container);
  syncSportChips(container, opts.activeId);
  refreshChipScroll(container);
  // The list of sports arrives after the first draw and can move the chosen one out of sight.
  const active = container.querySelector<HTMLElement>('.active');
  if (active && order() !== orderBefore) revealChip(container, active);

  if (!selectHandlers.has(container)) {
    container.addEventListener('click', e => {
      const chip = (e.target as HTMLElement).closest<HTMLElement>('[data-sport-id]');
      const id = chip?.dataset.sportId;
      if (!id) return;
      syncSportChips(container, id);
      selectHandlers.get(container)?.(id);
    });
  }
  selectHandlers.set(container, opts.onSelect);
}
