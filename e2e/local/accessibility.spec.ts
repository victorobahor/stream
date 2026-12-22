import { test, expect, MINUTE, strmfreeMatch, type Page } from './mocks';

test.describe.configure({ mode: 'parallel' });

/** Each view once it has settled, with all the controls it can have. */
const views: Record<string, (page: Page) => Promise<void>> = {
  'a list': async page => {
    await page.goto('/');
    await expect(page.getByRole('article')).not.toHaveCount(0);
  },
  'a match': async page => {
    await page.goto('/watch/arsenal-vs-chelsea');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  },
  'Multi View': async page => {
    await page.goto('/multi-view');
    await page.getByRole('button', { name: 'Load stream: Arsenal vs Chelsea' }).click();
    await expect(page.getByRole('button', { name: 'Retry stream' })).toBeVisible();
  },
};

const search = (page: Page) => page.getByRole('searchbox', { name: 'Search matches' });
const dialogFor = (page: Page, screen: number) => page.getByRole('dialog', { name: `Choose a match for screen ${screen}` });
const screen = (page: Page, n: number) => page.getByRole('group', { name: `Screen ${n}` });

// ── Keyboard ──

test('the first Tab stop skips to the content', async ({ page }) => {
  await views['a list'](page);
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();

  await page.keyboard.press('Enter');
  const main = page.getByRole('main');
  await expect(main).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(main.getByRole('button', { name: 'All Sports' })).toBeFocused();
});

test('“/” goes to the search field, and searching works from a match', async ({ page }) => {
  await views['a match'](page);
  await page.keyboard.press('/');
  await expect(search(page)).toBeFocused();
  await expect(search(page)).toHaveValue('');

  await page.keyboard.type('celtics');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/all?q=celtics');
  await expect(page.getByRole('article').getByRole('heading')).toHaveText(['Boston Celtics vs Miami Heat']);
});

test('a refresh leaves the focused card alone while the list around it changes', async ({ page, api }) => {
  await page.goto('/all');
  const card = page.getByRole('article').filter({ hasText: 'Real Madrid vs Barcelona' });
  const link = card.getByRole('link');
  await expect(card).toContainText('in 20 min');
  await link.focus();
  const before = await link.elementHandle();

  api.strmfree.unshift(strmfreeMatch('Inter', 'Milan', 'football', -MINUTE, { status: 'inprogress' }));
  await page.clock.fastForward(MINUTE);
  await expect(page.getByRole('link', { name: 'Inter vs Milan' })).toBeVisible();
  await expect(card).toContainText('in 19 min');
  await expect(link).toBeFocused();
  expect(await link.evaluate((now, then) => now === then, before)).toBe(true);
});

test('the keyboard follows a match that kicks off, and moves on when it ends', async ({ page, api }) => {
  await page.goto('/');
  const link = page.getByRole('link', { name: 'Real Madrid vs Barcelona' });
  const onNow = page.getByRole('article').filter({ has: link });
  await link.focus();
  await expect(onNow).toHaveCount(0);

  api.strmfree.find(match => match.id === 'real-madrid-vs-barcelona')!.status = 'inprogress';
  await page.clock.fastForward(20 * MINUTE);
  await expect(onNow).toHaveCount(1);
  await expect(link).toBeFocused();

  api.strmfree = api.strmfree.filter(match => match.id !== 'real-madrid-vs-barcelona');
  await page.clock.fastForward(MINUTE);
  await expect(link).toHaveCount(0);
  await expect(page.locator('#list-layout a:focus')).toHaveCount(1);
});

for (const [size, width] of [['wide', 1440], ['narrow', 700]] as const) {
  test(`on a ${size} page, going to the header with the keyboard does not lose the place in the list`, async ({ page, api }) => {
    api.strmfree = Array.from({ length: 60 }, (_, i) =>
      strmfreeMatch(`Home ${i + 1}`, `Away ${i + 1}`, 'football', (i + 1) * 30 * MINUTE));
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/all');
    await page.getByRole('link', { name: 'Home 40 vs Away 40' }).scrollIntoViewIfNeeded();
    const position = await page.evaluate(() => window.scrollY);
    expect(position).toBeGreaterThan(500);

    await page.keyboard.press('/');
    await expect(search(page)).toBeFocused();
    await expect(search(page)).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Multi View' })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(position);
  });
}

// ── The match dialog ──

test('the match dialog keeps the keyboard inside, and closing it returns to its button', async ({ page }) => {
  await page.goto('/multi-view');
  const opener = screen(page, 2).getByRole('button', { name: 'Add stream' });
  const behind = (await page.getByRole('link', { name: 'Popular' }).boundingBox())!;
  const dialog = dialogFor(page, 2);
  await opener.click();
  await expect(search(page).and(dialog.getByRole('searchbox'))).toBeFocused();

  // All the way round. The browser rests on the page itself between the last control and the first.
  const stops = await dialog.getByRole('button').count() + 2;
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => {
      const { activeElement } = document;
      return activeElement === document.body || activeElement?.closest('dialog') ? 'inside' : activeElement?.outerHTML;
    });
    expect(focused).toBe('inside');
  }

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();

  // A click beside it only closes it, whatever is underneath.
  await opener.click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(behind.x + behind.width / 2, behind.y + behind.height / 2);
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(page).toHaveURL('/multi-view');
});

test('choosing a match moves on to the screen it was chosen for', async ({ page }) => {
  await page.goto('/multi-view');
  await screen(page, 2).getByRole('button', { name: 'Add stream' }).click();
  await dialogFor(page, 2).getByRole('button', { name: /^Boston Celtics vs Miami Heat/ }).press('Enter');
  await expect(dialogFor(page, 2)).toBeHidden();
  await expect(screen(page, 2).getByRole('button', { name: 'Boston Celtics vs Miami Heat, change match' })).toBeFocused();
});

// ── Structure and layout ──

test('every view has one h1 and skips no heading level', async ({ page }) => {
  for (const [view, open] of Object.entries(views)) {
    await open(page);
    const levels = await page.getByRole('heading').evaluateAll(all => all.map(({ tagName }) => Number(tagName[1])));
    expect(levels.filter(level => level === 1), view).toHaveLength(1);
    const skipped = levels.filter((level, i) => level > (levels[i - 1] ?? 0) + 1);
    expect(skipped, `${view}: ${levels}`).toEqual([]);
  }
});

test('no view scrolls sideways on a page 320 px wide', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const [view, open] of Object.entries(views)) {
    await open(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), view).toBe(320);
  }
});

test('on a small laptop the streams are in view below the picture', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 650 });
  await views['a match'](page);
  await expect(page.getByRole('group', { name: '2 streams' }).getByRole('button').last()).toBeInViewport({ ratio: 1 });
});

test.describe('on a touch phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the chosen sport is in view when the page opens, however far along the row', async ({ page }) => {
    await page.goto('/all?sport=tennis');
    await expect(page.getByRole('article')).toHaveCount(1);
    // The last chip: browsers round the end of a row to whole pixels, so with some fonts
    // a fraction of a pixel of it stays outside.
    await expect(page.getByRole('button', { name: 'Tennis', pressed: true })).toBeInViewport({ ratio: 0.99 });
  });

  test('links and buttons are large enough for a finger', async ({ page }) => {
    const mainKinds = ['btn', 'mini-sport-chip', 'sport-chip', 'stream-tab', 'tab'];
    const found = new Set<string>();
    for (const [view, open] of Object.entries(views)) {
      await open(page);
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
      const { kinds, small } = await page.getByRole('link').or(page.getByRole('button')).evaluateAll((controls, mainKinds) => {
        const small: string[] = [];
        const kinds: string[] = [];
        for (const control of controls) {
          // From the top, where the whole header is on screen.
          window.scrollTo(0, 0);
          control.scrollIntoView({ block: 'center', inline: 'center' });
          const box = control.getBoundingClientRect();
          // The skip link waits above the page until the keyboard reaches it.
          if (box.bottom <= 0) continue;
          // A card's link reaches beyond its own text, so step outwards from the middle
          // for as long as a finger would still touch this control.
          const reach = (dx: number, dy: number) => {
            const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
            let px = 0;
            while (px < 24 && control.contains(document.elementFromPoint(x + dx * px, y + dy * px))) px++;
            return px;
          };
          const [width, height] = [reach(-1, 0) + reach(1, 0) - 1, reach(0, -1) + reach(0, 1) - 1];
          const main = mainKinds.filter(kind => control.classList.contains(kind));
          kinds.push(...main);
          if (width < 24 || height < 24 || (main.length > 0 && box.height < 44)) {
            small.push(`${control.textContent?.trim() || control.ariaLabel}: ${box.width} by ${box.height}`);
          }
        }
        return { kinds, small };
      }, mainKinds);
      expect(small, view).toEqual([]);
      kinds.forEach(kind => found.add(kind));
    }
    // None of the main ones went by unnoticed.
    expect([...found].sort()).toEqual(mainKinds);
  });
});

// ── Motion ──

test('with reduced motion, nothing spins or slides', async ({ page, api }) => {
  api.keepConnecting = true;
  /** Whether an animation is moving something, rather than fading it. */
  const isMoving = () => page.evaluate(() => document.getAnimations().some(({ effect }) =>
    (effect as KeyframeEffect).getKeyframes().some(frame =>
      ['transform', 'translate', 'rotate', 'scale'].some(property => property in frame))));
  /** Goes through everything that can move in Multi View, noting what does. */
  const watch = async () => {
    await page.goto('/multi-view');
    // Paused, so that no animation is over before it is looked at.
    await page.addStyleTag({ content: '* { animation-play-state: paused !important }' });
    await screen(page, 1).getByRole('button', { name: 'Add stream' }).click();
    await expect(dialogFor(page, 1)).toBeVisible();
    const dialog = await isMoving();
    await dialogFor(page, 1).getByRole('button', { name: /^Arsenal vs Chelsea/ }).click();
    await expect(screen(page, 1)).toContainText('Opening stream…');
    const spinner = await isMoving();
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    const toast = await isMoving();
    // A row of sports that glides has not got anywhere yet when the click is over.
    const sports = await page.getByTitle('Scroll forward').and(page.locator(':visible')).evaluate(arrow => {
      (arrow as HTMLElement).click();
      return arrow.previousElementSibling!.scrollLeft === 0;
    });
    return { dialog, spinner, toast, sports };
  };

  // With motion allowed they all move, so finding none that does means something.
  expect(await watch()).toEqual({ dialog: true, spinner: true, toast: true, sports: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await watch()).toEqual({ dialog: false, spinner: false, toast: false, sports: false });
});
