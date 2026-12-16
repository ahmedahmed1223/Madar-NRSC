import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

test('M051 two live shows require selection and reversing the sessions never retargets the studio', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    let reversed = false;
    await page.route('**/api/v1/data', async route => {
      const response = await route.fetch();
      const data = await response.json();
      const sample = data.collections.episodes.find((row: { id: string }) => row.id === 'ep-101');
      const twin = { ...sample, id: 'studio-neighbour', d: { ...sample.d, id: 'studio-neighbour', title: 'عرض آخر', studioName: 'الاستديو الثاني' } };
      data.collections.episodes.push(twin);
      const live = [sample, twin].map(r => ({ id: r.id, v: 1, p: 0, d: { id: r.id, episodeId: r.id,
        status: 'LIVE', currentSegmentId: r.d.rundown[0].id, segmentStartedAt: new Date().toISOString(), log: [] } }));
      data.collections.onAir = reversed ? live.reverse() : live;
      await route.fulfill({ response, json: data });
    });
    await page.goto('/studio-screen');
    const selected = page.getByRole('combobox', { name: 'الحلقة', exact: true });
    await expect(selected.locator('option').filter({ hasText: '●' })).toHaveCount(2);
    await expect(selected).toHaveValue('');
    await selected.selectOption('ep-101');
    await expect(page).toHaveURL(/studio-screen\/ep-101$/);
    reversed = true;
    await page.reload();
    await expect(selected).toHaveValue('ep-101');
    await expect(selected.locator('option').filter({ hasText: '●' })).toHaveCount(2);
  } finally { await close(); }
});

test('one account keeps two independent named Studio displays across reloads without output writes', async ({ browser }) => {
  const { page: central, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const secondary = await central.context().newPage();
  await central.setViewportSize({ width: 1440, height: 900 });
  await secondary.setViewportSize({ width: 390, height: 844 });
  const mutations: string[] = [];
  const secondaryErrors: string[] = [];
  secondary.on('pageerror', error => secondaryErrors.push(error.message));
  for (const page of [central, secondary]) page.on('request', request => {
    if (request.method() !== 'GET' && /\/(?:data\/sync|on-air|onair|cg|air-offline)\b/.test(new URL(request.url()).pathname)) {
      mutations.push(request.url());
    }
  });
  const chooser = (page: Page) => page.getByRole('combobox', { name: 'ملف عرض هذه النافذة', exact: true });
  const reader = (page: Page) => page.getByLabel('قراءة نص المذيع', { exact: true });
  const mode = (page: Page, name: 'نص المذيع' | 'تشغيلي') => page.getByRole('radio', { name, exact: true });
  const measured = (page: Page, size: string) => expect(reader(page)).toHaveCSS('font-size', size);
  try {
    for (const page of [central, secondary]) {
      await page.goto('/studio-screen/ep-101');
      await expect(page.getByTestId('studio-wall')).toContainText('خارج الهواء');
      await expect(chooser(page)).toHaveValue('');
      await expect(mode(page, 'نص المذيع')).toBeChecked();
      await measured(page, '32px');
    }

    await chooser(central).press('ArrowDown');
    await expect(chooser(central)).toHaveValue('central');
    await central.getByText(/قدرات شاشة العرض/).click();
    await central.getByRole('button', { name: 'تسجيل قدرات هذه الشاشة' }).click();
    await expect(central.getByText(/غير مفعّل، بانتظار اختبار الجهاز/)).toHaveCount(4);
    await central.getByLabel('نتيجة اختبار NDI').selectOption('passed');
    await central.getByLabel('نتيجة اختبار SRT').selectOption('failed');
    await expect(central.getByText(/غير مفعّل، بانتظار اختبار الجهاز/)).toHaveCount(2);
    await chooser(central).press('ArrowDown');
    await expect(chooser(central)).toHaveValue('secondary');
    await expect(central.getByText(/دقة الشاشة/)).toHaveCount(0);
    await chooser(central).press('ArrowUp');
    await expect(central.getByText(/دقة الشاشة/)).toBeVisible();
    await expect(central.getByLabel('نتيجة اختبار NDI')).toHaveValue('passed');
    await expect(central.getByLabel('نتيجة اختبار SRT')).toHaveValue('failed');
    await chooser(secondary).selectOption('secondary');
    await mode(secondary, 'تشغيلي').check();
    await central.getByRole('button', { name: 'تكبير نص المذيع', exact: true }).press('Enter');
    await measured(central, '40px');
    await expect(reader(secondary)).toHaveCount(0);
    await central.reload();
    await secondary.reload();
    await expect(chooser(central)).toHaveValue('central');
    await expect(chooser(secondary)).toHaveValue('secondary');
    await measured(central, '40px');
    await expect(mode(secondary, 'تشغيلي')).toBeChecked();

    await secondary.getByRole('button', { name: 'اتباع وضع العرض الافتراضي', exact: true }).click();
    await expect(mode(secondary, 'نص المذيع')).toBeChecked();
    await measured(secondary, '32px');
    await secondary.getByRole('button', { name: 'تصغير نص المذيع', exact: true }).click();
    await secondary.reload();
    await expect(chooser(secondary)).toHaveValue('secondary');
    await measured(secondary, '28px');
    await measured(central, '40px');

    await chooser(central).selectOption('');
    await measured(central, '32px');
    await chooser(central).selectOption('central');
    await measured(central, '40px');
    for (const page of [central, secondary]) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
      expect(await chooser(page).evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    }
    await central.screenshot({ path: test.info().outputPath('studio-profile-1440.png') });
    const episodePicker = secondary.getByRole('combobox', { name: 'الحلقة', exact: true });
    expect(await episodePicker.evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(240);
    await secondary.screenshot({ path: test.info().outputPath('studio-profile-390.png') });
    // A browser denying writes must preserve subsequent local edits in this window.
    await central.evaluate(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (this === localStorage && key.startsWith('nrcs-studio-display-v1:')) throw new DOMException('blocked for test', 'QuotaExceededError');
        setItem.call(this, key, value);
      };
    });
    await central.getByRole('button', { name: 'تكبير نص المذيع', exact: true }).click();
    await expect(central.getByRole('status').filter({ hasText: 'تعذّر حفظ إعداد العرض' })).toBeVisible();
    await mode(central, 'تشغيلي').check();
    await mode(central, 'نص المذيع').check();
    await measured(central, '48px');
    await measured(secondary, '28px');
    // A replacement-database response runs the real scope transition without replacing either document.
    await chooser(central).selectOption('');
    await mode(central, 'تشغيلي').check();
    await chooser(secondary).selectOption('');
    await secondary.getByRole('button', { name: 'تكبير نص المذيع', exact: true }).click();
    await measured(secondary, '40px');
    for (const page of [central, secondary]) {
      const wall = await page.getByTestId('studio-wall').elementHandle();
      await page.route(/\/api\/v1\/data(?:\/changes\?.*)?$/, async route => {
        const original = await route.fetch();
        const json = await original.json();
        await route.fulfill({ response: original, json: { ...json, dbId: 'studio-replacement-db-fixture' } });
      });
      const refreshed = page.waitForResponse(async response => response.url().endsWith('/api/v1/data') &&
        response.ok() && (await response.json()).dbId === 'studio-replacement-db-fixture');
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await refreshed;
      await expect(chooser(page)).toBeEnabled();
      await expect(chooser(page)).toHaveValue('');
      await expect(mode(page, 'نص المذيع')).toBeChecked();
      await measured(page, '32px');
      expect(await wall?.evaluate(element => element.isConnected)).toBe(true);
    }
    await chooser(central).selectOption('central');
    await chooser(secondary).selectOption('secondary');
    await measured(central, '32px');
    await measured(secondary, '32px');
    expect(mutations).toEqual([]);
    expect([...errors, ...secondaryErrors]).toEqual([]);
  } finally { await central.context().close(); }
});
