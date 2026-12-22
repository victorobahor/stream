// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { h, icon, keepFocus, reconcile } from './dom';

describe('h', () => {
  it('builds an element with its attributes and content in order', () => {
    const link = h('a', { class: 'btn', href: '/all', tabindex: 0 }, 'See ', h('strong', {}, 'all'), ' matches');
    expect(link.outerHTML).toBe('<a class="btn" href="/all" tabindex="0">See <strong>all</strong> matches</a>');
  });

  it('skips null, undefined and false, and writes true as a bare attribute', () => {
    const button = h('button', { disabled: false, title: null, 'aria-label': undefined, hidden: true }, null, 'Go', undefined, false);
    expect(button.outerHTML).toBe('<button hidden="">Go</button>');
  });

  it('never reads text as HTML', () => {
    const title = '<img src=x onerror="alert(1)">';
    const node = h('p', { title }, title);
    expect(node.children).toHaveLength(0);
    expect(node.textContent).toBe(title);
    expect(node.getAttribute('title')).toBe(title);
  });
});

describe('icon', () => {
  it('points at the sprite and stays silent for screen readers', () => {
    const svg = icon('search');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.querySelector('use')?.getAttribute('href')).toBe('#i-search');
  });
});

describe('keepFocus', () => {
  const draw = (...names: string[]) => document.body.replaceChildren(...names.map(name => h('a', { href: `/${name}` }, name)));
  const redraw = (...names: string[]) => keepFocus(document.body, 'a', link => link.getAttribute('href'), () => draw(...names));
  const focused = () => document.activeElement?.getAttribute('href');

  it.each([
    ['follows its link to a new spot', ['a', 'c', 'd', 'b'], '/b'],
    ['moves on to the next link when its own is gone', ['a', 'c', 'd'], '/c'],
    ['passes over others that went with it', ['a', 'd'], '/d'],
    ['goes nowhere when nothing came after it', ['a'], undefined],
  ])('%s', (_name, after, expected) => {
    draw('a', 'b', 'c', 'd');
    document.querySelector<HTMLElement>('[href="/b"]')!.focus();
    redraw(...after);
    expect(focused() ?? undefined).toBe(expected);
  });

  it('does not take the keyboard when it was not in the list', () => {
    draw('a', 'b');
    redraw('b', 'a');
    expect(document.activeElement).toBe(document.body);
  });
});

describe('reconcile', () => {
  let list: HTMLUListElement;

  beforeEach(() => {
    list = h('ul');
    document.body.replaceChildren(list);
  });

  /** A row with a button in it, made only when the list has none for this name yet. */
  const makeRow = (name: string, existing?: HTMLElement) =>
    existing ?? h('li', {}, h('button', { type: 'button' }, name));
  const draw = (...names: string[]) => reconcile(list, names, name => name, makeRow);

  const shown = () => Array.from(list.children, row => row.textContent);
  const rowFor = (name: string) => Array.from(list.children).find(row => row.textContent === name);

  it('keeps the same elements for the same keys, whatever moves, joins or leaves', () => {
    draw('a', 'b', 'c', 'd');
    for (const names of ['abcd', 'dcba', 'bxd', 'dyxb', 'b', 'abcdxy', 'yaxbdc']) {
      const before = new Map([...names].map(name => [name, rowFor(name)]));
      draw(...names);
      expect(shown()).toEqual([...names]);
      for (const [name, row] of before) if (row) expect(rowFor(name)).toBe(row);
    }
  });

  it('leaves the rows around one that goes where they are, so the page holds still', () => {
    draw('a', 'b', 'c', 'd');
    const move = vi.spyOn(list, 'insertBefore');
    draw('a', 'c', 'd');
    expect(shown()).toEqual(['a', 'c', 'd']);
    draw('d');
    expect(shown()).toEqual(['d']);
    expect(move).not.toHaveBeenCalled();
  });

  it('empties the list when nothing is left', () => {
    draw('a', 'b');
    draw();
    expect(list.childNodes).toHaveLength(0);
  });

  it('gives render the element on screen, so it can be updated in place', () => {
    const drawScore = (score: string) => reconcile(list, [{ id: 'final', score }], match => match.id, (match, existing) => {
      const row = existing ?? h('li');
      row.textContent = match.score;
      return row;
    });
    drawScore('0-0');
    const row = list.firstElementChild;
    drawScore('1-0');
    expect(shown()).toEqual(['1-0']);
    expect(list.firstElementChild).toBe(row);
  });

  it('swaps an element for the new one when render makes one', () => {
    draw('a', 'b', 'c');
    const [a, , c] = list.children;
    for (const names of ['abc', 'cba', 'bac']) {
      const old = rowFor('b');
      reconcile(list, [...names], name => name, (name, existing) => makeRow(name, name === 'b' ? undefined : existing));
      expect(shown()).toEqual([...names]);
      expect(rowFor('b')).not.toBe(old);
      expect(rowFor('a')).toBe(a);
      expect(rowFor('c')).toBe(c);
    }
  });

  it('draws a repeated key once', () => {
    draw('a', 'b', 'a');
    expect(shown()).toEqual(['a', 'b']);
    draw('b', 'a', 'b', 'a');
    expect(shown()).toEqual(['b', 'a']);
  });

  it('clears out a placeholder it did not draw', () => {
    list.append(h('li', {}, 'Loading…'));
    draw('a');
    expect(shown()).toEqual(['a']);
  });

  it('keeps the keyboard on the same control wherever its row moves', () => {
    for (const name of ['a', 'b', 'c']) {
      for (const order of ['cab', 'cba', 'xbca', 'abc']) {
        draw('a', 'b', 'c');
        const button = rowFor(name)!.querySelector('button')!;
        button.focus();
        draw(...order);
        expect(document.activeElement, `${name} in ${order}`).toBe(button);
      }
    }
  });

  it('does not take the keyboard from elsewhere on the page', () => {
    const search = h('input', { type: 'search' });
    document.body.append(search);
    draw('a', 'b', 'c');
    search.focus();
    const onFocus = vi.fn();
    list.addEventListener('focusin', onFocus);
    draw('c', 'a');
    expect(document.activeElement).toBe(search);
    expect(onFocus).not.toHaveBeenCalled();
  });

  it('moves the keyboard to no other row when its own row goes', () => {
    draw('a', 'b', 'c');
    rowFor('b')!.querySelector('button')!.focus();
    draw('c', 'a');
    expect(list.contains(document.activeElement)).toBe(false);
  });
});
