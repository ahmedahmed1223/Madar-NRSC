import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('filters identical titles by station and reports a failed catalog without losing local news', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.route('**/api/v1/data', async route => {
      const response = await route.fetch();
      const json = await response.json();
      const records = json.collections.news;
      for (const [index, stationId] of ['fixture-a', 'fixture-b'].entries()) {
        Object.assign(records[index].d, { title: 'خبر المحطتين المتماثل', stationId, editorName: 'محرر التجربة', eventDate: '2026-12-10' });
      }
      await route.fulfill({ response, json });
    });
    await page.route('**/api/v1/data/launcher-catalog-search', route => route.fulfill({ status: 503, json: {} }));
    await page.reload();
    await expect(page.locator('main')).toBeVisible();
    await page.keyboard.press('Control+k');
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    await launcher.getByRole('combobox', { name: /^بحث في/ }).fill('خبر المحطتين المتماثل');
    const hits = launcher.getByRole('option').filter({ hasText: 'خبر المحطتين المتماثل' });
    await expect(hits).toHaveCount(2);
    await launcher.getByText('تصفية النتائج وتغطية المصادر').click();
    await expect(launcher.getByText('الحلقات · تعذّر التحقق من المصدر')).toBeVisible();
    await launcher.getByRole('combobox', { name: 'المحطة', exact: true }).selectOption('fixture-b');
    await launcher.getByRole('combobox', { name: 'المسؤول', exact: true }).selectOption('محرر التجربة');
    await launcher.getByLabel('من تاريخ').fill('2026-12-10');
    await launcher.getByLabel('إلى تاريخ').fill('2026-12-10');
    await expect(hits).toHaveCount(1);
    await expect(hits).toContainText('fixture-b');
  } finally { await close(); }
});

test('launcher pins a screen, restores it after reload and opens it using the keyboard', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.keyboard.press('Control+k');
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    const search = launcher.getByRole('combobox', { name: 'بحث في الأخبار والبرامج والحلقات والضيوف والمهام' });
    await expect(search).toBeFocused();
    await expect(launcher.getByText('غرفة الأخبار', { exact: true }).first()).toBeVisible();
    await launcher.getByRole('combobox', { name: 'نوع نتائج البحث' }).selectOption('الشاشات');
    await search.fill('جدول دوامي');
    await expect(launcher.getByRole('listbox', { name: 'نتائج البحث' }).getByRole('option', { name: 'جدول دوامي', exact: true })).toHaveCount(1);
    await launcher.getByRole('button', { name: 'إدارة الاختصارات' }).click();
    await launcher.getByRole('combobox', { name: 'الشاشة', exact: true }).selectOption('my-roster');
    await launcher.getByRole('button', { name: 'تثبيت «جدول دوامي»', exact: true }).click();
    await expect(launcher.getByRole('status').filter({ hasText: 'ثُبّتت' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(launcher).toBeHidden();
    await page.reload();
    await expect(page.locator('main')).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(launcher.getByText('اختصاراتي المثبّتة')).toBeVisible();
    await expect(search).toBeFocused();
    await expect(launcher.getByRole('listbox', { name: 'نتائج البحث' }).getByRole('option').first()).toHaveText('جدول دوامي');
    await expect(launcher.getByRole('listbox', { name: 'نتائج البحث' }).getByRole('option', { name: 'جدول دوامي', exact: true })).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/my-roster$/);
    await expect(launcher).toBeHidden();
    await page.keyboard.press('Control+k');
    await launcher.getByRole('button', { name: 'إدارة الاختصارات' }).click();
    await launcher.getByRole('button', { name: 'إزالة تثبيت «جدول دوامي»', exact: true }).click();
    await expect(launcher.getByText('اختصاراتي المثبّتة')).toHaveCount(0);
  } finally {
    await close();
  }
});

test('launcher searches a selected source and explains when the server search is incomplete', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const received: string[] = [];
    await page.route('**/api/v1/data/launcher-source-search', async route => {
      const { scope, source, query } = route.request().postDataJSON();
      received.push(source);
      await route.fulfill({ json: {
        success: true, scope, query, source,
        hits: query === 'احمد عفيفه' ? [{ id: 'extended-search-fixture', title: 'تغطية أحمد عفيفة' }] : [],
        incomplete: query !== 'احمد عفيفه',
      } });
    });
    await page.keyboard.press('Control+k');
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    const search = launcher.getByRole('combobox', { name: 'بحث في الأخبار والبرامج والحلقات والضيوف والمهام' });
    await launcher.getByRole('combobox', { name: 'نوع نتائج البحث' }).selectOption('الوسائط');
    await search.fill('احمد عفيفه');
    await expect(launcher.getByRole('option', { name: 'تغطية أحمد عفيفة' })).toBeVisible();
    await search.fill('كلمة لا تطابق');
    await expect(launcher.getByText('عُرض جزء من نتائج المصدر.', { exact: false })).toBeVisible();
    await expect(launcher.getByRole('option', { name: 'تغطية أحمد عفيفة' })).toHaveCount(0);
    expect(received.length).toBeGreaterThanOrEqual(2);
    expect(received.every(source => source === 'media')).toBe(true);
  } finally {
    await close();
  }
});

test('mobile launcher checks the catalog and selected media without AbortSignal.any or timeout', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  try {
    await page.evaluate(() => {
      for (const method of ['any', 'timeout']) Object.defineProperty(AbortSignal, method, { configurable: true, value: undefined });
    });
    await page.route('**/api/v1/data/launcher-catalog-search', route => {
      const { scope, query } = route.request().postDataJSON();
      return route.fulfill({ json: {
        success: true, scope, query, sources: [{ collection: 'episodes', rows: [], hasMore: false }],
      } });
    });
    await page.route('**/api/v1/data/launcher-source-search', route => {
      const { scope, query } = route.request().postDataJSON();
      return route.fulfill({ json: {
        success: true, scope, query, source: 'media', incomplete: false,
        hits: [{ id: 'legacy-mobile-media', title: 'لقطات الشاطئ التجريبية' }],
      } });
    });
    await page.getByRole('button', { name: 'البحث السريع (Ctrl + K)', exact: true }).click();
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    await launcher.getByRole('combobox', { name: /^بحث في/ }).fill('لقطات الشاطئ');
    await launcher.getByText('تصفية النتائج وتغطية المصادر').click();
    await expect(launcher.getByText('الحلقات · اكتمل بحث المصدر')).toBeVisible();
    await launcher.getByLabel('نوع نتائج البحث').selectOption('الوسائط');
    await expect(launcher.getByRole('option', { name: 'لقطات الشاطئ التجريبية' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('launcher does not display stale or other-user pins the signed-in role cannot use', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const response = await page.request.get('/api/v1/auth/me');
    const { user } = await response.json();
    await page.evaluate((id: string) => {
      localStorage.setItem('nrcs-command-shortcuts:' + id, JSON.stringify(['settings', 'my-roster']));
      localStorage.setItem('nrcs-command-shortcuts:different-user', JSON.stringify(['dashboard']));
    }, user.id);
    await page.getByRole('button', { name: 'البحث السريع (Ctrl + K)', exact: true }).click();
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    await expect(launcher.getByText('اختصاراتي المثبّتة')).toBeVisible();
    await expect(launcher.getByRole('listbox', { name: 'نتائج البحث' }).getByRole('option').first()).toHaveText('جدول دوامي');
    await expect(launcher.getByRole('listbox', { name: 'نتائج البحث' }).getByRole('option', { name: 'الإعدادات', exact: true })).toHaveCount(0);
    const search = launcher.getByRole('combobox', { name: 'بحث في الأخبار والبرامج والحلقات والضيوف والمهام' });
    await search.fill('الإعدادات');
    await expect(launcher.getByRole('listbox', { name: 'نتائج البحث' }).getByRole('option', { name: 'الإعدادات', exact: true })).toHaveCount(0);
    await launcher.getByRole('button', { name: 'إدارة الاختصارات' }).click();
    await expect(launcher.getByRole('combobox', { name: 'الشاشة', exact: true }).locator('option[value=settings]')).toHaveCount(0);
    expect(await launcher.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  } finally {
    await close();
  }
});
