/** Small DOM helpers shared by every view. Text always goes in as text, never as HTML. */

type AttrValue = string | number | boolean | null | undefined;
type Child = Node | string | null | undefined | false;

/** Create an element. `null`, `undefined` and `false` attributes and children are skipped. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, AttrValue> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    node.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children) {
    if (child || child === '') node.append(child);
  }
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** An icon from the sprite in index.html (`icon('search')` → `#i-search`). */
export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

/**
 * Redraw a list without losing the keyboard's place in it. Focus follows its
 * link or button when `draw` puts a new one elsewhere, as for a match that has
 * kicked off, and else moves to the one that came after it.
 */
export function keepFocus(root: HTMLElement, selector: string, keyOf: (node: HTMLElement) => string | null, draw: () => void): void {
  const all = () => Array.from(root.querySelectorAll<HTMLElement>(selector));
  const before = all();
  const place = before.indexOf(document.activeElement as HTMLElement);
  draw();
  if (place === -1 || before[place].isConnected) return;
  const after = new Map(all().map(node => [keyOf(node), node]));
  for (const node of before.slice(place)) {
    const next = after.get(keyOf(node));
    next?.focus({ preventScroll: true });
    // A link that is hidden at this screen size does not take it.
    if (next && document.activeElement === next) return;
  }
}

const keys = new WeakMap<Element, string>();

/**
 * Bring `parent`'s children in line with `items`, reusing the elements already
 * on screen. A refresh therefore keeps keyboard focus, loaded artwork and
 * scroll position instead of rebuilding the list from scratch.
 */
export function reconcile<T>(
  parent: HTMLElement,
  items: readonly T[],
  keyOf: (item: T) => string,
  render: (item: T, existing: HTMLElement | undefined) => HTMLElement,
): void {
  const focused = document.activeElement;
  const hadFocus = focused instanceof HTMLElement && parent.contains(focused);

  const wanted = new Set(items.map(keyOf));
  const leftovers = new Map<string, HTMLElement>();
  for (const child of Array.from(parent.children) as HTMLElement[]) {
    const key = keys.get(child);
    // What is gone goes first. Moving the rest around it would lose the browser's
    // hold on the row someone is reading, and the page would jump.
    if (key === undefined || !wanted.has(key) || leftovers.has(key)) child.remove();
    else leftovers.set(key, child);
  }

  let cursor = parent.firstElementChild;
  const seen = new Set<string>();
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);

    const existing = leftovers.get(key);
    leftovers.delete(key);
    const node = render(item, existing);
    keys.set(node, key);
    if (existing && existing !== node) {
      if (cursor === existing) cursor = existing.nextElementSibling;
      existing.remove();
    }
    if (node === cursor) cursor = cursor.nextElementSibling;
    else parent.insertBefore(node, cursor);
  }
  // Moving an element drops its focus even though it is still on the page.
  if (hadFocus && document.activeElement !== focused && focused.isConnected) {
    focused.focus({ preventScroll: true });
  }
}
