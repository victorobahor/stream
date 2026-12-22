import { test, expect, listen, MINUTE, ppvMatch, strmfreeMatch, type Page } from './mocks';

test.describe.configure({ mode: 'parallel' });

const matchLink = (page: Page, name: string) => page.getByRole('link', { name });
const names = (page: Page) => page.getByRole('article').getByRole('heading');
const upNext = (page: Page) => page.getByRole('complementary', { name: 'Up next' });

// ── The Live tab ──

test('with nothing live, the Live tab leads to the next match and keeps the channels', async ({ page, api }) => {
  // Fixtures on air are the ones with a kick-off; channels have none, or one long past.
  const isLiveMatch = /^(Arsenal|Borussia|Boston)/;
  api.strmfree = api.strmfree.filter(match => !isLiveMatch.test(match.title));
  api.ppv = api.ppv.filter(match => !isLiveMatch.test(match.title));
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'No live matches right now' })).toBeVisible();
  const next = page.locator('#empty-state');
  await expect(next).toContainText('Real Madrid vs Barcelona');
  await expect(next).toContainText('Starts today at 13:20, in 20 min');
  await expect(page.getByRole('heading', { name: '24/7 channels' })).toBeVisible();
  await expect(names(page)).toHaveText(['Golf Channel', 'NFL Network', 'Sky Sports F1', 'Sky Sports News']);

  await next.getByRole('link').click();
  await expect(page).toHaveURL('/watch/real-madrid-vs-barcelona');
});

test('a next match tomorrow is said to be tomorrow once', async ({ page, api }) => {
  api.ppv = [];
  api.strmfree = [strmfreeMatch('Atlético Madrid', 'Alavés', 'football', 31 * 60 * MINUTE)];
  await page.goto('/');
  await expect(page.locator('#empty-state')).toContainText(/Starts tomorrow at 20:00\s*View match/);
});

test('Popular says when it has only channels, and does not count them as matches', async ({ page, api }) => {
  for (const match of [...api.strmfree, ...api.ppv]) match.popular = /^(Sky|NFL)/.test(match.title);
  await page.goto('/popular');
  await expect(page.getByRole('heading', { name: 'No popular matches right now' })).toBeVisible();
  await expect(names(page)).toHaveText(['NFL Network', 'Sky Sports F1', 'Sky Sports News']);
  await expect(page.locator('#match-count')).toHaveText('3 channels');
});

test('a match whose stream is late stays under “Up next” for half an hour', async ({ page, api }) => {
  await page.goto('/');
  await expect(upNext(page)).toContainText('Real Madrid vs Barcelona');

  api.strmfree.find(match => match.id === 'real-madrid-vs-barcelona')!.status = 'offline';
  await page.clock.fastForward(21 * MINUTE);
  await expect(upNext(page).getByRole('listitem').first()).toHaveText(/13:20\s*No stream yet\s*Real Madrid vs Barcelona/);
  await page.clock.fastForward(30 * MINUTE);
  await expect(upNext(page)).not.toContainText('Real Madrid vs Barcelona');
  await expect(upNext(page)).toContainText('Carlos Alcaraz vs Jannik Sinner');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the channels share one row to swipe, and “See all” opens them all', async ({ page }) => {
    const channels = ['Golf Channel', 'NFL Network', 'Sky Sports F1', 'Sky Sports News'];
    const boxes = async () => Promise.all(channels.map(async name => (await matchLink(page, name).boundingBox())!));
    await page.goto('/');
    await expect(matchLink(page, 'Sky Sports News')).toBeVisible();
    const row = await boxes();
    expect(new Set(row.map(box => box.y)).size).toBe(1);
    expect(row.at(-1)!.x).toBeGreaterThan(390);

    await page.getByRole('link', { name: 'See all channels' }).click();
    await expect(page).toHaveURL('/?sport=24-7');
    await expect(page.getByRole('heading', { name: 'Up next' })).toBeHidden();
    for (const box of await boxes()) expect(box.x + box.width).toBeLessThanOrEqual(390);
  });
});

// ── Outages ──

test('with both providers down, the page says so and “Try again” recovers', async ({ page, api }) => {
  api.down = ['strmfree', 'ppv'];
  await page.goto('/');
  const error = page.getByRole('alert');
  const retry = error.getByRole('button', { name: 'Try again' });
  await expect(error).toContainText('Matches didn’t load');

  // Still down. The button makes way for the loading state, then comes back with the keyboard on it.
  await retry.press('Enter');
  await expect(retry).toBeFocused();

  api.down = [];
  await retry.press('Enter');
  await expect(matchLink(page, 'Arsenal vs Chelsea')).toBeVisible();
  await expect(error).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Live matches' })).toBeFocused();
});

test('a match opened during an outage says so, and “Try again” opens it', async ({ page, api }) => {
  api.down = ['strmfree', 'ppv'];
  await page.goto('/watch/arsenal-vs-chelsea');
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('This match didn’t load');

  api.down = [];
  await page.getByRole('button', { name: 'Try again' }).press('Enter');
  await expect(heading).toHaveText('Arsenal vs Chelsea');
  await expect(heading).toBeFocused();
});

for (const [down, name, listed, missing] of [
  ['ppv', 'PPV', 'Carlos Alcaraz vs Jannik Sinner', 'NFL Network'],
  ['strmfree', 'StreamFree', 'NFL Network', 'Carlos Alcaraz vs Jannik Sinner'],
] as const) {
  test(`with only ${name} down, the other matches are listed, with a note about the rest`, async ({ page, api }) => {
    api.down = [down];
    await page.goto('/all');
    await expect(matchLink(page, listed)).toBeVisible();
    await expect(matchLink(page, missing)).toBeHidden();
    await expect(page.getByRole('alert')).toBeHidden();
    const note = page.getByText(`Some matches are missing because ${name} isn’t answering.`).and(page.locator('.list-stale'));
    await expect(note).toBeVisible();

    api.down = [];
    await note.getByRole('button', { name: 'Try again' }).press('Enter');
    await expect(matchLink(page, missing)).toBeVisible();
    await expect(note).toBeHidden();
  });
}

test('a match only the silent provider has is not said to be gone', async ({ page, api }) => {
  api.down = ['ppv'];
  await page.goto('/watch/ppv:34002');
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('This match didn’t load');
  await expect(page.getByRole('main')).toContainText('PPV isn’t answering, and it may be the one that has this match.');

  api.down = [];
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(heading).toHaveText('Toronto Maple Leafs at Boston Bruins');
});

test('a match both providers have opens through the one that answers', async ({ page, api }) => {
  await page.goto('/watch/arsenal-vs-chelsea');
  await expect(page.getByRole('group', { name: 'Provider' }).getByRole('button')).toHaveText(['StreamFree', 'PPV']);

  api.down = ['strmfree'];
  await page.reload();
  // Named as PPV names it.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Arsenal vs. Chelsea');
  await expect(page.getByRole('button', { name: 'Sky Sports Main Event HD' })).toBeVisible();
});

test('a provider that keeps us waiting does not hold back the other one’s matches', async ({ page, api }) => {
  api.slow = ['ppv'];
  await page.goto('/all');
  await expect(matchLink(page, 'Arsenal vs Chelsea')).toBeVisible();
  await expect(matchLink(page, 'NFL Network')).toBeHidden();
  // It is only slow, so nothing is said about it until it fails.
  await expect(page.getByRole('button', { name: 'Try again' })).toBeHidden();
  api.down = ['ppv'];
  api.slow = [];
  await expect(page.locator('.list-stale')).toContainText('PPV isn’t answering.');

  api.down = [];
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(matchLink(page, 'NFL Network')).toBeVisible();
});

test('the page keeps trying by itself, without disturbing the error it shows', async ({ page, api }) => {
  api.down = ['strmfree', 'ppv'];
  await page.goto('/');
  const retry = page.getByRole('alert').getByRole('button', { name: 'Try again' });
  await retry.focus();
  const attempt = page.waitForResponse('**/api/ppv/matches');
  await page.clock.fastForward(MINUTE);
  await attempt;
  await page.waitForTimeout(200);
  await expect(retry).toBeFocused();

  api.down = [];
  await page.clock.fastForward(MINUTE);
  await expect(matchLink(page, 'Arsenal vs Chelsea')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Live matches' })).toBeFocused();
});

test('a refresh that fails keeps the list and says it is not current', async ({ page, api }) => {
  await page.goto('/');
  await expect(matchLink(page, 'Arsenal vs Chelsea')).toBeVisible();

  api.down = ['strmfree', 'ppv'];
  await page.clock.fastForward(MINUTE);
  const text = 'Couldn’t refresh. Showing matches from 13:00.';
  const note = page.locator('.list-stale');
  const retry = note.getByRole('button', { name: 'Try again' });
  await expect(note).toContainText(text);
  await expect(page.getByRole('status')).toContainText(text);
  await expect(matchLink(page, 'Arsenal vs Chelsea')).toBeVisible();

  // Still failing, whether the page tries again or the viewer does: the keyboard stays on the button.
  await retry.focus();
  await page.clock.fastForward(MINUTE);
  await retry.press('Enter');
  await expect(retry).toBeFocused();

  api.down = [];
  await retry.press('Enter');
  await expect(note).toBeHidden();
  await expect(matchLink(page, 'Arsenal vs Chelsea')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Live matches' })).toBeFocused();
});

// ── Before the start ──

test('a match that has not started counts down and lists its streams without opening one', async ({ page, api }) => {
  await page.goto('/watch/real-madrid-vs-barcelona');
  const stage = page.locator('#player-container');
  const streams = page.getByRole('group', { name: '2 streams' }).getByRole('button');
  await expect(stage).toContainText('Starts in 20 min');
  await expect(streams).toHaveText(['1080p', '720p']);

  await page.clock.fastForward(MINUTE);
  await expect(stage).toContainText('Starts in 19 min');
  expect(api.opened).toEqual([]);

  // Asking for a stream by name is another matter, and shows a request would have been noticed.
  await streams.first().click();
  await expect(stage).toContainText('That stream isn’t open yet');
  expect(api.opened).toHaveLength(1);
});

test('choosing the other provider goes on counting down', async ({ page, api }) => {
  api.keepConnecting = true;
  api.ppv.push(ppvMatch('34004', 'Real Madrid vs. Barcelona', 'football', 20 * MINUTE));
  await page.goto('/watch/real-madrid-vs-barcelona');
  const stage = page.locator('#player-container');
  // Still trying one stream when the viewer looks at what the other provider has.
  await page.getByRole('button', { name: '1080p' }).click();
  await expect(stage.getByText('Connecting to stream…')).toBeVisible();
  await expect.poll(() => api.opened).toHaveLength(1);
  await page.getByRole('group', { name: 'Provider' }).getByRole('button', { name: 'PPV' }).click();
  await expect(page.getByRole('button', { name: 'Sky Sports Main Event HD' })).toBeVisible();
  await expect(stage.getByText('Starts in 20 min')).toBeVisible();
  await expect(stage.getByText('Connecting to stream…')).toBeHidden();
  expect(api.opened).toHaveLength(1);
});

// ── Finding a match ──

test('a search that finds nothing in this tab says where the match is', async ({ page }) => {
  await page.goto('/');
  await expect(matchLink(page, 'Arsenal vs Chelsea')).toBeVisible();
  const said = await listen(page);
  await page.getByRole('searchbox', { name: 'Search matches' }).fill('packers');
  await expect(page.getByRole('heading', { name: 'Nothing on air for “packers”' })).toBeVisible();
  expect(await said()).toEqual(['0 results, 1 match in the full schedule']);
  await expect(page.getByText('There is 1 match in the full schedule.')).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Also in the schedule' }).getByRole('link'))
    .toContainText('Green Bay Packers at Chicago Bears');

  await page.getByRole('link', { name: 'See every result' }).click();
  await expect(page).toHaveURL('/all?q=packers');
  await expect(names(page)).toHaveText(['Green Bay Packers at Chicago Bears']);
});

test('“Show more” leads to every match of a long list', async ({ page, api }) => {
  api.ppv = [];
  api.strmfree = Array.from({ length: 150 }, (_, i) =>
    strmfreeMatch(`Home ${i + 1}`, `Away ${i + 1}`, 'football', (i + 1) * 30 * MINUTE));
  await page.goto('/all');
  await expect(names(page)).toHaveCount(60);

  await page.getByRole('button', { name: 'Show 60 more' }).click();
  await expect(names(page)).toHaveCount(120);
  // The button moved down; reading goes on where the new matches begin.
  await expect(matchLink(page, 'Home 61 vs Away 61')).toBeFocused();

  await page.getByRole('button', { name: 'Show 30 more' }).click();
  await expect(names(page)).toHaveText(api.strmfree.map(match => match.title));
  await expect(page.getByRole('button', { name: /^Show/ })).toBeHidden();
});
