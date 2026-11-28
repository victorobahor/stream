import { state } from './state';
import { el, stopAllIframes } from './helpers';
import { renderSportChips, ALL_SPORTS } from './chips';
import { filterSport, loadMatchesWithUI, updateSectionTitle } from './filters';

// ── View switching ──

export function showHome(): void {
  document.body.classList.remove('multiview-active', 'player-active');
  // Resume orb animation only when the tab itself is visible.
  document.body.classList.toggle('bg-paused', document.hidden);
  el('player-view')?.classList.add('hidden');
  el('multiview-view')?.classList.add('hidden');
  el('home-view')?.classList.remove('hidden');
  state.currentMatch = null;
  state.selectedStream = null;
  stopAllIframes();
  document.querySelectorAll('.header-nav-link.active').forEach(l => {
    l.classList.remove('active');
    l.removeAttribute('aria-current');
  });
  setActiveCategory(state.currentCategory);
  window.scrollTo({ top: 0, behavior: 'smooth' });
  updateSectionTitle();
}

// ── Loading states ──

export function showSkeleton(show: boolean): void {
  el('skeleton-grid')?.classList.toggle('hidden', !show);
  if (show) {
    // Loading replaces both outcomes; do not toggle the grid visible again when
    // the skeleton hides — renderMatches owns grid vs empty-state visibility.
    // Toggling the grid here re-showed stale cards under "No matches found".
    el('matches-grid')?.classList.add('hidden');
    el('empty-state')?.classList.add('hidden');
    const matchCount = el('match-count');
    if (matchCount) matchCount.textContent = 'Loading…';
  }
}

export function hideError(): void {
  el('error-state')?.classList.add('hidden');
}

export function showError(msg: string): void {
  el('error-state')?.classList.remove('hidden');
  const errorMsg = el('error-msg');
  if (errorMsg) errorMsg.textContent = msg || 'Something went wrong.';
  el('matches-grid')?.classList.add('hidden');
  el('skeleton-grid')?.classList.add('hidden');
  el('empty-state')?.classList.add('hidden');
}

export function retryLoad(): void {
  void loadMatchesWithUI();
}

// ── Navigation ──

export function setActiveNav(linkEl: HTMLElement | null): void {
  document.querySelectorAll('.nav-link.active, .header-nav-link.active, .category-chip.active').forEach(l => {
    l.classList.remove('active');
    l.removeAttribute('aria-current');
  });
  if (linkEl) {
    linkEl.classList.add('active');
    linkEl.setAttribute('aria-current', 'page');
  }
}

export function setActiveCategory(cat: string): void {
  document.querySelectorAll('.category-chip').forEach(chip => {
    const isActive = (chip as HTMLElement).dataset.value === cat;
    chip.classList.toggle('active', isActive);
    chip.setAttribute('aria-pressed', String(isActive));
    chip.removeAttribute('aria-current');
  });
}

export function toggleMobileMenu(): void {
  const nav = el('mobile-nav');
  const btn = el('mobile-menu-btn');
  if (nav) {
    const isOpen = nav.classList.toggle('open');
    if (btn) btn.setAttribute('aria-expanded', String(isOpen));
  }
}

export function closeMobileMenu(): void {
  el('mobile-nav')?.classList.remove('open');
  el('mobile-menu-btn')?.setAttribute('aria-expanded', 'false');
}

// ── Sports bar rendering ──

export function renderSportsBar(): void {
  renderSportChips(el('sports-bar'), {
    chipClass: 'sport-chip',
    allLabel: 'All Sports',
    withEmoji: true,
    activeId: state.currentSport || ALL_SPORTS,
    onSelect: filterSport,
  });
}
