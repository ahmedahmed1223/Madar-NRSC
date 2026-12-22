import { visitScreen } from './ux-navigation';
import { expect, test } from '@playwright/test';
import { signIn, stationDay } from './helpers';

test('phone navigation identifies the actual destination and clears compound notification filters', async ({ browser }, info) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 390, height: 844 },
    beforeNavigate: page => page.emulateMedia({ reducedMotion: 'reduce' }),
  });
  try {
    await visitScreen(page, '/wires');
    const nav = page.getByRole('navigation', { name: 'التنقل السفلي السريع' });
    const news = nav.getByRole('button', { name: 'الأخبار' });
    await expect(news).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.screenshot({ path: info.outputPath('nav.png') });
    expect.soft(await news.getAttribute('aria-current')).toBeNull();
    expect.soft(await nav.getByRole('button', { name: 'المزيد من الصفحات' }).getAttribute('aria-current')).toBe('location');
    await news.click();
    await expect(page).toHaveURL('/news');
    await expect(news).toHaveAttribute('aria-current', 'page');
    await page.emulateMedia({ colorScheme: 'dark' });
    await visitScreen(page, '/alerts');
    const filters = page.getByRole('group', { name: 'تصفية الإشعارات' });
    const query = page.getByRole('searchbox', { name: 'بحث في الإشعارات' });
    const category = page.getByLabel('نوع الإشعار', { exact: true });
    await filters.getByRole('button', { name: 'غير المقروءة' }).click();
    await category.selectOption({ index: 1 });
    await query.fill('لا نتائج لهذا الاختبار');
    await page.screenshot({ path: info.outputPath('alerts.png') });
    await filters.getByRole('button', { name: 'مسح فلاتر الإشعارات' }).click({ timeout: 3000 });
    await expect(query).toBeFocused();
    await expect(query).toHaveValue('');
    await expect(category).toHaveValue('');
    await expect(filters.getByRole('button', { name: 'الكل' })).toHaveAttribute('aria-pressed', 'true');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('inbox uses one row on a wide tablet pane, two on the phone', async ({ browser }, info) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.setViewportSize({ width: 768, height: 1024 });
    await visitScreen(page, '/messages');
    const filters = page.getByRole('group', { name: 'تصفية المحادثات' });
    const buttons = filters.getByRole('button');
    await expect(buttons).toHaveCount(6);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.screenshot({ path: info.outputPath('messages.png') });
    const rows = () => buttons.evaluateAll(items => new Set(items.map(item => item.getBoundingClientRect().top)).size);
    expect.soft(await rows()).toBe(1);
    await buttons.last().click();
    await page.setViewportSize({ width: 320, height: 700 });
    await expect.poll(rows).toBe(2);
    await expect(buttons.last()).toHaveAttribute('aria-pressed', 'true');
    await buttons.first().click();
    await expect(buttons.first()).toHaveAttribute('aria-pressed', 'true');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('ticker keeps focus label and touch controls legible with one or several headlines', async ({ browser }, info) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 320, height: 768 }, serviceWorkers: 'block',
    beforeNavigate: page => page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' }),
  });
  try {
    const today = await stationDay(page);
    const strip = page.locator('.follow-strip');
    for (const [index, title] of ['متابعة مناوبة الميدان', 'متابعة مناوبة التحرير'].entries()) {
      const result = await page.request.post('/api/v1/work-focus', {
        headers: { 'X-NRCS-Client': 'web' },
        data: { title, stationIds: [], departmentIds: [], startsOn: today, endsOn: today, priority: 'URGENT', state: 'OPEN' },
      });
      expect(result.status()).toBe(201);
      await visitScreen(page, '/tasks');
      const controls = strip.locator('.follow-control');
      await expect(controls).toHaveCount(index ? 6 : 3);
      await strip.screenshot({ path: info.outputPath('ticker-' + index + '.png') });
      expect.soft(await strip.locator('.follow-tag bdi').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect.soft(await controls.evaluateAll(elements => elements.every(el => {
        const r = el.getBoundingClientRect();
        return r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= innerWidth;
      }))).toBe(true);
    }
    const story = strip.locator('.follow-story');
    const first = await story.textContent();
    await strip.getByRole('button', { name: 'العنوان التالي' }).click();
    await expect(story).not.toHaveText(first!);
    await strip.getByRole('button', { name: 'آخر عناوين الشريط' }).click();
    await expect(page.getByRole('dialog')).toContainText('متابعة مناوبة الميدان');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
