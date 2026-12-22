import type { APIMatch } from '../types';
import { h } from '../dom';
import { el } from '../helpers';
import { matchTitle } from '../format';
import { getMatchById } from '../api';
import { ALL_SPORTS, renderSportChips } from '../chips';
import { announce } from '../toast';
import { renderMatchGroups, rowMeta } from './matchList';
import { focusSlot, loadMultiviewSlotStream } from './slots';

/** The screen being filled, and what the viewer has narrowed the list to. */
let slotIndex = 0;
let searchQuery = '';
let sportFilter = ALL_SPORTS;

function renderRow(match: APIMatch, now: number): HTMLLIElement {
  return h('li', {},
    h('button', { type: 'button', class: 'picker-row', 'data-id': match.id },
      h('span', { class: 'mv-card-title' }, matchTitle(match)), rowMeta(match, now)));
}

function renderMatches(): string {
  const container = el('mv-modal-matches');
  return container ? renderMatchGroups(container, searchQuery, sportFilter, renderRow) : '';
}

function renderChips(): void {
  renderSportChips(el('mv-modal-sports'), {
    chipClass: 'mini-sport-chip',
    allLabel: 'All',
    activeId: sportFilter,
    onSelect: id => {
      sportFilter = id;
      announce(renderMatches());
    },
  });
}

export function filterMvModalMatches(query: string): void {
  searchQuery = query.trim();
  announce(renderMatches());
}

/** The catalog changed, or arrived, while the picker was open. */
export function refreshMvModal(): void {
  if (!(el('mv-modal') as HTMLDialogElement | null)?.open) return;
  renderChips();
  renderMatches();
}

function choose(dialog: HTMLDialogElement, id: string | undefined): void {
  const match = getMatchById(id);
  if (!match) return;
  dialog.close();
  void loadMultiviewSlotStream(slotIndex, match, match.sources[0].source);
  // The button that opened the dialog is gone; carry on from the screen it filled.
  focusSlot(slotIndex);
}

let eventsBound = false;

function bindEvents(dialog: HTMLDialogElement): void {
  if (eventsBound) return;
  eventsBound = true;
  dialog.addEventListener('click', e => {
    const row = (e.target as Element).closest<HTMLElement>('.picker-row');
    if (row) {
      choose(dialog, row.dataset.id);
      return;
    }
    // Browsers without `closedby` need help to close on a click outside.
    if (e.target !== dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const box = dialog.getBoundingClientRect();
    const isInside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
    if (!isInside) dialog.close();
  });
}

export function openMvModal(slot: number): void {
  const dialog = el('mv-modal') as HTMLDialogElement | null;
  if (!dialog || dialog.open) return;
  bindEvents(dialog);
  slotIndex = slot;
  searchQuery = '';
  sportFilter = ALL_SPORTS;

  const title = el('mv-modal-title');
  if (title) title.textContent = `Choose a match for screen ${slot + 1}`;
  const input = el('mv-modal-search') as HTMLInputElement | null;
  if (input) input.value = '';
  renderChips();
  renderMatches();

  dialog.showModal();
  el('mv-modal-matches')?.scrollTo(0, 0);
  // On a touch screen the keyboard would cover the list before anyone asked for it.
  if (matchMedia('(pointer: fine)').matches) input?.focus();
}
