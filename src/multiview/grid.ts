import type { MultiviewLayout, MultiviewSlot } from '../types';
import { state } from '../state';
import { h, icon } from '../dom';
import { el, sanitizeUrl } from '../helpers';
import { finishedMessage, matchTitle, streamNames } from '../format';
import { getMatchById, sourceLabel } from '../api';
import { hasNativeHls, playNativeHls, stopNativeHls } from '../hlsPlayer';
import { isPlaybackSuspended } from '../mediaStop';
import { announce } from '../toast';
import { isListStale, refreshList } from '../home';
import type { Navigation } from '../router';
import { currentView } from '../views';
import { openMvModal, refreshMvModal } from './modal';
import { renderMultiviewSidebar } from './sidebar';
import {
  changeSlotSource,
  changeSlotStreamIndex,
  clearMultiviewSlot,
  failMultiviewSlot,
  fullscreenMultiviewSlot,
  loadMultiviewSlotStream,
  openWaitingSlots,
  pickTargetSlot,
  restoreLayout,
  restoreSlots,
  retryMultiviewSlot,
  saveMultiviewState,
  syncTarget,
} from './slots';

export function getNumSlotsForLayout(layout: MultiviewLayout): number {
  return layout === '2x2' ? 4 : 2;
}

function mvPlayerKey(i: number): string {
  return `mv-${i}`;
}

// ── Sound ──

/** The one screen with sound. Kept here so changing its stream does not silence it. */
let soundSlot: number | null = null;

function setSoundSlot(i: number | null): void {
  soundSlot = i;
  document.querySelectorAll<HTMLElement>('.mv-slot').forEach((slotEl, index) => {
    const isOn = index === soundSlot;
    const video = slotEl.querySelector<HTMLVideoElement>('.mv-video');
    if (video && video.muted === isOn) video.muted = !isOn;
    const button = slotEl.querySelector<HTMLElement>('[data-slot-action="audio"]');
    if (!button || button.getAttribute('aria-pressed') === String(isOn)) return;
    button.setAttribute('aria-pressed', String(isOn));
    button.title = isOn ? 'Mute' : 'Play sound';
    button.replaceChildren(icon(isOn ? 'sound' : 'muted'));
  });
}

// ── Screens ──

function control(action: string, label: string, iconName: string): HTMLButtonElement {
  return h('button', { type: 'button', class: 'mv-control', 'data-slot-action': action, 'aria-label': label, title: label }, icon(iconName));
}

/** Built once per screen; only the parts that change are updated, so focus stays put. */
function createSlotElement(i: number): HTMLElement {
  const sound = control('audio', 'Sound', 'muted');
  sound.setAttribute('aria-pressed', 'false');
  sound.title = 'Play sound';
  const slotEl = h('div', { class: 'mv-slot', 'data-index': i, role: 'group', 'aria-label': `Screen ${i + 1}` },
    h('div', { class: 'mv-slot-header' },
      h('button', { type: 'button', class: 'mv-slot-title', 'data-slot-action': 'choose' }),
      h('select', { 'data-slot-action': 'change-source', 'aria-label': 'Provider' }),
      h('select', { 'data-slot-action': 'change-stream', 'aria-label': 'Stream' }),
      sound,
      control('fullscreen', 'Fullscreen', 'expand'),
      control('clear', 'Close', 'close')),
    h('div', { class: 'mv-stage' }));
  attachSlotEvents(slotEl, i);
  return slotEl;
}

function attachSlotEvents(slotEl: HTMLElement, i: number): void {
  slotEl.addEventListener('dragover', e => e.preventDefault());
  slotEl.addEventListener('dragenter', e => {
    e.preventDefault();
    slotEl.classList.add('drag-over');
  });
  slotEl.addEventListener('dragleave', e => {
    if (!slotEl.contains(e.relatedTarget as Node | null)) slotEl.classList.remove('drag-over');
  });
  slotEl.addEventListener('drop', e => {
    e.preventDefault();
    slotEl.classList.remove('drag-over');
    const match = getMatchById(e.dataTransfer?.getData('text/plain'));
    if (match) void loadMultiviewSlotStream(i, match, match.sources[0].source);
  });

  slotEl.addEventListener('change', e => {
    const select = (e.target as Element).closest('select');
    delete slotEl.dataset.said;
    if (select?.dataset.slotAction === 'change-source') changeSlotSource(i, select.value);
    else if (select) changeSlotStreamIndex(i, Number(select.value));
  });

  // The video's own mute button counts too. The event does not bubble, hence `capture`.
  slotEl.addEventListener('volumechange', e => {
    const { muted, readyState } = e.target as HTMLVideoElement;
    if (!muted && soundSlot !== i) setSoundSlot(i);
    // A new video is muted before it has a picture. That is not the viewer's doing.
    else if (muted && soundSlot === i && readyState > 0) setSoundSlot(null);
  }, { capture: true });

  slotEl.addEventListener('click', e => {
    const target = e.target as Element;
    const button = target.closest<HTMLElement>('[data-slot-action]');
    if (button?.getAttribute('aria-disabled') === 'true') return;
    switch (button?.dataset.slotAction) {
      case 'choose': openMvModal(i); return;
      case 'audio': setSoundSlot(soundSlot === i ? null : i); return;
      case 'fullscreen': fullscreenMultiviewSlot(i); return;
      case 'retry':
        delete slotEl.dataset.said;
        retryMultiviewSlot(i);
        return;
      case 'clear': clearMultiviewSlot(i); return;
      default:
        // Clicking the picture marks this screen for the next match.
        if (!target.closest('.mv-slot-header')) pickTargetSlot(i);
    }
  });
}

function setOptions(select: HTMLSelectElement, options: { value: string; label: string }[], value: string): void {
  const signature = JSON.stringify(options);
  if (select.dataset.options !== signature) {
    select.dataset.options = signature;
    select.replaceChildren(...options.map(option => h('option', { value: option.value }, option.label)));
  }
  select.value = value;
  // A single option is not a choice.
  select.hidden = options.length < 2;
}

function updateHeader(slotEl: HTMLElement, slot: MultiviewSlot): void {
  const name = matchTitle(slot.match);
  const title = slotEl.querySelector<HTMLElement>('.mv-slot-title')!;
  if (title.textContent !== name) {
    title.textContent = name;
    title.title = `${name} (change match)`;
    title.setAttribute('aria-label', `${name}, change match`);
    delete slotEl.dataset.said;
  }
  // Choosing the sound of a screen without a picture would silence the one that has it.
  slotEl.querySelector('[data-slot-action="audio"]')!.setAttribute('aria-disabled', String(!!slot.playbackError));
  const [source, stream] = slotEl.querySelectorAll('select');
  setOptions(source, slot.match.sources.map(s => ({ value: s.source, label: sourceLabel(s.source) })), slot.sourceName);
  setOptions(stream, streamNames(slot.streams).map((label, n) => ({ value: String(n), label })), String(slot.streamIndex));
}

/** Swap what is on the screen without losing the keyboard's place on it. */
function setStage(slotEl: HTMLElement, ...content: Node[]): void {
  const hadFocus = slotEl.contains(document.activeElement);
  const isEmpty = slotEl.classList.contains('empty');
  slotEl.querySelector('.mv-stage')!.replaceChildren(...content);
  if (hadFocus && (isEmpty || !slotEl.contains(document.activeElement))) {
    slotEl.querySelector<HTMLElement>(isEmpty ? '.mv-stage button' : '.mv-slot-title')?.focus({ preventScroll: true });
  }
}

function emptyPanel(i: number): HTMLElement {
  const button = h('button', { type: 'button', class: 'btn', 'data-slot-action': 'choose' }, icon('plus'), 'Add stream');
  return h('div', { class: 'mv-message' }, h('p', { class: 'mv-screen-name' }, `Screen ${i + 1}`), button);
}

function loadingPanel(): HTMLElement {
  return h('div', { class: 'mv-message mv-loading' }, h('div', { class: 'spinner' }), h('p', {}, 'Opening stream…'));
}

function errorPanel(slot: MultiviewSlot): HTMLElement {
  return h('div', { class: 'mv-message' },
    h('p', {}, slot.playbackError ?? ''),
    h('button', { type: 'button', class: 'btn', 'data-slot-action': 'retry' }, slot.waiting ? 'Try now' : 'Retry stream'));
}

function startVideo(slotEl: HTMLElement, i: number, slot: MultiviewSlot, url: string): void {
  const video = h('video', { class: 'mv-video', controls: true, playsinline: true, 'aria-label': matchTitle(slot.match) });
  video.muted = true;
  video.dataset.embedUrl = url;
  const loading = loadingPanel();
  setStage(slotEl, video, loading);

  const isCurrent = () =>
    !isPlaybackSuspended() && currentView() === 'multiview' && state.multiviewSlots[i] === slot && video.isConnected;
  let unavailableReason: string | undefined;
  const failed = () => {
    if (isCurrent()) failMultiviewSlot(i, slot, finishedMessage(slot.match) ?? unavailableReason);
  };
  void playNativeHls(url, {
    key: mvPlayerKey(i),
    video,
    onReady: () => {
      if (!isCurrent()) return;
      slot.waiting = false;
      delete slotEl.dataset.said;
      loading.remove();
      if (soundSlot === i) video.muted = false;
    },
    onError: failed,
    onUnavailable: message => { unavailableReason = message; },
  }).then(ok => { if (!ok) failed(); }).catch(failed);
}

/** Bring one screen in line with `state.multiviewSlots[i]`. */
function updateSlotElement(slotEl: HTMLElement, i: number): void {
  const slot = state.multiviewSlots[i];
  slotEl.classList.toggle('empty', !slot);
  if (!slot) {
    stopNativeHls(mvPlayerKey(i));
    setStage(slotEl, emptyPanel(i));
    return;
  }
  updateHeader(slotEl, slot);

  const url = !slot.loading && !slot.playbackError && slot.stream?.embedUrl ? sanitizeUrl(slot.stream.embedUrl) : '';
  const video = slotEl.querySelector<HTMLVideoElement>('.mv-video');
  // A video whose stream has not changed is left alone: moving it would restart it.
  if (url && video?.dataset.embedUrl === url && hasNativeHls(mvPlayerKey(i))) return;

  stopNativeHls(mvPlayerKey(i));
  if (slot.playbackError) {
    const panel = errorPanel(slot);
    if (!slotEl.querySelector('.mv-message')?.isEqualNode(panel)) setStage(slotEl, panel);
  } else if (url) {
    startVideo(slotEl, i, slot, url);
  } else {
    setStage(slotEl, loadingPanel());
  }
}

/** Redraw one screen. Loading a stream must not touch the others. */
export function renderMultiviewSlot(i: number): void {
  if (currentView() !== 'multiview') return;
  const slotEl = el('multiview-grid-container')?.children[i] as HTMLElement | undefined;
  // Absent when the layout has fewer screens; its match is kept for later.
  if (slotEl) {
    updateSlotElement(slotEl, i);
    const error = state.multiviewSlots[i]?.playbackError;
    // A screen that keeps trying by itself reports the same thing once.
    if (error && slotEl.dataset.said !== error) announce(`Screen ${i + 1}: ${error}`);
    if (error) slotEl.dataset.said = error;
  }
  syncTarget();
}

/** Match the number of screens to the layout, reusing them so running streams carry on. */
function renderMultiviewGrid(): void {
  const container = el('multiview-grid-container');
  if (!container) return;
  const { multiviewLayout: layout } = state;
  const count = getNumSlotsForLayout(layout);

  container.className = `mv-grid layout-${layout}`;
  document.querySelectorAll<HTMLElement>('.layout-btn').forEach(button => {
    const isActive = button.dataset.layout === layout;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  });

  while (container.children.length > count) {
    stopNativeHls(mvPlayerKey(container.children.length - 1));
    container.lastElementChild!.remove();
  }
  while (container.children.length < count) container.append(createSlotElement(container.children.length));
  for (let i = 0; i < count; i++) updateSlotElement(container.children[i] as HTMLElement, i);
  syncTarget();
}

export function changeMultiviewLayout(layout: MultiviewLayout): void {
  state.multiviewLayout = layout;
  renderMultiviewGrid();
  saveMultiviewState();
}

// ── View ──

/** Route handler for `/multi-view`; the view itself is already on screen. */
export async function openMultiview(navigation: Navigation): Promise<void> {
  restoreLayout();
  renderMultiviewGrid();
  renderMultiviewSidebar();
  if (isListStale()) {
    await refreshList();
    if (!navigation.isCurrent()) return;
  }
  refreshMultiview();
}

/** "Try again" in a match list that has nothing to show. */
export async function retryMatches(): Promise<void> {
  const button = document.activeElement?.closest<HTMLElement>('[data-action="retryMatches"]');
  const list = button?.closest<HTMLElement>('.mv-match-list, .picker-list');
  if (button) button.textContent = 'Trying…';
  if (!await refreshList()) announce('The matches didn’t load.');
  if (currentView() !== 'multiview') return;
  refreshMultiview();
  // The button is gone once there are matches; carry on from the first one.
  if (list && !list.contains(document.activeElement)) list.querySelector('button')?.focus();
}

/** Runs whenever the catalog may have changed, and every minute. */
export function refreshMultiview(): void {
  renderMultiviewSidebar();
  refreshMvModal();
  restoreSlots();
  openWaitingSlots();
}
