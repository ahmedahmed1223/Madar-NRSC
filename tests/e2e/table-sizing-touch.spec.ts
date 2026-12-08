import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace, stationDay } from './helpers';

const screen = { width: 390, height: 844 };

async function widenWithTouch(page: Page, touch: CDPSession, grip: Locator, header: Locator) {
  await expect(grip).toBeVisible();
  await grip.scrollIntoViewIfNeeded();
  const box = await grip.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, width: rect.width, height: rect.height };
  });
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  const width = () => header.evaluate(element => element.getBoundingClientRect().width);
  const before = await width();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x, y: box.y }] });
  for (const delta of [12, 25, 41, 54]) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x - delta, y: box.y }] });
  }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(width).toBeGreaterThan(before + 40);
  await expect(grip).not.toHaveAttribute('aria-valuetext', 'المقاس الافتراضي');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(screen.width);
  return before;
}

async function tapWithTouch(touch: CDPSession, element: Locator) {
  await element.scrollIntoViewIfNeeded();
  const target = await element.evaluate(node => {
    const box = node.getBoundingClientRect();
    const x = (Math.max(0, box.x) + Math.min(window.innerWidth, box.right)) / 2;
    const y = (Math.max(0, box.y) + Math.min(window.innerHeight, box.bottom)) / 2;
    return { x, y, receives: node.contains(document.elementFromPoint(x, y)) };
  });
  expect(target.receives).toBe(true);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: target.x, y: target.y }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test('touch can widen the real title columns of compact news and work-log tables without swallowing sort', async ({ browser }, testInfo) => {
  test.skip((testInfo.project.use.browserName ?? 'chromium') !== 'chromium', 'Chrome touch protocol');
  const context = await browser.newContext({ viewport: screen, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const touch = await context.newCDPSession(page);
  try {
    await page.goto('/');
    await page.locator('#login-email').fill('journalist@akhbar.tv');
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    await page.locator('button[type=submit]').click();
    await enterWorkspace(page);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);

    await page.goto('/news');
    const news = page.getByRole('columnheader', { name: 'عنوان الخبر والموضوع', exact: true });
    const newsGrip = news.getByRole('separator', { name: 'عرض عمود عنوان الخبر والموضوع' });
    const sortTitle = news.getByRole('button', { name: 'عنوان الخبر والموضوع' });
    await expect(news).toHaveAttribute('aria-sort', 'none');
    await tapWithTouch(touch, sortTitle);
    // Browsers that send a native click after pointerup must not toggle twice.
    const initialSort = 'ascending';
    await expect(news).toHaveAttribute('aria-sort', initialSort);
    const width = await widenWithTouch(page, touch, newsGrip, news);
    await expect(news).toHaveAttribute('aria-sort', initialSort!);
    await tapWithTouch(touch, sortTitle);
    const expectedSort = 'descending';
    await expect(news).toHaveAttribute('aria-sort', expectedSort);
    await page.reload();
    await expect.poll(() => news.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(width + 40);
    await newsGrip.scrollIntoViewIfNeeded();
    expect(await newsGrip.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })).toBe(true);
    await news.screenshot({ path: testInfo.outputPath('touch-news-title-rtl.png') });
    const gripSource = await newsGrip.boundingBox();
    const sortDestination = await sortTitle.boundingBox();
    expect(gripSource).not.toBeNull();
    expect(sortDestination).not.toBeNull();
    const startX = gripSource!.x + gripSource!.width / 2;
    const endX = sortDestination!.x + sortDestination!.width / 2;
    const y = gripSource!.y + gripSource!.height / 2;
    const sortCoversCrossing = () => sortTitle.evaluate((element, point) =>
      element.contains(document.elementFromPoint(point.x, point.y)), { x: endX, y });
    expect(await sortCoversCrossing()).toBe(true);
    const expanded = await news.evaluate(element => element.getBoundingClientRect().width);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: startX, y }] });
    for (const fraction of [0.25, 0.5, 0.75, 1]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: startX + (endX - startX) * fraction, y }] });
    }
    expect(await sortCoversCrossing()).toBe(true);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => news.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(expanded + 20);
    await expect(news).toHaveAttribute('aria-sort', expectedSort);

    await page.goto('/work-log');
    await page.getByLabel('تاريخ العمل').fill(await stationDay(page));
    await page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    await page.getByLabel('عنوان المادة *', { exact: true }).fill('مادة لتجربة عرض العمود باللمس');
    await page.getByLabel('ملخص الإنجاز *', { exact: true }).fill('ملخص لاختبار مقبض العرض في جدول سجل العمل');
    await page.getByRole('button', { name: 'حفظ الدفعة', exact: true }).click();
    const log = page.getByRole('table', { name: 'سجل الإنجازات والأعمال المنجزة' });
    const work = log.getByRole('columnheader', { name: 'العمل', exact: true });
    const workGrip = work.getByRole('separator', { name: 'عرض عمود العمل' });
    const workWidth = await widenWithTouch(page, touch, workGrip, work);
    await work.screenshot({ path: testInfo.outputPath('touch-work-log-title-rtl.png') });
    await page.reload();
    await page.getByRole('tab', { name: 'الإنجازات السابقة', exact: true }).click();
    await expect.poll(() => work.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(workWidth + 40);
  } finally {
    await context.close();
  }
});
