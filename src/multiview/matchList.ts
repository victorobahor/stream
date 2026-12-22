import type { APIMatch } from '../types';
import { state } from '../state';
import { h, keepFocus, reconcile } from '../dom';
import { filterMatchesBySearch } from '../helpers';
import { formatWhen, isMatchLive, plural } from '../format';
import { sportLabel } from '../cards';
import { filterBySport, groupMatches, nextUp, upcomingMatches } from '../schedule';

/** Upcoming matches offered before anyone searches. */
const NEXT_LIMIT = 12;
/** Most rows drawn per group; a search narrows the rest. */
const GROUP_LIMIT = 60;

interface MatchGroup {
  title: string;
  matches: APIMatch[];
}

/** What can go on a screen: on air first, then what starts next. A search covers the whole schedule. */
function pickMatches(query: string, sport: string, now: number): MatchGroup[] {
  const matches = filterMatchesBySearch(filterBySport(state.allMatches, sport, now), query);
  const onAir = groupMatches(matches.filter(m => isMatchLive(m, now)), now).flatMap(section => section.matches);
  const next = query ? upcomingMatches(matches, now).slice(0, GROUP_LIMIT) : nextUp(matches, NEXT_LIMIT, now);
  return [
    { title: 'On air now', matches: onAir.slice(0, GROUP_LIMIT) },
    { title: 'Coming up', matches: next },
  ].filter(group => group.matches.length > 0);
}

function emptyText(query: string): string {
  if (!state.matchesLoadedAt) return state.loadFailed ? 'The matches didn’t load.' : 'Loading matches…';
  return query ? `No matches for “${query}”.` : 'Nothing on air or coming up here.';
}

function emptyNote(query: string): HTMLElement {
  return h('div', { class: 'mv-list-empty' },
    h('p', {}, emptyText(query)),
    !state.matchesLoadedAt && state.loadFailed && h('button', { type: 'button', class: 'btn', 'data-action': 'retryMatches' }, 'Try again'));
}

/** Sport, then "Live" or the start time. */
export function rowMeta(match: APIMatch, now: number): HTMLElement {
  return h('span', { class: 'mv-card-meta' },
    sportLabel(match.category),
    isMatchLive(match, now)
      ? h('span', { class: 'mv-card-live' }, 'Live')
      : h('span', {}, formatWhen(match.date, now)));
}

/**
 * Draw the grouped list both the sidebar and the picker use, keeping rows that have not changed.
 * Returns what it shows in a few words, for screen readers.
 */
export function renderMatchGroups(
  container: HTMLElement,
  query: string,
  sport: string,
  renderRow: (match: APIMatch, now: number) => HTMLLIElement,
): string {
  const now = Date.now();
  const groups = pickMatches(query, sport, now);
  if (groups.length === 0) {
    const note = emptyNote(query);
    if (!container.firstElementChild?.isEqualNode(note)) {
      const hadFocus = container.contains(document.activeElement);
      container.replaceChildren(note);
      if (hadFocus) note.querySelector('button')?.focus();
    }
    return emptyText(query);
  }
  const matchOf = (button: HTMLElement) => button.closest<HTMLElement>('[data-id]')?.dataset.id ?? null;
  keepFocus(container, 'button', matchOf, () => reconcile(container, groups, group => group.title, (group, existing) => {
    const section = existing ?? h('section', { class: 'mv-list-group' }, h('h3', {}, group.title), h('ul', { role: 'list' }));
    reconcile(section.lastElementChild as HTMLElement, group.matches, m => m.id, (match, row) => {
      const fresh = renderRow(match, now);
      return row?.isEqualNode(fresh) ? row : fresh;
    });
    return section;
  }));
  return plural(groups.reduce((sum, group) => sum + group.matches.length, 0), 'match', 'matches');
}
