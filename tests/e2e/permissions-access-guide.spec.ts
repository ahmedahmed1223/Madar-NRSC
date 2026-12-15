import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('media permissions explain central scope, inherited decisions and external grants without writing', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { data } = await (await page.request.get('/api/v1/admin/permissions')).json();
    const editor = {
      id: 'staff-media', fullName: 'موظف تجريبي', role: 'EDITOR', isActive: true, departmentId: 'editing-test',
      customRoleId: 'role-editing-test', customPermissions: ['media.upload'],
    };
    data.departments.push({ id: 'editing-test', name: 'قسم تجريبي', permissionOverrides: ['!media.upload'] });
    data.roles.push({ id: editor.customRoleId, roleCode: 'EDITING_TEST', nameAr: 'دور تجريبي',
      permissions: ['media.view', 'media.upload'], screens: ['news'] });
    data.users.push(editor);
    let writes = 0;
    await page.route('**/api/v1/admin/permissions', route => {
      if (route.request().method() !== 'GET') writes++;
      return route.fulfill({ json: { success: true, data } });
    });
    await openNav(page, 'المستخدمون والصلاحيات');
    await page.getByRole('tab', { name: 'مساحة الصلاحيات', exact: true }).click();
    await page.getByRole('button', { name: 'مستخدم', exact: true }).click();
    await page.locator('#permission-target').selectOption(editor.id);
    const search = page.getByRole('searchbox', { name: 'بحث في الصلاحيات' });
    await search.fill('Dropbox');
    await page.getByRole('button', { name: /رفع وإدراج وسائط جديدة/ }).click();
    const guide = page.getByRole('region', { name: 'دليل صلاحيات الوسائط' });
    await expect(guide).toContainText('حساب مركزي بلا محطة معيّنة');
    await expect(guide).toContainText('صفحة «مكتبة الوسائط» مخفية في الدور');
    await expect(guide).toContainText('استعراض · ممنوح');
    await expect(guide).toContainText('رفع · غير ممنوح');
    await guide.getByText('أين أضبط الوصول إلى الملفات والمشاريع؟').click();
    await expect(guide.getByText(/الحسابات والوجهات/)).toBeVisible();
    await expect(guide.getByText(/بحسابه النشط في مَشهد/)).toBeVisible();
    await expect(guide.getByText('staff-media', { exact: true })).toBeVisible();
    await search.fill('مشاريع المونتاج');
    await page.getByRole('button', { name: /استعراض مكتبة الوسائط/ }).click();
    await page.getByRole('button', { name: 'منع', exact: true }).click();
    await expect(guide).toContainText('معاينة بعد الحفظ');
    await expect(guide).toContainText('استعراض · غير ممنوح');
    await page.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await page.getByRole('button', { name: 'إلغاء التغييرات', exact: true }).click();
    await expect(guide).toContainText('استعراض · ممنوح');
    expect(writes).toBe(0);
  } finally { await close(); }
});
