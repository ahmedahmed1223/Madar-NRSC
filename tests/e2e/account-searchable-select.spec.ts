import { expect, test } from '@playwright/test';
import { DEMO_PASSWORD, signIn } from './helpers';

test('employee create/edit filters authorized native choices in compact RTL without submitting the form', async ({ browser }, testInfo) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const name = 'موظف بحث الحقول التجريبي';
  try {
    const created = await page.request.post('/api/v1/users', { headers: { 'X-NRCS-Client': 'web' }, data: {
      user: { fullName: name, email: 'qa-account-search@example.invalid', role: 'VIEWER', stationId: 'gaza', departmentId: 'montage', jobTitle: 'مونتير' },
      password: DEMO_PASSWORD,
    } });
    expect(created.status(), await created.text()).toBe(201);
    await page.goto('/users');
    await page.getByRole('button', { name: 'إضافة مستخدم جديد', exact: true }).click();
    const create = page.getByRole('region', { name: 'إضافة مستخدم جديد' });
    await expect(create.getByLabel('البريد الإلكتروني المهني')).toHaveAttribute('placeholder', 'user@madar.example');
    const roleSearch = create.getByRole('searchbox', { name: 'بحث: الدور والصلاحية' });
    const role = create.locator('#user-form-modal-field-7');
    const initialRole = await role.inputValue();
    await roleSearch.fill('مراسل');
    await expect(role.locator('option', { hasText: 'مراسل ميداني' })).toHaveCount(1);
    await expect(role).toHaveValue(initialRole);
    await create.locator('form').evaluate(form => {
      form.addEventListener('submit', () => form.setAttribute('data-test-submitted', 'true'));
    });
    await roleSearch.press('Enter');
    await expect(create.locator('form')).not.toHaveAttribute('data-test-submitted', 'true');
    await roleSearch.press('Tab');
    await expect(role).toBeFocused();

    const stationSearch = create.getByRole('searchbox', { name: 'بحث: المحطة' });
    const station = create.locator('#user-form-modal-station');
    await stationSearch.fill('اسطنبول');
    await expect(station.locator('option[value=istanbul]')).toHaveText('إسطنبول');
    await expect(station.locator('option[value=gaza]')).toHaveCount(0);
    await expect(station.locator('option[value=""]')).toHaveCount(1);
    await station.selectOption('istanbul');
    await expect(stationSearch).toHaveValue('');

    const departmentSearch = create.getByRole('searchbox', { name: 'بحث: القسم' });
    const department = create.locator('#user-form-modal-field-9');
    await departmentSearch.fill('الانتاج');
    await expect(department.locator('option[value=production]')).toHaveCount(1);
    await department.selectOption('production');
    await departmentSearch.fill('كلمة لا تتطابق مع شيء');
    await expect(create.getByRole('status').filter({ hasText: 'لا توجد خيارات مطابقة.' })).toBeVisible();
    await expect(department).toHaveValue('production');
    await expect(department.locator('option')).toHaveCount(2);
    expect(await departmentSearch.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height, overflow: document.documentElement.scrollWidth > innerWidth };
    })).toMatchObject({ overflow: false });
    expect(await departmentSearch.evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    await departmentSearch.screenshot({ path: testInfo.outputPath('compact-rtl-department-search.png') });
    await create.getByRole('button', { name: 'إلغاء', exact: true }).click();

    await page.getByRole('button', { name: `تعديل ${name}`, exact: true }).first().click();
    const edit = page.getByRole('region', { name: `تعديل حساب ${name}` });
    const editStation = edit.locator('#user-form-modal-station');
    await edit.getByRole('searchbox', { name: 'بحث: المحطة' }).fill('بيروت');
    await expect(editStation.locator('option[value=beirut]')).toHaveCount(1);
    await expect(editStation).toHaveValue('gaza');
    await expect(edit.locator('#user-form-modal-field-9')).toHaveValue('montage');
  } finally { await page.context().close(); }
});

test('delegated profile editor still cannot search or change another employee’s membership', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  let delegated: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const people = (await (await admin.page.request.get('/api/v1/data')).json()).collections.users;
    const actor = people.find((row: any) => row.id === 'usr-3');
    const target = people.find((row: any) => row.id === 'usr-4');
    const update = await admin.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'users', id: actor.id, op: 'upsert', baseV: actor.v,
        d: { ...actor.d, role: 'GENERAL_MANAGER', customRoleId: undefined, customPermissions: ['users.view', 'users.edit_profile', '!users.manage_roles_permissions', '!users.create'] } }] },
    });
    expect((await update.json()).results).toMatchObject([{ ok: true }]);
    delegated = await signIn(browser, actor.d.email, { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const page = delegated.page;
    await page.goto('/users');
    await expect(page.getByRole('button', { name: 'إضافة مستخدم جديد', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: `تعديل ${target.d.fullName}`, exact: true }).first().click({ timeout: 10_000 });
    const edit = page.getByRole('region', { name: `تعديل حساب ${target.d.fullName}` });
    for (const id of ['#user-form-modal-field-7', '#user-form-modal-field-9', '#user-form-modal-station']) {
      await expect(edit.locator(id)).toBeDisabled();
    }
    await expect(edit.getByRole('searchbox')).toHaveCount(0);
    await expect(edit.getByRole('button', { name: 'إلغاء', exact: true })).toBeVisible();
  } finally { await delegated?.close(); await admin.close(); }
});
