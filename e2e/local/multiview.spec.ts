import { test, expect, listen, MINUTE, ppvMatch, type Page } from './mocks';

test.describe.configure({ mode: 'parallel' });

const loadStream = (page: Page, name: string) => page.getByRole('button', { name: `Load stream: ${name}` });
const screen = (page: Page, n: number) => page.getByRole('group', { name: `Screen ${n}` });
const onScreen = (page: Page) => page.getByRole('button', { name: /, change match$/ });
const matchList = (page: Page) => page.getByRole('complementary', { name: 'Match list' });
const status = (page: Page) => page.getByRole('status');

// ── Opening the page ──

test('a tab left open while the site was updated moves to the new version by itself', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Arsenal vs Chelsea' })).toBeVisible();

  // The update: the page names other files, and the ones this tab knows are gone.
  await page.route('/multi-view', route => route.fulfill({
    contentType: 'text/html', body: '<script type="module" src="/assets/index-new.js"></script>',
  }), { times: 1 });
  await page.route('**/assets/grid-*.js', route => route.fulfill({ status: 404 }), { times: 1 });
  await page.getByRole('link', { name: 'Multi View' }).click();

  await expect(screen(page, 1)).toBeVisible();
  await expect(page).toHaveURL('/multi-view');
});

test('when Multi View does not load it says so, and “Try again” brings it', async ({ page }) => {
  await page.route('**/assets/grid-*.js', route => route.abort());
  await page.goto('/multi-view');
  await expect(page.getByRole('alert')).toContainText('Multi View didn’t load');
  await expect(page.getByRole('button', { name: '4 screens' })).toBeHidden();

  await page.unroute('**/assets/grid-*.js');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(screen(page, 1)).toBeVisible();
  await expect(page.getByRole('alert')).toBeHidden();
});

test('matches that do not load can be tried again, from the list and from the dialog', async ({ page, api }) => {
  api.down = ['strmfree', 'ppv'];
  await page.goto('/multi-view');
  await expect(matchList(page)).toContainText('The matches didn’t load.');
  await matchList(page).getByRole('button', { name: 'Try again' }).press('Enter');
  await expect(matchList(page).getByRole('button', { name: 'Try again' })).toBeFocused();

  // The dialog has its own copy, and fills by itself as soon as there are matches.
  await screen(page, 1).getByRole('button', { name: 'Add stream' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Try again' })).toBeVisible();
  api.down = [];
  await page.clock.fastForward(MINUTE);
  await expect(dialog.getByRole('button', { name: /^Arsenal vs Chelsea/ })).toBeVisible();
  await expect(dialog.getByRole('group', { name: 'Filter by sport' }).getByRole('button', { name: 'Tennis' })).toBeAttached();
  await page.keyboard.press('Escape');
  await expect(loadStream(page, 'Arsenal vs Chelsea')).toBeVisible();
});

// ── Filling screens ──

test('screen readers hear where a match went, what a search finds, and each error once', async ({ page }) => {
  await page.goto('/multi-view');
  await expect(loadStream(page, 'Arsenal vs Chelsea')).toBeVisible();
  const said = await listen(page);
  await expect(matchList(page)).toContainText('The next match goes on screen 1');
  await loadStream(page, 'Arsenal vs Chelsea').press('Enter');
  await expect(matchList(page)).toContainText('The next match goes on screen 2');
  await expect(page.getByRole('button', { name: 'Retry stream' })).toBeVisible();
  // Drawing the screens again is not news.
  await page.getByRole('button', { name: '4 screens' }).click();
  await expect(screen(page, 4)).toBeVisible();
  await page.getByRole('button', { name: '2 screens' }).click();

  await matchList(page).getByRole('searchbox').fill('madrid');
  await expect(status(page)).toHaveText('2 matches');
  await matchList(page).getByRole('searchbox').fill('zzz');
  await expect(status(page)).toHaveText('No matches for “zzz”.');
  expect(await said()).toEqual([
    'Arsenal vs Chelsea is on screen 1',
    expect.stringMatching(/^Screen 1: The stream provider is temporarily unavailable/),
    '2 matches',
    'No matches for “zzz”.',
  ]);

  // The page behind an open dialog is silent, so the dialog speaks for itself.
  await screen(page, 2).getByRole('button', { name: 'Add stream' }).click();
  await page.getByRole('dialog').getByRole('searchbox').fill('madrid');
  await expect(page.getByRole('dialog').getByRole('status')).toHaveText('2 matches');
});

test('a match that kicks off moves up the list and keeps the keyboard', async ({ page, api }) => {
  await page.goto('/multi-view');
  const button = loadStream(page, 'Real Madrid vs Barcelona');
  const onAir = matchList(page).getByRole('list').first();
  await button.focus();
  await expect(onAir.getByText('Real Madrid vs Barcelona')).toBeHidden();

  api.strmfree.find(match => match.id === 'real-madrid-vs-barcelona')!.status = 'inprogress';
  await page.clock.fastForward(20 * MINUTE);
  await expect(onAir.getByText('Real Madrid vs Barcelona')).toBeVisible();
  await expect(button).toBeFocused();
});

test('a refresh while a match is being dragged does not get in the way', async ({ page, api }) => {
  await page.goto('/multi-view');
  const row = matchList(page).getByRole('listitem').filter({ hasText: 'Real Madrid vs Barcelona' });
  await row.hover();
  await page.mouse.down();
  await screen(page, 2).hover();
  // Its row in the list changes, and that is where the browser reports the end of the drag.
  api.strmfree.find(match => match.id === 'real-madrid-vs-barcelona')!.status = 'inprogress';
  await page.clock.fastForward(MINUTE);
  await page.waitForTimeout(500);
  await screen(page, 2).hover();
  await page.mouse.up();

  await expect(screen(page, 2).getByRole('button', { name: 'Real Madrid vs Barcelona, change match' })).toBeVisible();
  // While something is dragged, what is on the screens cannot be clicked. Now it can again.
  await screen(page, 1).getByRole('button', { name: 'Add stream' }).click();
  await expect(page.getByRole('dialog', { name: 'Choose a match for screen 1' })).toBeVisible();
});

test('pressing Multi View once more leaves the streams alone', async ({ page, api }) => {
  api.keepConnecting = true;
  await page.goto('/multi-view');
  await loadStream(page, 'Arsenal vs Chelsea').click();
  await expect.poll(() => api.opened).toHaveLength(1);
  await page.getByRole('link', { name: 'Multi View' }).click();
  // Had the first stream been opened again, it would have come before this one.
  await loadStream(page, 'Boston Celtics vs Miami Heat').click();
  await expect.poll(() => api.opened.at(-1)).toContain('boston-celtics');
  expect(api.opened).toHaveLength(2);
});

// ── A match that has not started ──

test('it waits on its screen, and opens there when it starts', async ({ page, api }) => {
  api.ppv.push(ppvMatch('34004', 'Real Madrid vs. Barcelona', 'football', 20 * MINUTE));
  await page.goto('/multi-view');
  await loadStream(page, 'Real Madrid vs Barcelona').click();
  await expect(screen(page, 1)).toContainText('It will open here by itself');
  await expect(screen(page, 1).getByLabel('Stream').getByRole('option')).toHaveText(['1080p', '720p']);

  // The other provider has no picture yet either.
  await screen(page, 1).getByLabel('Provider').selectOption('PPV');
  await expect(screen(page, 1).getByLabel('Stream').getByRole('option')).toHaveText(['Sky Sports Main Event HD', 'Stream 2']);
  await expect(screen(page, 1)).toContainText('It will open here by itself');
  expect(api.opened).toEqual([]);

  await page.clock.fastForward(20 * MINUTE);
  await expect.poll(() => api.opened.length).toBeGreaterThan(0);
});

test('while its stream is late it is tried every minute, for half an hour', async ({ page, api }) => {
  await page.goto('/multi-view');
  await loadStream(page, 'Real Madrid vs Barcelona').click();
  await expect(screen(page, 1)).toContainText('It will open here by itself');

  // From a quarter of an hour before the start. Both streams, once a minute.
  await page.clock.fastForward(6 * MINUTE);
  await expect.poll(() => api.opened).toHaveLength(2);
  await expect(screen(page, 1)).toContainText('Starts today at 13:20. It will open here by itself.');
  await page.clock.fastForward(MINUTE);
  await expect.poll(() => api.opened).toHaveLength(4);

  await page.clock.fastForward(15 * MINUTE);
  await expect.poll(() => api.opened).toHaveLength(6);
  await expect(screen(page, 1)).toContainText('The stream isn’t open yet. Trying again every minute.');
  await expect(screen(page, 1).getByRole('button', { name: 'Try now' })).toBeVisible();

  await page.clock.fastForward(30 * MINUTE);
  await expect(screen(page, 1).getByRole('button', { name: 'Retry stream' })).toBeVisible();
  const { length } = api.opened;
  await page.clock.fastForward(MINUTE);
  await screen(page, 1).getByRole('button', { name: 'Retry stream' }).click();
  await expect.poll(() => api.opened).toHaveLength(length + 2);
});

// ── Keeping what was chosen ──

test('cleared screens come back with Undo, and a reload keeps what was on them', async ({ page }) => {
  const chosen = ['Arsenal vs Chelsea', 'Boston Celtics vs Miami Heat'];
  await page.goto('/multi-view');
  for (const name of chosen) await loadStream(page, name).click();
  await expect(onScreen(page)).toHaveText(chosen);

  const clear = page.getByRole('button', { name: 'Clear all' });
  await clear.press('Enter');
  await expect(page.getByRole('button', { name: 'Add stream' })).toHaveCount(2);
  await expect(onScreen(page)).toHaveCount(0);

  // One Tab away, wherever else the message is drawn.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Undo' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(onScreen(page)).toHaveText(chosen);
  await expect(clear).toBeFocused();
  // Every stream has been tried by now, so nothing about the screens is still changing.
  await expect(page.getByRole('button', { name: 'Retry stream' })).toHaveCount(2);

  await page.reload();
  await expect(onScreen(page)).toHaveText(chosen);
});

test('a reload brings back the stream that was still connecting', async ({ page, api }) => {
  api.keepConnecting = true;
  await page.goto('/multi-view');
  await loadStream(page, 'Boston Celtics vs Miami Heat').click();
  // Choosing the other stream sooner would leave this one unopened.
  await expect.poll(() => api.opened).toHaveLength(1);
  await screen(page, 1).getByLabel('Stream').selectOption('720p');
  await expect.poll(() => api.opened).toHaveLength(2);

  await page.reload();
  await expect.poll(() => api.opened).toHaveLength(3);
  expect(api.opened[2]).toBe(api.opened[1]);
  await expect(screen(page, 1).getByLabel('Stream')).toHaveValue('1');
});

test('screens outlast an outage, of one provider or of both', async ({ page, api }) => {
  const chosen = ['Boston Celtics vs Miami Heat', 'NFL Network'];
  await page.goto('/multi-view');
  for (const name of chosen) await loadStream(page, name).click();
  await expect(onScreen(page)).toHaveText(chosen);

  api.down = ['ppv'];
  await page.reload();
  await expect(onScreen(page)).toHaveText(chosen.slice(0, 1));
  await expect(page.getByRole('button', { name: 'Retry stream' })).toBeVisible();

  api.down = ['strmfree', 'ppv'];
  await page.reload();
  await expect(matchList(page)).toContainText('The matches didn’t load.');
  await expect(onScreen(page)).toHaveCount(0);

  api.down = [];
  await page.clock.fastForward(MINUTE);
  await expect(onScreen(page)).toHaveText(chosen);
});
