import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { expectTextContrast } from './theme-contrast';

for (const theme of ['light', 'dark'] as const) {
  test('editorial quality settings use the ' + theme + ' palette and protect an unsaved instruction', async ({ browser }, info) => {
    const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: theme === 'dark' ? 390 : 1440, height: 900 },
      serviceWorkers: 'block',
      beforeNavigate: async page => {
        await page.addInitScript(value => localStorage.setItem('nrcs-theme', value), theme);
      },
    });
    try {
      await page.goto('/settings/ai');
      const center = page.getByRole('region', { name: 'إدارة التعليمات التحريرية وجودة الذكاء الاصطناعي' });
      const heading = center.getByRole('heading', { name: 'التعليمات التحريرية ومركز الجودة' });
      await expect(heading).toBeVisible();
      const create = center.getByRole('button', { name: 'تعليمة جديدة' });
      await expect(create).toBeVisible();
      await expect(center.getByRole('textbox', { name: 'نص التعليمة', exact: true })).toHaveCount(0);
      await create.focus();
      await create.press('Enter');
      const instruction = center.getByRole('textbox', { name: 'نص التعليمة', exact: true });
      await instruction.fill('تُنسب الادعاءات إلى مصادرها وتُذكر حدود التحقق بوضوح.');
      const disclosure = center.locator('summary').filter({ hasText: 'معاينة محلية للتعليمة والعينة' });
      await disclosure.press('Enter');
      await expect(center.locator('pre')).toContainText('تُنسب الادعاءات');
      await expect(page.locator('html')).toHaveCSS('color-scheme', theme === 'dark' ? 'dark' : 'normal');

      await expectTextContrast(heading);
      await expectTextContrast(instruction);
      await expectTextContrast(center.getByRole('button', { name: 'التعليمات', exact: true }));
      await expectTextContrast(disclosure);
      await center.getByRole('button', { name: 'الأمثلة التحريرية', exact: true }).click();
      const discard = page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' });
      await expect(discard).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(discard).toBeHidden();
      await expect(instruction).toHaveValue(/تُنسب الادعاءات/);
      await expect.poll(() => center.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await page.locator('#settings-panel-ai-quality').scrollIntoViewIfNeeded();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: info.outputPath('quality-settings-' + theme + '.png') });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}

test('a review-only account inspects the exact restored instruction and approves within its domain', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  try {
    const scope = { domain: 'news', stationId: 'gaza', departmentId: 'newsroom' };
    const createdAt = '2026-12-10T08:00:00.000Z';
    const restored = 'مدار يحفظ العنوان والنص معًا عند استرجاع نسخة سابقة.';
    const prompts = [
      { key: 'common', title: 'دليل البرامج', scope: { ...scope, domain: 'programmes' }, domain: 'programmes', versions: [], activeVersion: null, revision: 1, canEdit: false },
      { key: 'common', title: 'دليل الأخبار', scope, domain: 'news', activeVersion: 2, revision: 5, canEdit: false,
        versions: [
          { title: 'النص الحالي', body: 'النسخة النافذة', number: 2, status: 'published', createdAt, publishedAt: createdAt, canPublish: false },
          { title: 'دليل الأخبار', body: restored, number: 3, status: 'draft', createdAt, restoredFrom: 1, canPublish: true },
          { title: 'مسودتي', body: 'تحتاج مراجعة مستقلة', number: 4, status: 'draft', createdAt, canPublish: false },
        ] },
    ];
    const submitted: unknown[] = [];
    await page.route('**/api/v1/ai-studio/governance', async route => {
      if (route.request().method() === 'POST') submitted.push(route.request().postDataJSON());
      await route.fulfill({ json: { success: true, data: { prompts, scopes: { news: scope, programmes: scope },
        permissions: { news: { manage: false, review: true }, programmes: { manage: false, review: true } },
        comparisons: [], aggregates: [], exemplars: [], revision: 5 } } });
    });
    await page.goto('/settings/ai');
    const center = page.getByRole('region', { name: 'إدارة التعليمات التحريرية وجودة الذكاء الاصطناعي' });
    await center.getByRole('button', { name: /دليل الأخبار/ }).click();
    await expect(center.getByRole('textbox', { name: 'نص التعليمة' })).toHaveCount(0);
    await center.locator('summary').filter({ hasText: 'نسخة 4' }).click();
    await expect(center.getByText('تحتاج هذه المسودة إلى اعتماد مراجع آخر.')).toBeVisible();
    await expect(center.getByRole('button', { name: 'اعتماد ونشر النسخة 4' })).toHaveCount(0);
    await expect(center.getByRole('button', { name: 'رفض النسخة 4' })).toHaveCount(0);
    await center.locator('summary').filter({ hasText: 'نسخة 3' }).click();
    await expect(center.getByText(restored)).toBeVisible();
    await center.locator('details').filter({ hasText: restored }).getByText('مقارنة بالنسخة السارية 2').click();
    await expect(center.getByText('النسخة النافذة', { exact: true }).filter({ visible: true })).toBeVisible();
    await center.getByRole('button', { name: 'رفض النسخة 3' }).click();
    await page.getByRole('button', { name: 'تأكيد الرفض' }).click();
    await expect.poll(() => submitted).toEqual([{ action: 'reject', key: 'common', domain: 'news', scope, version: 3, expectedRevision: 5 }]);
    submitted.length = 0;
    await expect(center.getByText('مسترجعة من النسخة 1')).toBeVisible();
    await center.getByRole('button', { name: 'اعتماد ونشر النسخة 3' }).click();
    await expect.poll(() => submitted).toEqual([{ action: 'publish', key: 'common', domain: 'news', scope, version: 3, expectedRevision: 5 }]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
