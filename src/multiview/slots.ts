import type { APIMatch, MultiviewLayout, MultiviewSlot, SavedMultiviewState, SavedSlotData } from '../types';
import { state } from '../state';
import { el, log } from '../helpers';
import { capitalize, finishedMessage, formatStart, matchTitle, notStartedMessage } from '../format';
import { getMatchById, invalidateStreamsCache, isMoreToCome, loadStreams, pickPreferredStream } from '../api';
import { mayStillOpen } from '../schedule';
import { announce, showToast } from '../toast';
import { getNumSlotsForLayout, renderMultiviewSlot } from './grid';

const STORAGE_KEY = 'streamzone_multiview';

// ── Which screen gets the next match ──

/** Whether the viewer chose the target screen, rather than it being the next free one. */
let targetPickedByViewer = false;

export function pickTargetSlot(i: number): void {
  state.multiviewActiveSlot = i;
  targetPickedByViewer = true;
  syncTarget();
}

/** Keep the highlight on the screen the next match will really go to. */
export function syncTarget(): void {
  const count = getNumSlotsForLayout(state.multiviewLayout);
  const firstEmpty = state.multiviewSlots.findIndex((slot, i) => i < count && !slot);
  if (!targetPickedByViewer && firstEmpty !== -1) state.multiviewActiveSlot = firstEmpty;
  if (state.multiviewActiveSlot >= count) state.multiviewActiveSlot = 0;
  document.querySelectorAll('.mv-slot').forEach((slotEl, i) => {
    slotEl.classList.toggle('active-target', i === state.multiviewActiveSlot);
  });
  const name = el('mv-target');
  if (name) name.textContent = `screen ${state.multiviewActiveSlot + 1}`;
  el('clear-multiview')?.setAttribute('aria-disabled', String(state.multiviewSlots.every(slot => !slot)));
}

function slotElement(i: number): HTMLElement | undefined {
  return el('multiview-grid-container')?.children[i] as HTMLElement | undefined;
}

export function focusSlot(i: number): void {
  slotElement(i)?.querySelector<HTMLElement>('.mv-slot-title')?.focus();
}

export function loadMatchIntoTargetSlot(matchId: string): void {
  const match = getMatchById(matchId);
  if (!match) return;
  const target = state.multiviewActiveSlot;
  targetPickedByViewer = false;
  void loadMultiviewSlotStream(target, match, match.sources[0].source);

  // On a phone the list is below the screens, so show where the match went as well.
  const message = `${matchTitle(match)} is on screen ${target + 1}`;
  const box = slotElement(target)?.getBoundingClientRect();
  if (!box || (box.bottom > 0 && box.top < window.innerHeight)) announce(message);
  else showToast(message, { action: { label: 'Show', onClick: () => focusSlot(target) } });
}

// ── Load a stream onto a screen ──

/**
 * Newest load request per screen. A slower earlier response must not overwrite
 * the stream the viewer has since selected.
 */
const slotRequestIds = new Map<number, number>();

function nextRequestId(slotIndex: number): number {
  const id = (slotRequestIds.get(slotIndex) ?? 0) + 1;
  slotRequestIds.set(slotIndex, id);
  return id;
}

export interface LoadSlotOptions {
  streamIndex?: number;
  failedEmbeds?: string[];
  /** Try even though the match has not started yet. */
  force?: boolean;
  /** The viewer was told that this match opens by itself. */
  waiting?: boolean;
}

function setSlot(slotIndex: number, slot: MultiviewSlot): void {
  state.multiviewSlots[slotIndex] = slot;
  renderMultiviewSlot(slotIndex);
}

function waitingMessage(match: APIMatch): string {
  return match.date > Date.now()
    ? `${capitalize(`starts ${formatStart(match.date)}`)}. It will open here by itself.`
    : 'The stream isn’t open yet. Trying again every minute.';
}

/** Nothing plays. That is only an error once the match is no longer about to open. */
function giveUp(slot: MultiviewSlot, message: string): void {
  slot.waiting = !!slot.waiting && mayStillOpen(slot.match);
  slot.playbackError = slot.waiting ? waitingMessage(slot.match) : message;
}

export async function loadMultiviewSlotStream(
  slotIndex: number,
  match: APIMatch,
  sourceName: string,
  options: LoadSlotOptions = {},
): Promise<void> {
  const requestId = nextRequestId(slotIndex);
  forgetSavedSlot(slotIndex);
  const sourceIndex = Math.max(0, match.sources.findIndex(s => s.source === sourceName));
  const source = match.sources[sourceIndex];
  const failedEmbeds = options.failedEmbeds ?? [];
  const waiting = options.waiting || match.date > Date.now();
  const base = { match, sourceName: source.source, streamIndex: 0, streams: [], failedEmbeds, waiting };
  setSlot(slotIndex, { ...base, streamIndex: options.streamIndex ?? 0, loading: true });

  let streams: MultiviewSlot['streams'] = [];
  let couldNotLoad = false;
  try {
    streams = (await loadStreams(source.source, source.id, source.category))
      .filter(s => s.embedUrl && !failedEmbeds.includes(s.embedUrl));
  } catch (err) {
    log('warn', `Failed loading streams for screen ${slotIndex + 1}:`, err);
    couldNotLoad = true;
  }
  if (slotRequestIds.get(slotIndex) !== requestId) return;

  const isWaiting = !options.force && !!notStartedMessage(match);
  if (streams.length === 0 && !isWaiting) {
    const next = match.sources[sourceIndex + 1];
    if (next) {
      void loadMultiviewSlotStream(slotIndex, match, next.source, { failedEmbeds, force: options.force, waiting });
      return;
    }
    // A provider outage must not lose the match the viewer picked.
    const slot: MultiviewSlot = { ...base, loading: false };
    giveUp(slot, couldNotLoad
      ? 'The stream provider isn’t answering. Try again in a moment.'
      : finishedMessage(match) ?? 'No stream is available for this match yet. Try again shortly.');
    setSlot(slotIndex, slot);
    saveMultiviewState();
    return;
  }

  const stream = streams[options.streamIndex ?? 0] ?? pickPreferredStream(streams);
  setSlot(slotIndex, {
    ...base,
    stream,
    streams,
    streamIndex: stream ? streams.indexOf(stream) : 0,
    loading: false,
    // Hours before the start there is nothing to connect to, so do not try.
    ...(isWaiting ? { playbackError: waitingMessage(match) } : {}),
  });
  saveMultiviewState();
}

/** Playback failed: try every stream, then every provider, once each. */
export function failMultiviewSlot(i: number, slot: MultiviewSlot, reason?: string): void {
  if (state.multiviewSlots[i] !== slot) return;
  const sourceIndex = slot.match.sources.findIndex(s => s.source === slot.sourceName);
  const source = slot.match.sources[sourceIndex];
  if (source) invalidateStreamsCache(source.source, source.id, source.category);

  const failed = new Set(slot.failedEmbeds);
  if (slot.stream) failed.add(slot.stream.embedUrl);
  slot.failedEmbeds = [...failed];

  // Before the start every stream fails the same way; trying them all helps nobody.
  if (notStartedMessage(slot.match)) {
    slot.waiting = true;
    slot.playbackError = `That stream isn’t open yet. ${waitingMessage(slot.match)}`;
    renderMultiviewSlot(i);
    return;
  }

  const next = slot.streams.find(stream => !failed.has(stream.embedUrl));
  if (next) {
    slot.stream = next;
    slot.streamIndex = slot.streams.indexOf(next);
    renderMultiviewSlot(i);
    saveMultiviewState();
    return;
  }
  const nextSource = slot.match.sources[sourceIndex + 1];
  if (nextSource) {
    void loadMultiviewSlotStream(i, slot.match, nextSource.source, { failedEmbeds: [...failed], force: true, waiting: slot.waiting });
    return;
  }
  giveUp(slot, reason ?? 'This stream could not be played right now. Try again shortly.');
  renderMultiviewSlot(i);
}

/** Start again from the first provider. */
export function retryMultiviewSlot(i: number): void {
  const slot = state.multiviewSlots[i];
  if (slot) void loadMultiviewSlotStream(i, slot.match, slot.match.sources[0].source, { force: true, waiting: slot.waiting });
}

/** Runs every minute, from shortly before a waiting match starts until it plays. */
export function openWaitingSlots(): void {
  state.multiviewSlots.forEach((slot, i) => {
    // Without an error it is still connecting.
    if (slot?.waiting && slot.playbackError && !notStartedMessage(slot.match)) retryMultiviewSlot(i);
  });
}

export function changeSlotSource(slotIndex: number, sourceName: string): void {
  const slot = state.multiviewSlots[slotIndex];
  if (slot) void loadMultiviewSlotStream(slotIndex, slot.match, sourceName, { waiting: slot.waiting });
}

export function changeSlotStreamIndex(slotIndex: number, streamIndex: number): void {
  const slot = state.multiviewSlots[slotIndex];
  const stream = slot?.streams[streamIndex];
  if (!slot || !stream) return;
  slot.streamIndex = streamIndex;
  slot.stream = stream;
  slot.failedEmbeds = [];
  slot.playbackError = undefined;
  renderMultiviewSlot(slotIndex);
  saveMultiviewState();
}

// ── Fullscreen ──

type LegacyFullscreenElement = HTMLElement & { webkitRequestFullscreen?: () => void };
type LegacyFullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void;
};
/** iPhones can only show a video full screen, not a page element. */
type IPhoneVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

function toggleFullscreen(target: LegacyFullscreenElement | null): boolean {
  if (!target) return false;
  const doc = document as LegacyFullscreenDocument;
  if ((doc.fullscreenElement ?? doc.webkitFullscreenElement) === target) {
    if (doc.exitFullscreen) void doc.exitFullscreen().catch(() => {});
    else doc.webkitExitFullscreen?.();
    return true;
  }
  if (target.requestFullscreen) void target.requestFullscreen().catch(() => {});
  else if (target.webkitRequestFullscreen) target.webkitRequestFullscreen();
  else return false;
  return true;
}

export function fullscreenMultiviewSlot(slotIndex: number): void {
  const slotEl: LegacyFullscreenElement | undefined = slotElement(slotIndex);
  if (!slotEl || toggleFullscreen(slotEl)) return;
  slotEl.querySelector<IPhoneVideo>('.mv-video')?.webkitEnterFullscreen?.();
}

/** Expand every screen together to fill the display. */
export function fullscreenMultiviewGrid(): void {
  toggleFullscreen(el('multiview-grid-container'));
}

// ── Match list ──

export function toggleMultiviewSidebar(): void {
  state.multiviewSidebarOpen = !state.multiviewSidebarOpen;
  el('multiview-view')?.classList.toggle('list-closed', !state.multiviewSidebarOpen);
  el('toggle-multiview-sidebar')?.setAttribute('aria-expanded', String(state.multiviewSidebarOpen));
}

// ── Clear ──

export function clearMultiviewSlot(slotIndex: number): void {
  nextRequestId(slotIndex);
  forgetSavedSlot(slotIndex);
  state.multiviewSlots[slotIndex] = null;
  renderMultiviewSlot(slotIndex);
  saveMultiviewState();
}

export function clearAllMultiviewSlots(): void {
  const before = state.multiviewSlots;
  if (before.every(slot => !slot)) return;
  before.forEach((_, i) => {
    nextRequestId(i); // drop anything still loading
    forgetSavedSlot(i);
  });
  state.multiviewSlots = before.map(() => null);
  before.forEach((_, i) => renderMultiviewSlot(i));
  saveMultiviewState();

  const undo = () => before.forEach((slot, i) => {
    // Something new may be on this screen by now.
    if (!slot || state.multiviewSlots[i]) return;
    void loadMultiviewSlotStream(i, slot.match, slot.sourceName, { streamIndex: slot.streamIndex, waiting: slot.waiting });
  });
  showToast('All screens cleared', {
    action: { label: 'Undo', onClick: undo },
    spoken: 'All screens cleared. The next button is Undo.',
    opener: el('clear-multiview'),
  });
}

// ── Saved screens ──

function isValidLayout(layout: unknown): layout is MultiviewLayout {
  return layout === '1x2' || layout === '2x2';
}

function isValidSlotData(slot: unknown): slot is SavedSlotData {
  if (!slot || typeof slot !== 'object') return false;
  const s = slot as Record<string, unknown>;
  return (
    typeof s.matchId === 'string' && s.matchId.length > 0 &&
    typeof s.sourceName === 'string' && s.sourceName.length > 0 &&
    typeof s.streamIndex === 'number' && s.streamIndex >= 0
  );
}

function readSavedState(): SavedMultiviewState | null {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as SavedMultiviewState | null;
    if (!data || !isValidLayout(data.layout) || !Array.isArray(data.slots)) return null;
    return { layout: data.layout, slots: data.slots.map(slot => (isValidSlotData(slot) ? slot : null)) };
  } catch (err) {
    log('warn', 'Failed to read saved Multi View screens:', err);
    return null;
  }
}

export function saveMultiviewState(): void {
  const data: SavedMultiviewState = {
    layout: state.multiviewLayout,
    // A saved match that could not be reopened yet keeps its place.
    slots: state.multiviewSlots.map((slot, i) => (slot ? {
      matchId: slot.match.id,
      sourceName: slot.sourceName,
      streamIndex: slot.streamIndex,
    } : pendingRestore?.slots[i] ?? null)),
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch (err) {
    log('warn', 'Failed to save Multi View screens:', err);
  }
}

/** Saved screens waiting for the catalog; null once restored, or when there were none. */
let pendingRestore: SavedMultiviewState | null | undefined;

/** The viewer has put something else on this screen, or cleared it. */
function forgetSavedSlot(i: number): void {
  if (pendingRestore) pendingRestore.slots[i] = null;
}

/** First visit only: use the saved number of screens before anything is drawn. */
export function restoreLayout(): void {
  if (pendingRestore !== undefined) return;
  pendingRestore = readSavedState();
  if (pendingRestore) state.multiviewLayout = pendingRestore.layout;
}

/**
 * Reopen the saved matches that are listed. The others wait for as long as a
 * provider is slow or down, since it may be the one that has them.
 */
export function restoreSlots(): void {
  if (!pendingRestore || !state.matchesLoadedAt) return;
  pendingRestore.slots.forEach((saved, i) => {
    const match = saved && getMatchById(saved.matchId);
    if (match) void loadMultiviewSlotStream(i, match, saved.sourceName, { streamIndex: saved.streamIndex });
  });
  if (state.missingProviders.length === 0 && !isMoreToCome()) pendingRestore = null;
}
