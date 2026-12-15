import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('status settings keep a stable editorial ID through rename, archive, reload and restore', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  try {
    await page.goto('/settings');
    await page.getByRole('searchbox', { name: 'البحث في الإعدادات' }).fill('الحالة التحريرية');
    await page.getByRole('navigation', { name: 'أقسام الإعدادات' }).getByRole('button', { name: /النشرات/ }).click();
    const panel = page.getByRole('region', { name: 'حالات التحرير للأخبار والبرامج' });
    const readFlags = async () => {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      return collections.settings[0].d.bulletinStoryFlags as { id: string; name: string; archived?: boolean }[];
    };
    await panel.getByLabel('اسم الحالة التحريرية').fill('تدقيق أسماء الضيوف');
    await panel.getByRole('button', { name: 'إضافة حالة' }).click();
    await expect(panel.getByRole('status')).toContainText('أُضيفت الحالة');
    const id = (await readFlags()).find(item => item.name === 'تدقيق أسماء الضيوف')?.id;
    expect(id).toBeTruthy();
    await panel.getByRole('button', { name: 'تعديل حالة تدقيق أسماء الضيوف' }).click();
    const rename = page.getByRole('dialog', { name: 'تعديل اسم الحالة التحريرية' });
    await rename.getByRole('textbox').fill('مراجعة أسماء الضيوف');
    await rename.getByRole('button', { name: 'حفظ الاسم' }).click();
    await expect(panel.getByRole('status')).toContainText('حُفظ الاسم');
    await panel.getByRole('button', { name: 'أرشفة حالة مراجعة أسماء الضيوف' }).click();
    await expect(panel.getByRole('status')).toContainText('أُرشفت الحالة');
    expect(await readFlags()).toContainEqual({ id, name: 'مراجعة أسماء الضيوف', archived: true });
    await page.reload();
    await panel.getByRole('button', { name: 'استعادة حالة مراجعة أسماء الضيوف' }).click();
    await expect(panel.getByRole('status')).toContainText('استُعيدت الحالة');
    expect(await readFlags()).toContainEqual({ id, name: 'مراجعة أسماء الضيوف', archived: false });
    expect(errors).toEqual([]);
  } finally { await close(); }
});
