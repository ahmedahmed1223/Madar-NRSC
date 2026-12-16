import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('administrator controls module access in settings and connected workspaces update', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const producer = await signIn(browser, 'producer@akhbar.tv');
  const denied = producer.page.getByRole('heading', { name: 'هذه الوحدة غير متاحة لهذا الحساب' });
  try {
    await producer.page.goto('/programs');
    await expect(producer.page.getByRole('button', { name: 'إضافة برنامج جديد', exact: true })).toBeVisible();
    await openNav(admin.page, 'الإعدادات');
    await openSettingsSection(admin.page, 'وحدات النظام');
    const controls = admin.page.getByRole('region', { name: 'إتاحة الوحدات' });
    const programmes = controls.getByLabel('البرامج والحلقات', { exact: true });
    const assignments = controls.getByLabel('التكليفات', { exact: true });
    const save = controls.getByRole('button', { name: 'حفظ إتاحة الوحدات' });

    await controls.getByText('معاينة وصول موظف', { exact: true }).click();
    const account = controls.getByRole('combobox', { name: 'حساب الموظف', exact: true });
    const me = await (await producer.page.request.get('/api/v1/auth/me')).json();
    await account.selectOption(me.user.id);
    const programmePreview = controls.locator('dt').filter({ hasText: 'البرامج والحلقات' }).locator('..').locator('dd');
    await expect(programmePreview).toContainText('البرامج');
    await programmes.selectOption('selected');
    await controls.getByRole('searchbox', { name: 'البحث عن مستخدم' }).fill('producer@akhbar.tv');
    const selectedUser = controls.getByRole('checkbox', { name: /producer@akhbar\.tv/ });
    await expect(programmePreview).toHaveText('محجوبة بإعداد إتاحة الوحدة');
    await selectedUser.check();
    await expect(programmePreview).toContainText('البرامج');
    await programmes.selectOption('disabled');
    await assignments.selectOption('disabled');
    await controls.getByText('مقارنة وصول الأدوار قبل الحفظ').click();
    const comparisons = controls.getByRole('row').filter({ hasText: 'البرامج والحلقات' });
    expect(await comparisons.count()).toBeGreaterThanOrEqual(3);
    await expect(comparisons.first()).toBeVisible();
    await expect(programmePreview).toHaveText('محجوبة بإعداد إتاحة الوحدة');
    await save.click();
    await expect(controls.getByRole('status')).toHaveText('حُفظت إتاحة الوحدات');
    await expect(denied).toBeVisible();
    await producer.page.goto('/cards/card-example');
    await expect(denied).toBeVisible();

    await admin.page.goto('/bulletins');
    await expect(admin.page.getByRole('heading', { name: 'النشرات', exact: true }).first()).toBeVisible();
    await openNav(admin.page, 'الإعدادات');
    await openSettingsSection(admin.page, 'وحدات النظام');
    await programmes.selectOption('everyone');
    await assignments.selectOption('everyone');
    await save.click();
    await expect(controls.getByRole('status')).toHaveText('حُفظت إتاحة الوحدات');
    await expect(denied).not.toBeVisible();
    expect(admin.errors).toEqual([]);
    expect(producer.errors).toEqual([]);
  } finally {
    await Promise.all([admin.close(), producer.close()]);
  }
});

test('a scoped feature can be stopped and restored from the administrative history', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const editor = await signIn(browser, 'editor@akhbar.tv');
  try {
    const { user } = await (await editor.page.request.get('/api/v1/auth/me')).json();
    await openNav(admin.page, 'الإعدادات');
    await openSettingsSection(admin.page, 'وحدات النظام');
    const controls = admin.page.getByRole('region', { name: 'إتاحة الوحدات' });
    if (user.stationId) await controls.getByRole('combobox', { name: 'المحطة', exact: true }).selectOption(user.stationId);
    if (user.departmentId) await controls.getByRole('combobox', { name: 'القسم', exact: true }).selectOption(user.departmentId);
    await controls.getByLabel('المساعد التحريري للأخبار', { exact: true }).selectOption('disabled');
    await controls.getByRole('button', { name: 'حفظ إتاحة الوحدات' }).click();
    await expect(controls.getByRole('status')).toHaveText('حُفظت إتاحة الوحدات');
    const modules = async () => (await (await editor.page.request.get('/api/v1/data')).json()).modules;
    expect(await modules()).toMatchObject({ news: true, editorialAi: false, tasks: true });
    await editor.page.goto('/news');
    await expect(editor.page.getByRole('heading', { name: 'الأخبار', exact: true }).first()).toBeVisible();
    await controls.getByText('استعادة إعداد سابق', { exact: true }).click();
    await controls.getByRole('button', { name: /معاينة المراجعة/ }).first().click();
    await controls.getByRole('button', { name: 'حفظ إتاحة الوحدات' }).click();
    await expect(controls.getByRole('status')).toHaveText('حُفظت إتاحة الوحدات');
    expect(await modules()).toMatchObject({ news: true, editorialAi: true, tasks: true });
    expect(admin.errors).toEqual([]);
    expect(editor.errors).toEqual([]);
  } finally {
    await Promise.all([admin.close(), editor.close()]);
  }
});
