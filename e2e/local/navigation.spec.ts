import { test, expect, MINUTE, strmfreeMatch, type Page } from './mocks';

test.describe.configure({ mode: 'parallel' });

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const matchLink = (page: Page, name: string) => page.getByRole('link', { name });
const tabs = (page: Page) => page.getByRole('navigation', { name: 'Matches' });
const sport = (page: Page, name: string) => page.getByRole('group', { name: 'Filter by sport' }).getByRole('button', { name, exact: true });
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search matches', exact: true });
const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

test('a match has its own address and title; Back returns to its card, Forward to the match', async ({ page }) => {
  const name = 'Brisbane Lions vs Carlton Blues';
  await page.goto('/all');
  await matchLink(page, name).scrollIntoViewIfNeeded();
  const listPosition = await scrollY(page);
  expect(listPosition).toBeGreaterThan(0);

  await matchLink(page, name).click();
  await expect(page).toHaveURL('/watch/brisbane-lions-vs-carlton-blues');
  await expect(page).toHaveTitle(/^Brisbane Lions vs Carlton Blues/);
  await expect(heading(page, name)).toBeFocused();
  expect(await scrollY(page)).toBe(0);

  await page.goBack();
  await expect(page).toHaveURL('/all');
  await expect(matchLink(page, name)).toBeFocused();
  expect(await scrollY(page)).toBe(listPosition);

  await page.goForward();
  await expect(page).toHaveURL('/watch/brisbane-lions-vs-carlton-blues');
  await expect(heading(page, name)).toBeVisible();
});

test('the whole card opens the match, the badge on its picture included', async ({ page }) => {
  await page.goto('/');
  const card = page.getByRole('article').filter({ hasText: 'Arsenal' });
  // Forced, because it is the link lying over the badge that has to take the click.
  await card.getByText('Live', { exact: true }).click({ force: true });
  await expect(page).toHaveURL('/watch/arsenal-vs-chelsea');
});

test('a match survives a reload, and its address works in a fresh page', async ({ page, context }) => {
  const name = 'Atlético Madrid vs Alavés';
  await page.goto('/all');
  await matchLink(page, name).click();
  await expect(heading(page, name)).toBeVisible();
  await page.reload();
  await expect(heading(page, name)).toBeVisible();

  const fresh = await context.newPage();
  await fresh.goto(page.url());
  await expect(heading(fresh, name)).toBeVisible();
  // Both providers carry this one; a link made from the PPV listing still finds it.
  await fresh.goto('/watch/ppv:34001');
  await expect(heading(fresh, 'Arsenal vs Chelsea')).toBeVisible();
});

test('a match that is no longer listed says so and offers a way on', async ({ page }) => {
  await page.goto('/watch/finished-long-ago');
  await expect(heading(page, 'This match isn’t listed any more')).toBeVisible();
  await expect(page.getByRole('link', { name: 'All matches' })).toHaveAttribute('href', '/all');

  await page.getByRole('link', { name: 'See what’s on now' }).click();
  await expect(page).toHaveURL('/');
  await expect(heading(page, 'Live matches')).toBeVisible();
  await expect(matchLink(page, 'Arsenal vs Chelsea')).toBeVisible();
});

test('tabs are links, and only the open one is marked as current', async ({ page }) => {
  const current = tabs(page).locator('[aria-current="page"]');
  await page.goto('/');
  for (const [name, path] of [['All', '/all'], ['Today', '/today'], ['Popular', '/popular'], ['Live', '/']]) {
    const tab = tabs(page).getByRole('link', { name });
    await expect(tab).toHaveAttribute('href', path);
    await tab.click();
    await expect(page).toHaveURL(path);
    await expect(current).toHaveText([name]);
  }

  await matchLink(page, 'Arsenal vs Chelsea').click();
  await expect(heading(page, 'Arsenal vs Chelsea')).toBeVisible();
  await expect(current).toHaveCount(0);
  // Opened directly, the page starts out as the Live tab until the script runs.
  await page.reload();
  await expect(heading(page, 'Arsenal vs Chelsea')).toBeVisible();
  await expect(current).toHaveCount(0);

  await page.goto('/multi-view');
  await expect(page.getByRole('link', { name: 'Multi View' })).toHaveAttribute('aria-current', 'page');
  await expect(current).toHaveCount(0);
});

test('Ctrl-click on a match is left to the browser, which opens a new tab', async ({ page }) => {
  await page.goto('/');
  // Notes whether the app took the click, then stops the tab: on a busy computer it would load before the mocks reach it.
  const taken = page.evaluate(() => new Promise(resolve => {
    window.addEventListener('click', event => {
      resolve(event.defaultPrevented);
      event.preventDefault();
    }, { once: true });
  }));
  await matchLink(page, 'Boston Celtics vs Miami Heat').click({ modifiers: ['ControlOrMeta'] });
  expect(await taken).toBe(false);

  await expect(page).toHaveURL('/');
  await expect(heading(page, 'Live matches')).toBeVisible();
});

test('filter and search are in the address: a reload keeps them, Back undoes them', async ({ page }) => {
  const madrid = ['Real Madrid vs Barcelona', 'Atlético Madrid vs Alavés'];
  const names = page.getByRole('article').getByRole('heading');
  await page.goto('/all');
  await expect(names).toHaveCount(13);

  await sport(page, 'Football').click();
  await expect(page).toHaveURL('/all?sport=football');
  await expect(heading(page, 'All matches: Football')).toBeVisible();
  await search(page).fill('madrid');
  await expect(page).toHaveURL('/all?sport=football&q=madrid');
  await expect(names).toHaveText(madrid);

  await page.reload();
  await expect(names).toHaveText(madrid);
  await expect(search(page)).toHaveValue('madrid');
  await expect(sport(page, 'Football')).toHaveAttribute('aria-pressed', 'true');

  await page.goBack();
  await expect(page).toHaveURL('/all');
  await expect(names).toHaveCount(13);
  await expect(search(page)).toHaveValue('');
  await expect(sport(page, 'All Sports')).toHaveAttribute('aria-pressed', 'true');
});

test('what is typed before the site has loaded is searched for once it has', async ({ page }) => {
  let start = () => {};
  const started = new Promise<void>(resolve => { start = resolve; });
  await page.route('**/assets/index-*.js', async route => {
    await started;
    await route.continue();
  });
  await page.goto('/', { waitUntil: 'commit' });
  await search(page).pressSequentially('celtics');
  start();
  await expect(page).toHaveURL('/?q=celtics');
  await expect(search(page)).toHaveValue('celtics');
  await expect(page.getByRole('article').getByRole('heading')).toHaveText(['Boston Celtics vs Miami Heat']);
});

test('a long list is as long as it was after Back and after a reload', async ({ page, api }) => {
  api.ppv = [];
  api.strmfree = Array.from({ length: 150 }, (_, i) =>
    strmfreeMatch(`Home ${i + 1}`, `Away ${i + 1}`, 'football', (i + 1) * 30 * MINUTE));
  const cards = page.getByRole('article');
  const late = matchLink(page, 'Home 110 vs Away 110');
  await page.goto('/all');
  await page.getByRole('button', { name: 'Show 60 more' }).click();
  await late.scrollIntoViewIfNeeded();
  const position = await scrollY(page);

  await late.click();
  await expect(heading(page, 'Home 110 vs Away 110')).toBeVisible();
  await page.goBack();
  await expect(cards).toHaveCount(120);
  await expect(late).toBeFocused();
  expect(await scrollY(page)).toBe(position);

  await page.reload();
  await expect(cards).toHaveCount(120);
  await expect.poll(() => scrollY(page)).toBe(position);
});

test('typing a search does not fill up Back with half-typed words', async ({ page }) => {
  await page.goto('/');
  await tabs(page).getByRole('link', { name: 'All' }).click();
  const entries = await page.evaluate(() => history.length);
  for (const typed of ['c', 'ce', 'cel']) {
    await search(page).press(typed.slice(-1));
    // Wait for each letter to count, as it does for someone typing slowly.
    await expect(page).toHaveURL(`/all?q=${typed}`);
  }
  expect(await page.evaluate(() => history.length)).toBe(entries);

  await page.goBack();
  await expect(page).toHaveURL('/');
});

test('the link back from a match returns to the list it came from, filter included', async ({ page }) => {
  await page.goto('/all');
  await sport(page, 'Football').click();
  await matchLink(page, 'Real Madrid vs Barcelona').click();
  await page.getByRole('link', { name: 'All matches' }).click();
  await expect(page).toHaveURL('/all?sport=football');
  await expect(heading(page, 'All matches: Football')).toBeVisible();
  await expect(matchLink(page, 'Real Madrid vs Barcelona')).toBeFocused();

  // It still does after moving on to another match from there.
  await matchLink(page, 'Real Madrid vs Barcelona').click();
  await matchLink(page, 'Arsenal vs Chelsea').click();
  await expect(heading(page, 'Arsenal vs Chelsea')).toBeVisible();
  await page.getByRole('link', { name: 'All matches' }).click();
  await expect(page).toHaveURL('/all?sport=football');
  await expect(page.getByRole('article')).toHaveCount(4);
});
