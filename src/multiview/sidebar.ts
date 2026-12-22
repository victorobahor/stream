import type { APIMatch } from '../types';
import { state } from '../state';
import { h } from '../dom';
import { el } from '../helpers';
import { matchTitle } from '../format';
import { renderSportChips } from '../chips';
import { announce } from '../toast';
import { currentView } from '../views';
import { renderMatchGroups, rowMeta } from './matchList';
import { loadMatchIntoTargetSlot } from './slots';

export function handleMultiviewSearch(query: string): void {
  state.multiviewSearchQuery = query.trim();
  announce(applyMultiviewSidebarFilters());
}

function renderRow(match: APIMatch, now: number): HTMLLIElement {
  const title = matchTitle(match);
  return h('li', { class: 'sidebar-match-card', draggable: 'true', 'data-id': match.id },
    h('span', { class: 'mv-card-info' }, h('span', { class: 'mv-card-title' }, title), rowMeta(match, now)),
    h('button', { type: 'button', class: 'btn', 'aria-label': `Load stream: ${title}` }, 'Load stream'));
}

let eventsBound = false;

function bindEvents(container: HTMLElement): void {
  if (eventsBound) return;
  eventsBound = true;
  const cardOf = (e: Event) => (e.target as Element).closest<HTMLElement>('.sidebar-match-card');

  container.addEventListener('click', e => {
    if (!(e.target as Element).closest('button')) return;
    const id = cardOf(e)?.dataset.id;
    if (id) loadMatchIntoTargetSlot(id);
  });
  container.addEventListener('dragstart', e => {
    const id = cardOf(e)?.dataset.id;
    if (!id || !e.dataTransfer) return;
    e.dataTransfer.setData('text/plain', id);
    e.dataTransfer.effectAllowed = 'copy';
    // Any screen can take it, so every screen shows it.
    document.body.classList.add('mv-dragging');
  });
  container.addEventListener('dragend', () => {
    document.body.classList.remove('mv-dragging');
    // Catch up with whatever arrived meanwhile.
    applyMultiviewSidebarFilters();
  });
}

function applyMultiviewSidebarFilters(): string {
  const container = el('multiview-match-list');
  // `renderMultiviewSidebar` draws the list when the view is opened.
  if (!container || currentView() !== 'multiview') return '';
  // The end of a drag is reported to the row it began on, so that row has to stay.
  if (document.body.classList.contains('mv-dragging')) return '';
  bindEvents(container);
  return renderMatchGroups(container, state.multiviewSearchQuery, state.multiviewSportFilter, renderRow);
}

export function renderMultiviewSidebar(): void {
  renderSportChips(el('multiview-sports-filter'), {
    chipClass: 'mini-sport-chip',
    allLabel: 'All',
    activeId: state.multiviewSportFilter,
    onSelect: id => {
      state.multiviewSportFilter = id;
      announce(applyMultiviewSidebarFilters());
    },
  });
  applyMultiviewSidebarFilters();
}
