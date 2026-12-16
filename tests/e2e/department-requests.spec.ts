import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('filters a desk missing a deputy and opens only the matching department request', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const seed = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'requests', op: 'upsert', id: 'desk-edit', d: { title: 'طلب المونتاج التجريبي', type: 'MONTAGE' } },
      { c: 'requests', op: 'upsert', id: 'desk-graphics', d: { title: 'طلب التصميم التجريبي', type: 'GRAPHICS' } },
    ] } });
    expect((await seed.json()).results).toMatchObject([{ ok: true }, { ok: true }]);
    await page.reload();
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الهيكل التنظيمي');
    await page.getByRole('group', { name: 'طرق عرض الهيكل التنظيمي' }).getByRole('button', { name: 'مخطط الأقسام', exact: true }).click();
    await page.getByRole('button', { name: 'تحرير مخطط الأقسام' }).click();
    const form = page.getByRole('form', { name: 'الأقسام الإدارية' });
    await form.getByRole('button', { name: 'قائمة الأقسام' }).click();
    await form.getByLabel('متابعة المسؤولية').selectOption('acting');
    await form.getByLabel('بحث في الأقسام').fill('المونتاج');
    await expect(form.getByLabel('اسم القسم', { exact: true })).toHaveCount(1);
    await form.getByText(/متابعة القسم ·/).click();
    await expect(form.getByRole('button', { name: 'طلب التصميم التجريبي' })).toHaveCount(0);
    await form.getByRole('button', { name: 'طلب المونتاج التجريبي' }).click();
    await expect(page).toHaveURL(/\/requests\/desk-edit$/);
    await expect(page.getByText('طلب المونتاج التجريبي', { exact: true }).first()).toBeVisible();
  } finally { await close(); }
});
