// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from './dom';
import { announce, showToast } from './toast';

let announcer: HTMLElement;

beforeEach(() => {
  announcer = h('p', { id: 'announcer', role: 'status' });
  document.body.replaceChildren(announcer);
});

describe('announce', () => {
  it('puts the latest message where screen readers listen', () => {
    announce('3 matches');
    announce('Playing');
    expect(announcer.textContent).toBe('Playing');
  });

  it('changes the text when the same message comes again, so it is read again', () => {
    const texts = ['No matches', 'No matches', 'No matches'].map(message => {
      announce(message);
      return announcer.textContent!;
    });
    expect(texts[1]).not.toBe(texts[0]);
    expect(texts[2]).not.toBe(texts[1]);
    // The difference must not be heard: trim() takes off any kind of space.
    expect(texts.map(text => text.trim())).toEqual(['No matches', 'No matches', 'No matches']);
  });
});

describe('showToast', () => {
  let toast: HTMLElement;
  let isOpen: boolean;
  let isHovered: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    isOpen = false;
    isHovered = false;
    toast = h('div', { id: 'toast', popover: 'manual' });
    document.body.append(toast);
    // happy-dom has no popovers and no pointer.
    Object.assign(toast, {
      showPopover: () => { isOpen = true; },
      hidePopover: () => { isOpen = false; },
      matches: (selector: string) => (selector === ':popover-open' ? isOpen : selector === ':hover' && isHovered),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows and announces a message, then puts it away', () => {
    showToast('All screens <cleared>');
    expect(isOpen).toBe(true);
    expect(toast.textContent).toBe('All screens <cleared>');
    expect(announcer.textContent).toBe('All screens <cleared>');
    vi.advanceTimersByTime(3_999);
    expect(isOpen).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isOpen).toBe(false);
  });

  it('gives each message its full time', () => {
    showToast('First');
    vi.advanceTimersByTime(3_000);
    showToast('Second');
    vi.advanceTimersByTime(3_000);
    expect(isOpen).toBe(true);
    expect(toast.textContent).toBe('Second');
    vi.advanceTimersByTime(1_000);
    expect(isOpen).toBe(false);
  });

  it('runs its action once and closes', () => {
    const undo = vi.fn();
    showToast('All screens cleared', { action: { label: 'Undo', onClick: undo } });
    const button = toast.querySelector('button')!;
    expect(button.textContent).toBe('Undo');
    button.click();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(isOpen).toBe(false);
  });

  it('keeps its button for longer, and for as long as the keyboard is on it', () => {
    showToast('All screens cleared', { action: { label: 'Undo', onClick: () => {} } });
    vi.advanceTimersByTime(7_000);
    expect(isOpen).toBe(true);
    toast.querySelector('button')!.focus();
    vi.advanceTimersByTime(60_000);
    expect(isOpen).toBe(true);
    toast.querySelector('button')!.blur();
    vi.advanceTimersByTime(2_000);
    expect(isOpen).toBe(false);
  });

  it('stays for as long as the pointer is on it', () => {
    showToast('All screens cleared');
    isHovered = true;
    vi.advanceTimersByTime(60_000);
    expect(isOpen).toBe(true);
    isHovered = false;
    vi.advanceTimersByTime(2_000);
    expect(isOpen).toBe(false);
  });

  it('makes its button the next Tab stop, and gives the keyboard back when it is pressed', () => {
    const clear = h('button', {}, 'Clear all');
    document.body.prepend(clear, h('button', {}, 'Match list'));
    showToast('All screens cleared', {
      action: { label: 'Undo', onClick: () => {} },
      spoken: 'All screens cleared. The next button is Undo.',
      opener: clear,
    });
    expect(toast.textContent).toBe('All screens clearedUndo');
    expect(announcer.textContent).toBe('All screens cleared. The next button is Undo.');
    expect(clear.nextElementSibling).toBe(toast);

    const undo = toast.querySelector('button')!;
    undo.focus();
    undo.click();
    expect(document.activeElement).toBe(clear);

    // The button it went with may be out of sight by the time of the next one.
    showToast('Arsenal is on screen 1');
    expect(document.body.lastElementChild).toBe(toast);
  });

  it('is shown for as long as it has something in it by a browser without popovers', () => {
    Object.assign(toast, {
      showPopover: undefined,
      matches: (selector: string) => {
        if (selector === ':popover-open') throw new SyntaxError('Unknown selector');
        return false;
      },
    });
    showToast('All screens cleared');
    expect(announcer.textContent).toBe('All screens cleared');
    expect(toast.textContent).toBe('All screens cleared');
    vi.advanceTimersByTime(4_000);
    expect(toast.childNodes).toHaveLength(0);
  });
});
