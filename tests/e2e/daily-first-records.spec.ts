import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('Arabic operational screens show their first result above the fold with a stable applied scope', async ({ browser }) => {
  test.setTimeout(120_000);
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1366, height: 768 } });
  try {
    const title = 'مشروع تغطية المناوبة';
    await page.goto('/work-projects');
    await page.getByRole('button', { name: 'مشروع جديد', exact: true }).click();
    await page.getByLabel('الاسم', { exact: true }).fill(title);
    await page.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    for (const route of ['production-center', 'work-projects', 'hr', 'work-log-reports', 'reports']) {
      await page.goto('/' + route);
      if (route === 'hr') await page.getByRole('tab', { name: 'الدوام والتغطية', exact: true }).click();
      const target = route === 'hr' ? page.getByRole('region', { name: 'جدول التغطية المنشورة' }).locator('tbody tr').first()
        : route === 'work-log-reports' ? page.locator('.midone-log-entries').locator('table tbody tr:visible, p[role="status"]:visible').filter({ hasText: /لا توجد أعمال|اختر موظفًا|تفاصيل/ }).first()
        : route === 'reports' ? page.getByRole('heading', { name: /^معدل نشر الأخبار/ })
        : route === 'work-projects' ? page.getByText(/مشروع متاح/).first()
        : page.getByText(/السجلات المعروضة/).first();
      await expect(target, route).toBeVisible();
      const result = route === 'work-projects' ? page.getByRole('heading', { name: title, exact: true })
        : route === 'production-center' ? page.locator('section[aria-labelledby="production-center-title"] li a').first()
        : route === 'reports' ? page.locator('[data-midone-kpis]').getByText(/^\d+%$/).first() : target;
      await expect(result, route).toBeVisible();
      for (const [width, height] of [[1366,768], [390,844], [320,610], [768,900]]) for (const dark of [false,true]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(dark => {
          document.documentElement.classList.toggle('dark', dark);
          document.querySelector('main')?.scrollTo(0, 0);
        }, dark);
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const y = (await target.boundingBox())?.y;
        const rowY = (await result.boundingBox())?.y;
        console.log(route, width, dark, y, rowY);
        await page.screenshot({ path: 'test-results/after-' + route + '-' + width + (dark ? '-dark' : '') + '.png' });
        expect.soft(rowY ?? Infinity, route + ' first record at ' + width).toBeLessThan(height - 50);
        expect.soft(y ?? Infinity, route + ' at ' + width).toBeLessThan(height - 100);
        expect.soft(await page.locator('main').first().evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      if (route === 'hr') {
        await page.getByRole('button', { name: /^تغيير النطاق/ }).click();
        await expect(page.locator('[aria-label="نطاق الموارد البشرية"]').getByRole('combobox').first()).toBeVisible();
      }
      if (route === 'work-log-reports') {
        await page.getByRole('button', { name: /^البحث والتصفية/ }).click();
        await page.getByRole('searchbox', { name: 'البحث في سجل العمل' }).fill('تدقيق');
        await page.getByRole('button', { name: /^طي التصفية/ }).click();
        await expect(page.getByRole('button', { name: /^البحث والتصفية/ })).toContainText('تدقيق');
      }
    }
  } finally { await close(); }
});

test('production and project searches stay drafts until submit and a denied refresh clears results', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    for (const route of ['production-center', 'work-projects']) {
      const production = route === 'production-center';
      const path = '/api/v1/' + route;
      const submitted: string[] = [];
      await page.route('**' + path + '**', async request => {
        const value = new URL(request.request().url()).searchParams.get('q');
        if (value) submitted.push(value);
        if (value && submitted.length > 1) await request.fulfill({ status: 403, json: { error: 'تغيّر النطاق' } });
        else await request.continue();
      });
      await page.goto('/' + route);
      const result = page.getByText(production ? /السجلات المعروضة/ : /مشروع متاح/).first();
      await expect(result).toBeVisible();
      if (production) await page.getByRole('button', { name: 'المرشحات', exact: true }).click();
      const search = page.getByRole('searchbox', { name: production ? /بحث في العنوان/ : 'البحث', exact: true });
      await search.fill('نطاق تجريبي');
      await expect(page.getByText(production ? /تغييرات لم تُطبّق/ : /لتطبيق النص الجديد/)).toBeVisible();
      expect(submitted).toEqual([]);
      await page.getByRole('button', { name: production ? 'عرض النتائج' : 'بحث', exact: true }).click();
      await expect(page.getByText(/المطبّق.*نطاق تجريبي/)).toBeVisible();
      expect(submitted).toEqual(['نطاق تجريبي']);
      await page.getByRole('button', { name: 'تحديث', exact: true }).click();
      await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
      await expect(result).toHaveCount(0);
    }
  } finally { await close(); }
});
