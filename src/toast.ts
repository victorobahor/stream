import { h } from './dom';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

const SPOKEN_REPEAT = '\u00A0';

/** Say something to screen readers without moving focus. */
export function announce(message: string): void {
  // An open dialog silences the rest of the page, so it has a region of its own.
  const region = document.querySelector('dialog[open] [role="status"]') ?? document.getElementById('announcer');
  if (!region) return;
  // An identical message is ignored by some screen readers, so make it differ.
  region.textContent = region.textContent === message ? message + SPOKEN_REPEAT : message;
}

let hideTimer: ReturnType<typeof setTimeout> | null = null;

/** Safari before 17 has no popovers. There the styles show the toast for as long as it has something in it. */
function hasPopover(toast: HTMLElement): boolean {
  return typeof toast.showPopover === 'function';
}

function hideToast(): void {
  const toast = document.getElementById('toast');
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = null;
  if (!toast) return;
  if (!hasPopover(toast)) toast.replaceChildren();
  else if (toast.matches(':popover-open')) toast.hidePopover();
}

interface ToastOptions {
  action?: ToastAction;
  duration?: number;
  /** What a screen reader says, when the text alone would not mention the action. */
  spoken?: string;
  /** The button that caused this. The action becomes the next Tab stop after it. */
  opener?: HTMLElement | null;
}

/**
 * A short, non-essential message. Anything the viewer must act on belongs in
 * the page itself; a toast may offer a shortcut such as Undo.
 */
export function showToast(message: string, options: ToastOptions = {}): void {
  const { action, duration = action ? 8000 : 4000, spoken = message, opener } = options;
  announce(spoken);

  const toast = document.getElementById('toast');
  if (!toast) return;

  const button = action && h('button', { type: 'button' }, action.label);
  button?.addEventListener('click', () => {
    opener?.focus({ preventScroll: true });
    hideToast();
    action?.onClick();
  });
  toast.replaceChildren(h('span', {}, message), ...(button ? [button] : []));
  // It is drawn above the page wherever it stands in it.
  if (opener) opener.after(toast);
  else document.body.append(toast);

  if (hasPopover(toast) && !toast.matches(':popover-open')) toast.showPopover();
  if (hideTimer) clearTimeout(hideTimer);
  const expire = () => {
    // Never take a button away from someone who is on it.
    if (toast.matches(':hover') || toast.contains(document.activeElement)) hideTimer = setTimeout(expire, 1500);
    else hideToast();
  };
  hideTimer = setTimeout(expire, duration);
}
