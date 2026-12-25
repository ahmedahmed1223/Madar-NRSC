import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('system navigation, contextual trash, role-aware tours and private pinned notes', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const reporter = await signIn(browser, 'reporter@akhbar.tv');
  try {
    const { page } = admin;
    await page.goto('/help');
    const nav = page.getByRole('navigation', { name: 'التنقل' });
    await expect(nav.getByRole('group', { name: 'المساعدة', exact: true })).toBeVisible();
    const groups = await nav.getByRole('group').evaluateAll(elements => elements.map(element => element.getAttribute('aria-label')));
    expect(groups.slice(-3)).toEqual(['الاستعادة', 'إدارة النظام', 'المساعدة']);
    const system = nav.getByRole('group', { name: 'إدارة النظام', exact: true });
    await system.getByRole('button', { name: /^إدارة النظام، توسيع المجموعة/, expanded: false }).click();
    await expect(system.getByRole('button', { name: 'إدارة النظام، طي المجموعة', expanded: true })).toBeVisible();
    await expect(nav.getByRole('group', { name: 'إدارة النظام' }).getByRole('button', { name: 'المستخدمون والصلاحيات' })).toBeVisible();
    await page.getByRole('button', { name: /إعداد حلقة من الفكرة إلى البث/ }).click();
    await expect(page).toHaveURL(/\/episodes$/);
    await page.keyboard.press('Escape');

    await page.goto('/media');
    const mediaTrash = 'محذوفات مكتبة الوسائط';
    await page.getByRole('link', { name: mediaTrash, exact: true }).click();
    const mediaTrashHeading = page.getByRole('heading', { name: mediaTrash, exact: true });
    await expect(page).toHaveURL(/\/trash\/media$/);
    await expect(mediaTrashHeading).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(/\/trash\/media$/);
    await expect(mediaTrashHeading).toBeVisible();

    await page.goto('/personal-notes');
    await page.getByRole('button', { name: 'ملاحظة جديدة' }).click();
    await page.getByLabel('العنوان', { exact: true }).fill('متابعة مراجعة المساء');
    await page.getByLabel('نص الملاحظة').fill('راجِع تسجيل الحلقة قبل التسليم.');
    await page.getByLabel('إظهار الملاحظة في الملصقات').check();
    await page.getByRole('button', { name: 'حفظ الملاحظة', exact: true }).click();
    await expect(page.getByText('متابعة مراجعة المساء', { exact: true })).toBeVisible();
    await page.goto('/news');
    const dock = page.getByRole('complementary', { name: 'ملصقاتي' });
    await dock.getByRole('button', { name: /^ملاحظاتي/ }).click();
    await expect(dock.getByText('راجِع تسجيل الحلقة قبل التسليم.')).toBeVisible();
    await reporter.page.goto('/news');
    const reporterDock = reporter.page.getByRole('complementary', { name: 'ملصقاتي' });
    await reporterDock.getByRole('button', { name: 'ملاحظاتي', exact: true }).click();
    await expect(reporterDock.getByText('ثبّت ملاحظة لتبقى أمامك أثناء التنقّل.')).toBeVisible();
    await expect(reporterDock.getByText('راجِع تسجيل الحلقة قبل التسليم.')).toHaveCount(0);
    await dock.getByRole('button', { name: 'إلغاء تثبيت متابعة مراجعة المساء' }).click();
    await expect(dock.getByText('ثبّت ملاحظة لتبقى أمامك أثناء التنقّل.')).toBeVisible();
    await expect(dock.getByRole('button', { name: 'ملاحظاتي', exact: true })).toBeVisible();
    expect([...admin.errors, ...reporter.errors]).toEqual([]);
  } finally {
    await Promise.all([reporter.close(), admin.close()]);
  }
});


test('audit and system diagnosis stay in system navigation and settings shortcuts with existing permissions', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const reporter = await signIn(browser, 'reporter@akhbar.tv');
  try {
    const { page } = admin;
    const nav = page.locator('#workspace-navigation');
    const management = nav.getByRole('group', { name: 'المتابعة الإدارية', exact: true });
    const system = nav.getByRole('group', { name: 'إدارة النظام', exact: true });
    const header = system.locator('button[aria-expanded]');
    if ((await header.getAttribute('aria-expanded')) === 'false') await header.click();
    await expect(system.getByRole('button', { name: 'سجل التدقيق', exact: true })).toBeVisible();
    await expect(system.getByRole('button', { name: 'تشخيص وحالة النظام', exact: true })).toBeVisible();
    await expect(management.getByRole('button', { name: 'سجل التدقيق', exact: true })).toHaveCount(0);
    await expect(management.getByRole('button', { name: 'تشخيص وحالة النظام', exact: true })).toHaveCount(0);
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'حالة النظام');
    await page.getByRole('button', { name: 'فتح سجل التدقيق', exact: true }).click();
    await expect(page).toHaveURL(/\/audit$/);
    await expect(page.getByRole('heading', { name: 'سجل التدقيق', exact: true })).toBeVisible();
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'حالة النظام');
    await page.getByRole('button', { name: 'فتح تشخيص وحالة النظام', exact: true }).click();
    await expect(page).toHaveURL(/\/tests$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await reporter.page.goto('/');
    await expect(reporter.page.locator('#workspace-navigation').getByRole('button', { name: 'تشخيص وحالة النظام', exact: true })).toHaveCount(0);
    await reporter.page.goto('/tests');
    await expect(reporter.page.getByRole('heading', { name: 'هذه الصفحة ليست ضمن صفحات دورك', exact: true })).toBeVisible();
    expect([...admin.errors, ...reporter.errors]).toEqual([]);
  } finally { await Promise.all([reporter.close(), admin.close()]); }
});
