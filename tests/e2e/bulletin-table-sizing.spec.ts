import { expect, test } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace, signIn } from './helpers';

test('long Arabic headlines stay legible alongside timing and keyboard controls', async ({ browser }, info) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1580, height: 1000 } });
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const id = 'bulletin-long-headline';
    const slug = 'منخفض مرتقب الخميس وتحذير من غرق خيام النازحين في غزة';
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
        { c: 'bulletins', id, op: 'upsert', d: { ...collections.bulletins[0].d, id, title: 'نشرة المساء التجريبية', status: 'PLANNING' } },
        { c: 'bulletinStories', id: id + '-story', op: 'upsert', d: { id: id + '-story', bulletinId: id,
          slug, type: 'VO', script: 'نص تجريبي لمراجعة النشرة', status: 'READY', rank: 1000 } },
      ] },
    });
    expect((await response.json()).results).toMatchObject([{ ok: true }, { ok: true }]);
    await page.goto('/bulletins/' + id);
    const table = page.getByRole('table', { name: 'رانداون النشرة' });
    const headline = table.getByRole('button', { name: 'فتح ' + slug, exact: true });
    const actions = table.getByRole('button', { name: 'إجراءات القصة: ' + slug, exact: true });
    await expect(headline).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1580, 1920]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.screenshot({ path: info.outputPath('long-headline-' + width + '.png') });
      expect(await headline.evaluate(el => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))).toBeLessThanOrEqual(3.1);
      await expect(table.getByRole('columnheader', { name: 'التوقيت العكسي' })).toBeInViewport();
      await actions.focus();
      await expect(actions).toBeInViewport();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog', { name: /^إجراءات القصة:/ })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(actions).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('bulletin title resize supports compact RTL touch and keyboard reset without trapping focus', async ({ browser }, info) => {
  test.skip((info.project.use.browserName ?? 'chromium') !== 'chromium', 'Chrome touch protocol');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto('/');
    await page.locator('#login-email').fill('producer@akhbar.tv');
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    await page.locator('button[type=submit]').click();
    await enterWorkspace(page);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const bulletin = collections.bulletins.find((row: { d: { title: string } }) => row.d.title.startsWith('نشرة الثامنة'));
    expect(bulletin).toBeTruthy();
    await page.goto('/bulletins/' + bulletin.id);
    const table = page.getByRole('table', { name: 'رانداون النشرة' });
    const header = table.getByRole('columnheader', { name: 'القصة', exact: true });
    const grip = header.getByRole('separator', { name: 'عرض عمود القصة' });
    const row = table.getByRole('row').nth(1);
    const actions = row.getByRole('button', { name: /^إجراءات القصة:/ });
    const width = () => header.evaluate(node => node.getBoundingClientRect().width);
    await expect(row).toBeVisible();
    await expect(grip).toBeVisible({ timeout: 2500 });
    const box = await grip.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
    const before = await width();
    const touch = await page.context().newCDPSession(page);
    const x = box!.x + box!.width / 2;
    const y = box!.y + box!.height / 2;
    try {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (const offset of [12, 24, 38, 52]) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - offset, y }] });
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally { await touch.detach(); }
    await expect.poll(width).toBeGreaterThan(before + 40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await actions.scrollIntoViewIfNeeded();
    await expect(actions).toBeInViewport();

    await page.reload();
    await expect.poll(width).toBeGreaterThan(before + 40);
    await grip.focus();
    await page.keyboard.press('Home');
    await expect(grip).toHaveAttribute('aria-valuetext', 'المقاس الافتراضي');
    await expect.poll(async () => Math.abs((await width()) - before)).toBeLessThanOrEqual(2);
    await page.keyboard.press('Tab');
    await expect(grip).not.toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(grip).toBeFocused();

    const laptopSession = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 1280, height: 800 } });
    try {
      const laptopPage = laptopSession.page;
      await laptopPage.goto('/bulletins/' + bulletin.id);
      expect(await laptopPage.evaluate(() => matchMedia('(any-pointer: fine)').matches)).toBe(true);
      const laptopTable = laptopPage.getByRole('table', { name: 'رانداون النشرة' });
      const laptopHeader = laptopTable.getByRole('columnheader', { name: 'القصة', exact: true });
      const laptopGrip = laptopHeader.getByRole('separator', { name: 'عرض عمود القصة' });
      const laptopWidth = () => laptopHeader.evaluate(node => node.getBoundingClientRect().width);
      await expect(laptopGrip).toBeVisible();
      await laptopGrip.scrollIntoViewIfNeeded();
      const laptop = await laptopWidth();
      const target = await laptopGrip.boundingBox();
      expect(target).not.toBeNull();
      const centerX = target!.x + target!.width / 2;
      const centerY = target!.y + target!.height / 2;
      expect(await laptopGrip.evaluate((node, point) => node.contains(document.elementFromPoint(point.x, point.y)), { x: centerX, y: centerY })).toBe(true);
      await laptopPage.mouse.move(centerX, centerY);
      await laptopPage.mouse.down();
      await laptopPage.mouse.move(centerX - 48, centerY, { steps: 5 });
      await laptopPage.mouse.up();
      await expect.poll(laptopWidth).toBeGreaterThan(laptop + 40);
      await laptopGrip.dblclick();
      await expect(laptopGrip).toHaveAttribute('aria-valuetext', 'المقاس الافتراضي');
      await expect.poll(async () => Math.abs((await laptopWidth()) - laptop)).toBeLessThanOrEqual(2);
      await laptopGrip.focus();
      await expect(laptopGrip).toHaveAttribute('aria-orientation', 'vertical');
      await laptopPage.keyboard.press('Shift+ArrowLeft');
      await expect.poll(laptopWidth).toBeGreaterThan(laptop + 24);
      await laptopPage.keyboard.press('Home');
      await expect(laptopGrip).toHaveAttribute('aria-valuetext', 'المقاس الافتراضي');
      await expect.poll(async () => Math.abs((await laptopWidth()) - laptop)).toBeLessThanOrEqual(2);
      const laptopActions = laptopTable.getByRole('button', { name: /^إجراءات القصة:/ }).first();
      await laptopActions.focus();
      await laptopPage.keyboard.press('Enter');
      const dialog = laptopPage.getByRole('dialog', { name: /^إجراءات القصة:/ });
      await expect(dialog).toBeVisible();
      await laptopPage.keyboard.press('Escape');
      await expect(laptopActions).toBeFocused();
      expect(laptopSession.errors).toEqual([]);
    } finally { await laptopSession.close(); }
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});
