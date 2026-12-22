// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, icon } from './dom';
import { listRoute, parseRoute, routeHref, watchHref, type Navigation, type Route } from './router';

const watch = (matchId: string): Route => ({ view: 'watch', matchId });

describe('addresses', () => {
  /** What the app opens at an address, after the browser has parsed it. */
  const open = (address: string) => parseRoute(new URL(address, 'https://stream.test'));

  it.each<[string, Route]>([
    ['/', listRoute('live')],
    ['/all', listRoute('all')],
    ['/today', listRoute('today')],
    ['/popular', listRoute('popular')],
    ['/?sport=football', listRoute('live', { sport: 'football' })],
    ['/all?sport=24-7', listRoute('all', { sport: '24-7' })],
    ['/today?q=Man+City', listRoute('today', { query: 'Man City' })],
    ['/popular?sport=fight&q=ufc', listRoute('popular', { sport: 'fight', query: 'ufc' })],
    ['/watch/ppv:32685', watch('ppv:32685')],
    ['/watch/arsenal-vs-chelsea', watch('arsenal-vs-chelsea')],
    ['/multi-view', { view: 'multiview' }],
  ])('%s opens one view, which links back to the same address', (address, route) => {
    expect(open(address)).toEqual(route);
    expect(routeHref(route)).toBe(address);
  });

  it.each([
    'ppv:32685', 'racing/f1/2026', 'ends-in-a-slash/', '50%', '100% live', '%3A', '%2F',
    'deportivo alavés vs barça', 'bodø-glimt', 'who?q=1&x#y', '川崎',
  ])('a link to match "%s" opens that match', id => {
    expect(open(watchHref(id))).toEqual(watch(id));
  });

  it('looks up an id with a stray percent sign as it was typed', () => {
    expect(open('/watch/100%')).toEqual(watch('100%'));
    expect(open('/watch/50%-off%20x')).toEqual(watch('50%-off%20x'));
  });

  it('keeps any search text intact', () => {
    for (const query of ['a&b=c', '#1 + 2', '50% off?', 'Atlético', "St John's"]) {
      expect(open(routeHref(listRoute('all', { query })))).toEqual(listRoute('all', { query }));
    }
  });

  it('ignores trailing slashes', () => {
    expect(open('/all/')).toEqual(listRoute('all'));
    expect(open('/today//?q=x')).toEqual(listRoute('today', { query: 'x' }));
    expect(open('/multi-view/')).toEqual({ view: 'multiview' });
    expect(open('/watch/ppv:1/')).toEqual(watch('ppv:1'));
  });

  it.each(['/nope', '/all/more', '/multi-view/2', '/watch', '/watch/', '/watching'])(
    'shows live matches at %s, which is not a page',
    address => {
      expect(open(address)).toEqual(listRoute('live'));
    },
  );

  it('tidies up a sport and search typed by hand', () => {
    expect(open('/all?sport=%20Football&q=%20%20Man%20City%20')).toEqual(listRoute('all', { sport: 'football', query: 'Man City' }));
    expect(open('/all?sport=&q=%20')).toEqual(listRoute('all'));
    expect(open('/all?sport=ALL&page=2')).toEqual(listRoute('all'));
  });
});

// ── In a page ──

let router: typeof import('./router');
/** Everything the app was told to show, newest last. */
let visits: { route: Route; navigation: Navigation }[] = [];
let closePage = () => {};

const lastVisit = () => visits[visits.length - 1];
const address = () => location.pathname + location.search;

/** Undo every listener `run` adds, which a real page takes with it when it closes. */
function collectListeners(targets: EventTarget[], run: () => void): () => void {
  const undo: (() => void)[] = [];
  const spies = targets.map(target => {
    const add = target.addEventListener.bind(target);
    return vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
      add(type, listener, options);
      undo.push(() => target.removeEventListener(type, listener, options));
    });
  });
  run();
  spies.forEach(spy => spy.mockRestore());
  return () => undo.forEach(remove => remove());
}

/** Start the app in a new page, at the address the browser is on. */
async function startApp(): Promise<void> {
  closePage();
  vi.resetModules();
  router = await import('./router');
  closePage = collectListeners([document, window], () => {
    router.startRouter((route, navigation) => visits.push({ route, navigation }));
  });
}

/** Open the app at an address, as if coming from another site. */
function openApp(at: string): Promise<void> {
  history.pushState(null, '', at);
  return startApp();
}

function reload(): Promise<void> {
  window.dispatchEvent(new Event('pagehide'));
  return startApp();
}

/** Press Back or Forward. Browsers tell the page about it a moment later. */
async function press(button: 'back' | 'forward'): Promise<void> {
  const count = visits.length;
  history[button]();
  await vi.waitFor(() => expect(visits.length).toBe(count + 1));
}

/** happy-dom moves the page without sending the event. */
function scrollPage(y: number): void {
  window.scrollTo(0, y);
  window.dispatchEvent(new Event('scroll'));
}

beforeEach(() => {
  visits = [];
  sessionStorage.clear();
  document.body.replaceChildren();
  window.scrollTo(0, 0);
});

afterEach(() => {
  closePage();
  closePage = () => {};
  vi.restoreAllMocks();
});

describe('history', () => {
  it('starts with the page the app was opened at', async () => {
    await openApp('/watch/ppv:1');
    expect(visits).toHaveLength(1);
    expect(lastVisit()).toMatchObject({ route: watch('ppv:1'), navigation: { type: 'load', from: null, scrollY: 0 } });
  });

  it('adds a page for a new address and says where the viewer came from', async () => {
    await openApp('/?sport=tennis');
    const pages = history.length;
    router.navigate(listRoute('today'));
    expect(address()).toBe('/today');
    expect(history.length).toBe(pages + 1);
    expect(lastVisit()).toMatchObject({ route: listRoute('today'), navigation: { type: 'push', from: '/?sport=tennis', scrollY: 0 } });
  });

  it('shows the same address again without adding a page', async () => {
    await openApp('/today');
    const pages = history.length;
    router.navigate(listRoute('today'));
    expect(history.length).toBe(pages);
    expect(visits).toHaveLength(2);
    expect(lastVisit()).toMatchObject({ route: listRoute('today'), navigation: { type: 'replace', from: '/today' } });
  });

  it('puts one page in place of another when asked to', async () => {
    await openApp('/today');
    const pages = history.length;
    router.navigate(listRoute('all'), { replace: true });
    expect(address()).toBe('/all');
    expect(history.length).toBe(pages);
    expect(lastVisit()).toMatchObject({ route: listRoute('all'), navigation: { type: 'replace', from: '/today' } });
  });

  it('gives each page back the place it was scrolled to', async () => {
    await openApp('/all');
    scrollPage(480);
    router.navigate(watch('ppv:1'));
    scrollPage(120);

    await press('back');
    expect(address()).toBe('/all');
    expect(lastVisit()).toMatchObject({ route: listRoute('all'), navigation: { type: 'pop', from: '/watch/ppv:1', scrollY: 480 } });

    await press('forward');
    expect(lastVisit()).toMatchObject({ route: watch('ppv:1'), navigation: { type: 'pop', from: '/all', scrollY: 120 } });
  });

  it('remembers the place when a click comes before the browser reports the scroll', async () => {
    await openApp('/all');
    window.scrollTo(0, 480);
    router.navigate(watch('ppv:1'));
    await press('back');
    expect(lastVisit().navigation.scrollY).toBe(480);
  });

  it('starts a page at the top even when the same address was scrolled before', async () => {
    await openApp('/all');
    scrollPage(480);
    router.navigate(watch('ppv:1'));
    router.navigate(listRoute('all'));
    expect(lastVisit()).toMatchObject({ route: listRoute('all'), navigation: { type: 'push', scrollY: 0 } });
  });

  it('keeps the browser from scrolling on its own', async () => {
    await openApp('/');
    expect(history.scrollRestoration).toBe('manual');
  });

  it('tells a page that is still loading when the viewer has moved on', async () => {
    await openApp('/');
    const first = lastVisit().navigation;
    expect(first.isCurrent()).toBe(true);

    router.navigate(watch('ppv:1'));
    const second = lastVisit().navigation;
    expect([first.isCurrent(), second.isCurrent()]).toEqual([false, true]);

    // Opening the same match again starts it afresh.
    router.navigate(watch('ppv:1'));
    const third = lastVisit().navigation;
    expect([second.isCurrent(), third.isCurrent()]).toEqual([false, true]);

    await press('back');
    expect([first.isCurrent(), third.isCurrent(), lastVisit().navigation.isCurrent()]).toEqual([false, false, true]);
  });
});

describe('replaceAddress', () => {
  it('changes only the address, for a search the page already shows', async () => {
    await openApp('/all');
    const pages = history.length;
    router.replaceAddress(listRoute('all', { query: 'ars' }));
    expect(address()).toBe('/all?q=ars');
    expect(history.length).toBe(pages);
    expect(visits).toHaveLength(1);
    expect(lastVisit().navigation.isCurrent()).toBe(true);
  });

  it('is where the next page came from, and where Back returns to', async () => {
    await openApp('/all');
    const results = listRoute('all', { query: 'ars' });
    router.replaceAddress(results);
    scrollPage(480);
    router.navigate(watch('ppv:1'));
    expect(lastVisit().navigation.from).toBe('/all?q=ars');
    await press('back');
    expect(lastVisit()).toMatchObject({ route: results, navigation: { type: 'pop', scrollY: 480 } });
  });
});

describe('backTo', () => {
  const list = listRoute('live', { sport: 'football' });

  it('goes back when the target is the page before, so its place returns', async () => {
    await openApp('/?sport=football');
    scrollPage(480);
    router.navigate(watch('ppv:1'));
    const pages = history.length;
    router.backTo(list);
    await vi.waitFor(() => expect(visits).toHaveLength(3));
    expect(address()).toBe('/?sport=football');
    expect(history.length).toBe(pages);
    expect(lastVisit()).toMatchObject({ route: list, navigation: { type: 'pop', scrollY: 480 } });
  });

  it.each(['/?fbclid=abc&sport=football', '/?sport=Football'])('goes back to %s, which is the same page', async at => {
    await openApp(at);
    router.navigate(watch('ppv:1'));
    router.backTo(list);
    await vi.waitFor(() => expect(visits).toHaveLength(3));
    expect(address()).toBe(at);
    expect(lastVisit()).toMatchObject({ route: list, navigation: { type: 'pop' } });
  });

  it('never leaves the site for a match opened directly', async () => {
    await openApp('/watch/ppv:1');
    router.backTo(listRoute('live'));
    expect(address()).toBe('/');
    expect(lastVisit()).toMatchObject({ route: listRoute('live'), navigation: { type: 'push' } });
  });

  it('finds the page before after its search has changed', async () => {
    await openApp('/');
    const results = listRoute('live', { query: 'ars' });
    router.replaceAddress(results);
    router.navigate(watch('ppv:1'));
    router.backTo(results);
    await vi.waitFor(() => expect(visits).toHaveLength(3));
    expect(lastVisit()).toMatchObject({ route: results, navigation: { type: 'pop' } });
  });

  it('still goes back after the match was opened again and the page reloaded', async () => {
    await openApp('/?sport=football');
    router.navigate(watch('ppv:1'));
    router.navigate(watch('ppv:1'));
    await reload();
    router.backTo(list);
    await vi.waitFor(() => expect(address()).toBe('/?sport=football'));
    expect(lastVisit()).toMatchObject({ route: list, navigation: { type: 'pop' } });
  });

  it('opens the target when another page came in between', async () => {
    await openApp('/?sport=football');
    router.navigate(watch('ppv:1'));
    router.navigate(watch('ppv:2'));
    router.backTo(list);
    expect(lastVisit()).toMatchObject({ route: list, navigation: { type: 'push', from: '/watch/ppv:2' } });
  });

  it('opens the target when the page before was another list', async () => {
    await openApp('/');
    router.navigate(watch('ppv:1'));
    router.backTo(list);
    expect(address()).toBe('/?sport=football');
    expect(lastVisit()).toMatchObject({ route: list, navigation: { type: 'push' } });
  });

  it('opens the target when the match was opened from another site', async () => {
    await openApp('/watch/ppv:1');
    router.backTo(list);
    expect(address()).toBe('/?sport=football');
    expect(lastVisit()).toMatchObject({ route: list, navigation: { type: 'push', from: '/watch/ppv:1' } });
  });
});

describe('after a reload', () => {
  it('puts the page back where it was', async () => {
    await openApp('/all');
    scrollPage(480);
    await reload();
    expect(lastVisit()).toMatchObject({ route: listRoute('all'), navigation: { type: 'load', from: null, scrollY: 480 } });
  });

  it('still knows how much of each list was open', async () => {
    await openApp('/all');
    expect(lastVisit().navigation.limit).toBeUndefined();
    router.rememberPlace({ limit: 120 });
    scrollPage(480);
    router.navigate(listRoute('today'));
    expect(lastVisit().navigation.limit).toBeUndefined();
    await press('back');
    expect(lastVisit().navigation).toMatchObject({ type: 'pop', limit: 120, scrollY: 480 });
    await reload();
    expect(lastVisit().navigation).toMatchObject({ type: 'load', limit: 120, scrollY: 480 });
  });

  it('starts from the top when the browser blocks storage', async () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('blocked'); });
    await openApp('/all');
    scrollPage(480);
    await reload();
    expect(lastVisit()).toMatchObject({ route: listRoute('all'), navigation: { type: 'load', scrollY: 0 } });
  });
});

describe('link clicks', () => {
  beforeEach(() => openApp('/today'));

  function addLink(attributes: Record<string, string>, ...content: (Node | string)[]): HTMLAnchorElement {
    const link = h('a', attributes, ...content);
    document.body.append(link);
    return link;
  }

  /** True when the app took the click, false when it was left to the browser. */
  function click(target: Element, init: MouseEventInit = {}): boolean {
    let taken = false;
    window.addEventListener('click', event => {
      taken = event.defaultPrevented;
      event.preventDefault(); // Otherwise happy-dom would leave the page.
    }, { once: true });
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
    return taken;
  }

  it('opens a link to this site inside the app', () => {
    expect(click(addLink({ href: '/watch/ppv:1' }, 'Arsenal vs Chelsea'))).toBe(true);
    expect(address()).toBe('/watch/ppv:1');
    expect(lastVisit()).toMatchObject({ route: watch('ppv:1'), navigation: { type: 'push', from: '/today' } });
  });

  it('keeps the sport and search of the link', () => {
    click(addLink({ href: '/all?sport=tennis&q=x' }, 'See every result'));
    expect(lastVisit().route).toEqual(listRoute('all', { sport: 'tennis', query: 'x' }));
  });

  it('counts a click on anything inside the link', () => {
    const picture = icon('grid');
    addLink({ href: '/multi-view' }, picture, 'Multi View');
    expect(click(picture)).toBe(true);
    expect(lastVisit().route).toEqual({ view: 'multiview' });
  });

  it.each<[string, MouseEventInit]>([
    ['Ctrl', { ctrlKey: true }],
    ['Cmd', { metaKey: true }],
    ['Shift', { shiftKey: true }],
    ['Alt', { altKey: true }],
    ['the middle button', { button: 1 }],
  ])('leaves a click with %s to the browser', (_name, init) => {
    expect(click(addLink({ href: '/all' }), init)).toBe(false);
    expect(visits).toHaveLength(1);
    expect(address()).toBe('/today');
  });

  it.each<[string, Record<string, string>]>([
    ['a new tab', { href: '/all', target: '_blank' }],
    ['a download', { href: '/all', download: '' }],
    ['another site', { href: 'https://example.org/all' }],
    ['a place on this page', { href: '#main-content' }],
    ['a place on another page', { href: '/all#later' }],
  ])('leaves a link to %s to the browser', (_name, attributes) => {
    expect(click(addLink(attributes))).toBe(false);
    expect(visits).toHaveLength(1);
    expect(address()).toBe('/today');
  });

  it('leaves a click that something else has already dealt with', () => {
    const link = addLink({ href: '/all' });
    link.addEventListener('click', event => event.preventDefault());
    click(link);
    expect(visits).toHaveLength(1);
    expect(address()).toBe('/today');
  });

  it('leaves clicks beside links alone', () => {
    addLink({ href: '/all' });
    expect(click(document.body)).toBe(false);
    expect(visits).toHaveLength(1);
  });

  it('goes back on a back link when it can, and opens its address when it cannot', async () => {
    const back = addLink({ href: '/today', 'data-back': '' }, 'Today’s matches');
    router.navigate(watch('ppv:1'));
    expect(click(back)).toBe(true);
    await vi.waitFor(() => expect(address()).toBe('/today'));
    expect(lastVisit().navigation.type).toBe('pop');

    router.navigate(watch('ppv:1'));
    router.navigate(watch('ppv:2'));
    expect(click(back)).toBe(true);
    expect(address()).toBe('/today');
    expect(lastVisit().navigation.type).toBe('push');
  });
});
