import type { APIMatch, MultiviewLayout, SavedMultiviewState, SavedSlotData, MultiviewSlot } from '../types';
import { state } from '../state';
import { el, log } from '../helpers';
import { showToast, notStartedMessage, finishedMessage } from '../format';
import { loadStreams, getMatchById, fetchJSON, pickPreferredStream, invalidateStreamsCache, mergeMatchLists, PPV_API, STRMFREE_API } from '../api';
import { renderMultiviewGrid, renderMultiviewSlot, getNumSlotsForLayout } from './grid';
import { MULTIVIEW_STORAGE_KEY } from './storageKey';

/**
 * Home/live loads only the active category, so a saved multiview match may be
 * absent from `state.allMatches` after refresh even though it still exists.
 * Look missing ids up once across both provider catalogs.
 */
async function lookupMatchesByIds(ids: string[]): Promise<Map<string, APIMatch>> {
  const found = new Map<string, APIMatch>();
  const want = new Set<string>();

  for (const id of ids) {
    if (!id) continue;
    const local = getMatchById(id);
    if (local) found.set(id, local);
    else want.add(id);
  }
  if (want.size === 0) return found;

  try {
    const [sfResult, ppvResult] = await Promise.allSettled([
      fetchJSON<APIMatch[]>(`${STRMFREE_API}/matches`),
      fetchJSON<APIMatch[]>(`${PPV_API}/matches`),
    ]);
    const primary = sfResult.status === 'fulfilled' && Array.isArray(sfResult.value) ? sfResult.value : [];
    const ppv = ppvResult.status === 'fulfilled' && Array.isArray(ppvResult.value) ? ppvResult.value : [];
    for (const match of mergeMatchLists(primary, ppv)) {
      if (want.has(match.id)) {
        found.set(match.id, match);
        want.delete(match.id);
      }
    }
  } catch (e) {
    log('warn', 'Multiview restore lookup failed:', e);
  }
  return found;
}

const VALID_LAYOUTS: MultiviewLayout[] = ['1x2', '2x2'];

function isValidLayout(layout: unknown): layout is MultiviewLayout {
  return typeof layout === 'string' && VALID_LAYOUTS.includes(layout as MultiviewLayout);
}

function isValidSlotData(slot: unknown): slot is SavedSlotData {
  if (!slot || typeof slot !== 'object') return false;
  const s = slot as Record<string, unknown>;
  return (
    typeof s.matchId === 'string' &&
    s.matchId.length > 0 &&
    typeof s.sourceName === 'string' &&
    s.sourceName.length > 0 &&
    typeof s.streamIndex === 'number' &&
    s.streamIndex >= 0
  );
}

function isValidSavedState(data: unknown): data is SavedMultiviewState {
  if (!data || typeof data !== 'object') return false;
  const d = data as Record<string, unknown>;
  if (!isValidLayout(d.layout)) return false;
  if (!Array.isArray(d.slots)) return false;
  return d.slots.every((s: unknown) => s === null || isValidSlotData(s));
}

// ── Match stream loading into active slot ──

/**
 * Whether the user picked the active slot themselves, as opposed to it being
 * left over from the previous load. An explicit pick is always honoured.
 */
let activeSlotPickedByUser = false;

export function markActiveSlotPicked(): void {
  activeSlotPickedByUser = true;
}

export function loadMatchStreamsIntoActiveSlot(matchId: string): void {
  const match = getMatchById(matchId);
  if (!match) return;

  let targetSlot = state.multiviewActiveSlot;
  const numSlots = getNumSlotsForLayout(state.multiviewLayout);
  if (targetSlot >= numSlots) {
    targetSlot = 0;
  }

  // The active slot used to be overwritten unconditionally, so clicking a slot
  // and hitting "Load Stream" filled a different one. Now a slot the user
  // actually clicked always wins; the first-empty fallback only applies to a
  // leftover target, which keeps "load several in a row" filling the grid.
  if (!activeSlotPickedByUser && state.multiviewSlots[targetSlot] !== null) {
    const firstEmpty = state.multiviewSlots.findIndex((slot, i) => i < numSlots && slot === null);
    if (firstEmpty !== -1) targetSlot = firstEmpty;
  }
  activeSlotPickedByUser = false;

  state.multiviewActiveSlot = targetSlot;

  if (match.sources && match.sources.length > 0) {
    void loadMultiviewSlotStream(targetSlot, match, match.sources[0].source, 0);
  } else {
    showToast('No sources available for this match.', 'error');
  }
}

// ── Load stream into a slot ──

/**
 * Newest load request per slot. A slower earlier response must not overwrite
 * the stream the user has since selected.
 */
const slotRequestIds = new Map<number, number>();

function nextRequestId(slotIndex: number): number {
  const id = (slotRequestIds.get(slotIndex) ?? 0) + 1;
  slotRequestIds.set(slotIndex, id);
  return id;
}

export type LoadSlotOptions = {
  /** Suppress toasts — used for background restore on page refresh. */
  silent?: boolean;
  failedEmbeds?: string[];
};

export async function loadMultiviewSlotStream(
  slotIndex: number,
  match: APIMatch,
  sourceName: string,
  streamIndex: number = 0,
  opts: LoadSlotOptions = {},
): Promise<void> {
  const silent = !!opts.silent;

  if (!match || !match.sources || match.sources.length === 0) {
    if (!silent) showToast(`No sources found for ${match?.title || 'match'}.`, 'error');
    return;
  }

  const requestId = nextRequestId(slotIndex);

  state.multiviewSlots[slotIndex] = {
    match,
    sourceName,
    streamIndex,
    loading: true,
    streams: [],
  };

  renderMultiviewSlot(slotIndex);

  const sourceObj = match.sources.find(s => s.source === sourceName) || match.sources[0];
  const activeSource = sourceObj.source;
  const activeId = sourceObj.id;

  const isStale = () => slotRequestIds.get(slotIndex) !== requestId;

  const clearSlotQuietly = (reason: string, userMessage?: string): void => {
    // A temporary provider outage must not erase the viewer's selected match.
    state.multiviewSlots[slotIndex] = {
      match, sourceName: activeSource, streamIndex: 0, streams: [], loading: false,
      failedEmbeds: opts.failedEmbeds || [],
      playbackError: userMessage || notStartedMessage(match) || finishedMessage(match) || 'No live broadcast is available yet. Try again shortly.',
    };
    renderMultiviewSlot(slotIndex);
    saveMultiviewState();
    if (silent) {
      log('warn', reason);
      return;
    }
  };

  const tryNextSource = (message?: string): boolean => {
    const nextSourceIdx = match.sources.findIndex(s => s.source === activeSource) + 1;
    if (nextSourceIdx >= match.sources.length) return false;
    if (message && !silent) showToast(message, 'info');
    void loadMultiviewSlotStream(
      slotIndex,
      match,
      match.sources[nextSourceIdx].source,
      0,
      { silent, failedEmbeds: opts.failedEmbeds },
    );
    return true;
  };

  try {
    const streams = (await loadStreams(activeSource, activeId, sourceObj.category))
      .filter(s => s.embedUrl && !opts.failedEmbeds?.includes(s.embedUrl));
    if (isStale()) return;

    if (streams.length === 0) {
      if (tryNextSource(`Source ${activeSource} failed, trying the next one…`)) return;
      clearSlotQuietly(`Pruned unplayable multiview slot for ${match.title || match.id}`);
      if (!silent) {
        showToast(`No working streams found for ${match.title || 'match'}.`, 'error');
      }
      return;
    }

    const selectedStream =
      streams[streamIndex] || pickPreferredStream(streams) || streams[0];
    state.multiviewSlots[slotIndex] = {
      match,
      sourceName: activeSource,
      streamIndex: streams.indexOf(selectedStream),
      stream: selectedStream,
      streams,
      loading: false,
      failedEmbeds: opts.failedEmbeds || [],
    };

    renderMultiviewSlot(slotIndex);
    saveMultiviewState();
  } catch (err) {
    if (isStale()) return;
    log('error', `Failed loading streams for slot ${slotIndex}:`, err);
    if (tryNextSource()) return;
    clearSlotQuietly(
      `Pruned failed multiview slot for ${match.title || match.id}: ${
        err instanceof Error ? err.message : String(err)
      }`,
      'Could not reach the stream provider. Try again shortly.',
    );
    if (!silent) {
      showToast(`Error loading stream: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }
}

/** Try every stream and then provider once; never mount a third-party iframe. */
export function failMultiviewSlot(i: number, slot: MultiviewSlot, reason?: string): void {
  if (state.multiviewSlots[i] !== slot) return;
  const activeSource = slot.match.sources.find(source => source.source === slot.sourceName);
  if (activeSource) invalidateStreamsCache(activeSource.source, activeSource.id, activeSource.category);
  const failed = new Set(slot.failedEmbeds || []);
  if (slot.stream) failed.add(slot.stream.embedUrl);
  slot.failedEmbeds = [...failed];
  const next = slot.streams.find(stream => !failed.has(stream.embedUrl));
  if (next) {
    slot.stream = next;
    slot.streamIndex = slot.streams.indexOf(next);
    renderMultiviewSlot(i);
    saveMultiviewState();
    return;
  }
  const sourceIndex = slot.match.sources.findIndex(s => s.source === slot.sourceName);
  const source = slot.match.sources[sourceIndex + 1];
  if (source) {
    void loadMultiviewSlotStream(i, slot.match, source.source, 0, { failedEmbeds: [...failed] });
    return;
  }
  slot.playbackError = reason || 'Stream unavailable right now. Try again shortly.';
  renderMultiviewSlot(i);
}

// ── Slot source/stream change ──

export function changeSlotSource(slotIndex: number, sourceName: string): void {
  const slot = state.multiviewSlots[slotIndex];
  if (!slot) return;
  void loadMultiviewSlotStream(slotIndex, slot.match, sourceName, 0);
}

export function changeSlotStreamIndex(slotIndex: number, streamIndex: number): void {
  const slot = state.multiviewSlots[slotIndex];
  if (!slot || !slot.streams) return;
  const selectedStream = slot.streams[streamIndex];
  if (!selectedStream) return;

  slot.streamIndex = streamIndex;
  slot.stream = selectedStream;
  slot.failedEmbeds = [];
  slot.playbackError = undefined;

  // The slot renderer swaps the video only because the embed URL changed, and
  // handles the loading overlay for us.
  renderMultiviewSlot(slotIndex);
  saveMultiviewState();
}

// ── Fullscreen ──

type FullscreenCapable = HTMLElement & {
  requestFullscreen?: () => Promise<void>;
  webkitRequestFullscreen?: () => void;
  msRequestFullscreen?: () => void;
};

function requestElementFullscreen(target: FullscreenCapable): void {
  const req =
    target.requestFullscreen?.() ??
    target.webkitRequestFullscreen?.() ??
    target.msRequestFullscreen?.();
  if (req && typeof (req as Promise<void>).catch === 'function') {
    void (req as Promise<void>).catch(() => {});
  }
}

function exitElementFullscreen(): void {
  const doc = document as Document & {
    webkitFullscreenElement?: Element | null;
    webkitExitFullscreen?: () => void;
    msExitFullscreen?: () => void;
  };
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => {});
    return;
  }
  if (doc.webkitFullscreenElement) {
    doc.webkitExitFullscreen?.();
  }
}

function toggleElementFullscreen(target: FullscreenCapable | null): void {
  if (!target) return;
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  const active = document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
  if (active === target) {
    exitElementFullscreen();
    return;
  }
  requestElementFullscreen(target);
}

export function fullscreenMultiviewSlot(slotIndex: number): void {
  const slotEl = document.querySelector(
    `.mv-slot[data-index="${slotIndex}"]`,
  ) as FullscreenCapable | null;
  toggleElementFullscreen(slotEl);
}

/** Expand the whole multiview grid to fill the display. */
export function fullscreenMultiviewGrid(): void {
  toggleElementFullscreen(el('multiview-grid-container') as FullscreenCapable | null);
}

// ── Sidebar toggle ──

export function toggleMultiviewSidebar(): void {
  state.multiviewSidebarOpen = !state.multiviewSidebarOpen;
  const sidebar = el('multiview-sidebar');
  if (sidebar) {
    sidebar.classList.toggle('collapsed', !state.multiviewSidebarOpen);
  }
  const toggleBtn = el('toggle-multiview-sidebar');
  if (toggleBtn) {
    toggleBtn.classList.toggle('active', state.multiviewSidebarOpen);
    toggleBtn.setAttribute('aria-expanded', String(state.multiviewSidebarOpen));
  }
}

// ── Clear slots ──

export function clearAllMultiviewSlots(): void {
  state.multiviewSlots = [null, null, null, null];
  state.multiviewSlots.forEach((_, i) => {
    nextRequestId(i); // invalidate any load still in flight
    renderMultiviewSlot(i);
  });
  saveMultiviewState();
  showToast('All slots cleared.', 'info');
}

export function clearMultiviewSlot(slotIndex: number): void {
  state.multiviewSlots[slotIndex] = null;
  nextRequestId(slotIndex);
  renderMultiviewSlot(slotIndex);
  saveMultiviewState();
}

// ── Persistence ──

export function saveMultiviewState(): void {
  try {
    const slotsData = state.multiviewSlots.map(s => {
      if (!s) return null;
      return {
        matchId: s.match.id,
        sourceName: s.sourceName,
        streamIndex: s.streamIndex,
      };
    });

    const data = {
      layout: state.multiviewLayout,
      slots: slotsData,
    };

    localStorage.setItem(MULTIVIEW_STORAGE_KEY, JSON.stringify(data));
  } catch (e) {
    log('warn', 'Failed to save multiview state:', e);
  }
}

export async function loadMultiviewState(): Promise<void> {
  try {
    const saved = localStorage.getItem(MULTIVIEW_STORAGE_KEY);
    if (!saved) return;
    const data = JSON.parse(saved);
    if (!isValidSavedState(data)) {
      log('warn', 'Invalid multiview state in localStorage, ignoring');
      return;
    }
    if (data.layout) {
      state.multiviewLayout = data.layout;
      document.querySelectorAll('.layout-btn').forEach(btn => {
        const isActive = (btn as HTMLElement).dataset.layout === data.layout;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', String(isActive));
      });
    }
    // Build the slot elements up front so the restores below can paint into
    // them individually instead of rebuilding the grid once per saved slot.
    renderMultiviewGrid();
    if (!data.slots || !Array.isArray(data.slots)) return;

    const ids = data.slots
      .map(s => s?.matchId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    const matches = await lookupMatchesByIds(ids);

    let missing = 0;
    data.slots.forEach((s: SavedSlotData | null, idx: number) => {
      if (!s || !s.matchId) return;
      const match = matches.get(s.matchId);
      if (match) {
        // Background restore must not toast on every refresh when a source is dead.
        void loadMultiviewSlotStream(idx, match, s.sourceName, s.streamIndex, { silent: true });
      } else {
        missing++;
        state.multiviewSlots[idx] = null;
        renderMultiviewSlot(idx);
      }
    });

    // Drop dead ids from storage quietly — do not toast on every page refresh.
    // Matches often fall out of the Live grid while still restorable via lookup;
    // only truly gone events are pruned here.
    if (missing > 0) {
      saveMultiviewState();
      log('warn', `Pruned ${missing} unavailable multiview slot(s) from saved state`);
    }
  } catch (e) {
    log('warn', 'Failed to load multiview state:', e);
  }
}
