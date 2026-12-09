import { expect, test } from '@playwright/test';
import { DEFAULT_NEWS_FILTER } from '../../src/shared/savedNewsFilters';
import { DEMO_PASSWORD, enterWorkspace, signIn } from './helpers';

for (const width of [1440, 390]) test(`two news views restore density, columns and search without overwriting an old view at ${width}px`, async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'editor@akhbar.tv', {
    viewport: { width, height: 900 }, serviceWorkers: 'block',
  });
  const name = (value: string) => value + ' ' + width;
  const search = page.getByRole('searchbox', { name: 'البحث في الأخبار', exact: true });
  const density = page.getByRole('combobox', { name: 'كثافة قائمة الأخبار', exact: true });
  const choices = page.getByLabel('الفلاتر المحفوظة', { exact: true });
  const columns = page.getByRole('group', { name: 'أعمدة الأخبار الاختيارية' });
  const priority = columns.getByRole('checkbox', { name: 'الأولوية', exact: true });
  const details = page.getByText('عرض القائمة: عدد النتائج والأعمدة', { exact: true });
  const advanced = page.locator('button[aria-controls="news-advanced-filters"]');
  const table = page.locator('table').filter({ has: page.locator('tr[data-news-id]') });
  const padding = () => table.locator('tr[data-news-id]').first().locator('td').nth(1).evaluate(cell => Number.parseFloat(getComputedStyle(cell).paddingTop));
  const save = async (label: string) => {
    await page.getByRole('button', { name: 'حفظ الفلتر الحالي', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('اسم الفلتر', { exact: true }).fill(name(label));
    await dialog.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog).toBeHidden();
  };
  const showPreferences = async () => {
    if (await advanced.getAttribute('aria-expanded') === 'false') await advanced.click();
    await details.click();
  };
  try {
    const legacy = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'savedNewsFilters', op: 'upsert', id: 'news-density-legacy-' + width, d: {
        schemaVersion: 1, name: name('عرض قديم'), pinned: false, definition: DEFAULT_NEWS_FILTER,
      } }] },
    });
    expect((await legacy.json()).results[0].ok).toBe(true);
    await page.goto('/news');
    await showPreferences();
    await expect(density).toHaveValue('standard');
    const standardPadding = await padding();
    await density.selectOption('compact');
    expect(await padding()).toBeLessThan(standardPadding);
    await priority.uncheck();
    await save('عرض موجز');
    await priority.check();
    await density.selectOption('standard');
    await search.fill('مساء');
    await save('عرض المساء');
    await page.getByLabel('نتائج الصفحة', { exact: true }).selectOption('25');
    await page.reload();
    await showPreferences();
    await choices.selectOption({ label: name('عرض موجز') });
    await expect(search).toHaveValue('');
    await expect(priority).not.toBeChecked();
    await expect(density).toHaveValue('compact');
    expect(await padding()).toBeLessThan(standardPadding);
    await page.screenshot({ path: test.info().outputPath('news-density-' + width + '.png') });
    await choices.selectOption({ label: name('عرض قديم') });
    await expect(density).toHaveValue('compact');
    await choices.selectOption({ label: name('عرض المساء') });
    await expect(search).toHaveValue('مساء');
    await expect(priority).toBeChecked();
    await expect(density).toHaveValue('standard');
    await expect(page.getByLabel('نتائج الصفحة', { exact: true })).toHaveValue('25');
    await choices.selectOption({ label: name('عرض موجز') });
    await page.getByRole('button', { name: 'استعادة عرض القائمة الافتراضي', exact: true }).click();
    await expect(density).toHaveValue('standard');
    await expect(priority).toBeChecked();
    expect(await padding()).toBe(standardPadding);
    // Immediately reselect the same saved view after laying out defaults.
    await expect(choices).toHaveValue('');
    await choices.selectOption({ label: name('عرض موجز') });
    await expect(density).toHaveValue('compact');
    await expect(priority).not.toBeChecked();

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await density.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    expect(await table.getByRole('checkbox').last().evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    const rows = (await (await page.request.get('/api/v1/saved-news-filters')).json()).rows as { d: { name: string; definition: object } }[];
    const saved = (label: string) => rows.find(row => row.d.name === name(label))?.d.definition;
    expect(saved('عرض موجز')).toMatchObject({ searchQuery: '' });
    expect(saved('عرض المساء')).toMatchObject({ searchQuery: 'مساء' });
    expect(rows.every(row => !Object.hasOwn(row.d.definition, 'density'))).toBe(true);
    expect(saved('عرض قديم')).not.toHaveProperty('density');
    await page.getByRole('button', { name: 'إدارة الفلاتر', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const managed = (label: string) => dialog.getByRole('listitem').filter({ hasText: name(label) });
    await managed('عرض موجز').getByRole('button', { name: 'تعديل الفلتر', exact: true }).click();
    await dialog.getByLabel('اسم الفلتر', { exact: true }).fill(name('عرض موجز معدّل'));
    await dialog.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog).toBeHidden();
    await choices.selectOption('');
    await choices.selectOption({ label: name('عرض موجز معدّل') });
    await expect(density).toHaveValue('compact');
    await page.getByRole('button', { name: 'إدارة الفلاتر', exact: true }).click();
    await managed('عرض موجز معدّل').getByRole('button', { name: 'حذف الفلتر', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'حذف', exact: true }).click();
    await expect(managed('عرض موجز معدّل')).toHaveCount(0);
    expect(await page.evaluate(() => Object.entries(localStorage)
      .filter(([key]) => key.includes(':view-density:'))
      .flatMap(([, value]) => Object.values(JSON.parse(value))))).toEqual(['standard']);
    if (width === 1440) {
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: /^الحساب / }).click();
      await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
      await expect(page.locator('#login-email')).toBeVisible();
      await page.fill('#login-email', 'reporter@akhbar.tv');
      await page.fill('#login-password', DEMO_PASSWORD);
      await page.click('button[type=submit]');
      await enterWorkspace(page);
      await page.goto('/news');
      await showPreferences();
      await expect(density).toHaveValue('standard');
      await expect(choices.locator('option').filter({ hasText: name('عرض المساء') })).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  } finally {
    await page.context().close();
  }
});
