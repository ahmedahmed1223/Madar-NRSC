import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('media folders retain the current path and pinned folders from laptop to compact view', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1366, height: 768 }, serviceWorkers: 'block',
  });
  try {
    await openNav(page, 'مكتبة الوسائط');
    const folders = page.getByRole('region', { name: 'مجلدات الوسائط' });
    const tree = page.getByRole('navigation', { name: 'شجرة مجلدات المكتبة' });
    const current = folders.getByRole('navigation', { name: 'مسار المجلد' }).locator('[aria-current="page"]');
    const parent = 'مواد النشرة ' + Date.now();
    const child = 'تقارير ومقابلات';
    const createAndOpen = async (name: string) => {
      await folders.getByRole('button', { name: 'مجلد جديد', exact: true }).click();
      const form = page.getByRole('dialog', { name: 'مجلد وسائط جديد' });
      await form.getByLabel('اسم المجلد').fill(name);
      await form.getByRole('button').last().click();
      await folders.getByRole('button', { name, exact: true }).click();
      await expect(current).toHaveText(name);
    };
    await createAndOpen(parent);
    await createAndOpen(child);
    await folders.getByRole('button', { name: 'إضافة المجلد الحالي إلى المفضلة' }).click();
    await expect(tree.getByRole('button', { name: child, exact: true })).toBeVisible();
    await folders.getByRole('button', { name: 'المجلد السابق' }).click();
    await expect(current).toHaveText(parent);
    await folders.getByRole('button', { name: 'المجلد التالي' }).click();
    await expect(current).toHaveText(child);
    await tree.getByRole('button', { name: 'طي ' + parent }).click();
    await expect(tree.getByRole('button', { name: 'فتح مجلد ' + child })).toBeHidden();
    await tree.getByRole('button', { name: 'توسيع ' + parent }).click();
    await expect(tree.getByRole('button', { name: 'فتح مجلد ' + child })).toHaveAttribute('aria-current', 'page');
    const divider = page.getByRole('separator', { name: 'عرض شجرة المجلدات' });
    await divider.press('ArrowLeft');
    await expect(divider).toHaveAttribute('aria-valuenow', '236');
    await folders.getByRole('button', { name: 'إخفاء شجرة المجلدات' }).click();
    await expect(tree).toBeHidden();
    await folders.getByRole('button', { name: 'إظهار شجرة المجلدات' }).click();
    await page.waitForLoadState('networkidle');
    await page.reload();
    await expect(current).toHaveText(child);
    await expect(divider).toHaveAttribute('aria-valuenow', '236');
    await page.setViewportSize({ width: 320, height: 700 });
    await folders.getByRole('button', { name: 'المكتبة', exact: true }).click();
    await expect(current).toHaveText('المكتبة');
    await folders.getByRole('button', { name: 'فتح شجرة المجلدات' }).click();
    await tree.getByRole('button', { name: child, exact: true }).click();
    await expect(current).toHaveText(child);
    await expect(page.getByRole('dialog', { name: 'شجرة المجلدات' })).toBeHidden();
    expect(await folders.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await folders.getByRole('button', { name: 'إزالة المجلد الحالي من المفضلة' }).click();
    await expect(folders.getByRole('button', { name: 'إضافة المجلد الحالي إلى المفضلة' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});
