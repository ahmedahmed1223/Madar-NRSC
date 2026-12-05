import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('a supervisor creates free and templated production cards through the mobile wizard', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await openNav(page, 'التكليفات');
    for (const mode of ['free', 'template'] as const) {
      const title = mode === 'free' ? 'تكليف ميداني عبر المعالج' : 'تكليف نشرة من قالب عبر المعالج';
      await page.getByRole('button', { name: 'معالج التكليف', exact: true }).click();
      const picker = page.getByRole('dialog', { name: 'معالج التكليف', exact: true });
      await picker.getByRole('button', { name: mode === 'free' ? /الوضع الحر/ : /استخدام قالب/ }).click();
      const next = page.getByRole('button', { name: 'التالي', exact: true });
      await expect(next).toBeDisabled();
      const input = page.getByLabel(mode === 'free' ? 'عنوان المادة *' : 'عنوان التكليف *', { exact: true });
      await input.fill(title);
      await next.click();
      await expect(page.getByRole('heading', { name: 'الإسناد والموعد' })).toBeFocused();
      await expect(page.getByLabel('موعد التسليم', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'السابق', exact: true }).click();
      await expect(input).toHaveValue(title);
      await next.click();
      await page.getByRole('button', { name: 'مراجعة التكليف', exact: true }).click();
      await expect(page.getByRole('region', { name: 'معاينة التكليف' })).toContainText(title);
      await page.getByRole('button', { name: 'إنشاء التكليف', exact: true }).click();
      await expect.poll(async () => {
        const { collections } = await (await page.request.get('/api/v1/data')).json();
        const rows: { d: { title: string; templateId?: string } }[] = collections.productionCards;
        return rows.some(({ d }) => d.title === title && Boolean(d.templateId) === (mode === 'template'));
      }).toBe(true);
      await expect(page.getByRole('button', { name: 'إنشاء التكليف', exact: true })).toBeHidden();
    }
    expect(errors).toEqual([]);
  } finally { await page.context().close(); }
});
