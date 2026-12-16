import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('searches a week across pages and restores duplicate-title results when returning', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const ops = Array.from({ length: 104 }, (_, index) => {
      const id = 'week-' + index;
      return { c: 'bulletins', op: 'upsert', id, d: { ...collections.bulletins[0].d, id, status: 'PLANNING',
        title: [0, 102, 103].includes(index) ? 'أخبار الأسبوع' : 'عدد ' + index,
        date: index === 103 ? '2031-01-07' : '2031-01-01', startTime: index === 102 ? '19:00' : '18:00' } };
    });
    for (let offset = 0; offset < ops.length; offset += 30) {
      const saved = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: ops.slice(offset, offset + 30) } });
      expect((await saved.json()).results.every((row: { ok: boolean }) => row.ok)).toBe(true);
    }
    await page.goto('/bulletins');
    await page.getByLabel('التاريخ', { exact: true }).fill('2031-01-01');
    const period = page.getByRole('combobox', { name: /الفترة من التاريخ المحدد/ });
    await period.selectOption('7');
    await page.getByRole('searchbox', { name: 'البحث في النشرات' }).fill('أخبار الأسبوع');
    const results = page.getByRole('button', { name: /^فتح أخبار الأسبوع/ });
    await expect(results).toHaveCount(3);
    await expect(results.nth(1)).toHaveAccessibleName('فتح أخبار الأسبوع 2031-01-01 19:00');
    await results.last().click();
    await expect(page).toHaveURL(/bulletins\/week-103$/);
    await page.goBack();
    await expect(period).toHaveValue('7');
    await expect(results).toHaveCount(3);
  } finally { await close(); }
});
