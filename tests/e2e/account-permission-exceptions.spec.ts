import { expect, test } from '@playwright/test';
import { DEMO_PASSWORD, signIn } from './helpers';

const endpoint = '/api/v1/admin/permissions';
const web = { 'X-NRCS-Client': 'web' };

test('account exception-only save works for a legacy employee without a job title', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const name = 'موظف مونتاج تجريبي بلا مسمى';
  try {
    const created = await page.request.post('/api/v1/users', { headers: web, data: {
      user: { fullName: name, email: 'qa-legacy-account@example.invalid', role: 'VIEWER', departmentId: 'montage' },
      password: DEMO_PASSWORD,
    } });
    expect(created.status(), await created.text()).toBe(201);
    const id = (await created.json()).row.id;
    await page.goto('/users');
    await page.getByRole('button', { name: `تعديل ${name}`, exact: true }).first().click();
    const form = page.getByRole('region', { name: `تعديل حساب ${name}` });
    await form.getByRole('button', { name: /استثناءات الصلاحيات لهذا المستخدم/ }).click();
    await form.getByRole('searchbox', { name: 'بحث في الصلاحيات' }).fill('news.create');
    await form.getByText('منح', { exact: true }).click();
    await form.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click();
    await expect(form).toHaveCount(0, { timeout: 5000 });
    await expect.poll(async () => {
      const snap = (await (await page.request.get(endpoint)).json()).data;
      return snap.users.find((user: { id: string }) => user.id === id)?.customPermissions;
    }).toEqual(['news.create']);
    expect(errors).toEqual([]);
  } finally { await page.context().close(); }
});

test('exception save rejects a stale account and leaves the draft visible without overwriting the other admin', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
  });
  try {
    const name = 'موظف مونتاج تجريبي للتعارض';
    const created = await page.request.post('/api/v1/users', { headers: web, data: {
      user: { fullName: name, email: 'qa-exceptions-stale@example.invalid', role: 'VIEWER', departmentId: 'montage', jobTitle: 'مونتير' },
      password: DEMO_PASSWORD,
    } });
    expect(created.status()).toBe(201);
    const id = (await created.json()).row.id;
    await page.goto('/users');
    await page.getByRole('button', { name: `تعديل ${name}`, exact: true }).first().click();
    const form = page.getByRole('region', { name: `تعديل حساب ${name}` });
    await form.getByRole('button', { name: /استثناءات الصلاحيات لهذا المستخدم/ }).click();
    await form.getByRole('searchbox', { name: 'بحث في الصلاحيات' }).fill('news.create');
    await form.getByText('منح', { exact: true }).click();
    const before = (await (await page.request.get(endpoint)).json()).data;
    await page.request.put(endpoint, { headers: web, data: {
      version: before.version, id, kind: 'user', permissions: ['media.upload'],
    } }).then(async (response) => expect(response.ok(), await response.text()).toBe(true));
    await form.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click();
    await expect(form.getByRole('alert')).toContainText('تغيّر الحساب أو استثناءاته أثناء التحرير');
    await expect(form.getByRole('radio', { name: 'منح', exact: true })).toBeChecked();
    const after = (await (await page.request.get(endpoint)).json()).data;
    expect(after.users.find((user: { id: string }) => user.id === id).customPermissions).toEqual(['media.upload']);
  } finally { await page.context().close(); }
});

test('a scoped roles manager can save exceptions without being given profile editing authority', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let targetId = '';
  const name = 'موظف استثناء مدير مخول';
  try {
    const snapshot = (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const producer = snapshot.users.find((row: { d: { email: string } }) => row.d.email === 'producer@akhbar.tv');
    expect(producer).toBeTruthy();
    const save = await admin.page.request.post('/api/v1/data/sync', { headers: web, data: { ops: [{
      c: 'users', op: 'upsert', id: producer.id, baseV: producer.v,
      d: { ...producer.d, role: 'GENERAL_MANAGER', stationId: 'gaza', managedStationIds: ['beirut'], customPermissions: ['users.manage_roles_permissions'] },
    }] } });
    expect((await save.json()).results).toEqual([expect.objectContaining({ ok: true })]);
    const created = await admin.page.request.post('/api/v1/users', { headers: web, data: {
      user: { fullName: name, email: 'qa-exceptions-scoped@example.invalid', role: 'VIEWER', departmentId: 'montage', stationId: 'beirut', jobTitle: 'مونتير' },
      password: DEMO_PASSWORD,
    } });
    expect(created.status(), await created.text()).toBe(201);
    targetId = (await created.json()).row.id;
  } finally { await admin.page.context().close(); }

  const { page } = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const identity = (await (await page.request.get('/api/v1/auth/me')).json()).permissions;
    expect(identity).toContain('users.manage_roles_permissions');
    expect(identity).not.toContain('users.edit_profile');
    await page.goto('/users');
    await page.getByRole('button', { name: `تعديل ${name}`, exact: true }).first().click();
    const form = page.getByRole('region', { name: `تعديل حساب ${name}` });
    await form.getByRole('button', { name: /استثناءات الصلاحيات لهذا المستخدم/ }).click();
    await form.getByRole('searchbox', { name: 'بحث في الصلاحيات' }).fill('news.create');
    await form.getByText('منح', { exact: true }).click();
    await form.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click();
    await expect(form).toHaveCount(0);
    const saved = (await (await page.request.get(endpoint)).json()).data.users.find((user: { id: string }) => user.id === targetId);
    expect(saved).toMatchObject({ customPermissions: ['news.create'], role: 'VIEWER', stationId: 'beirut', jobTitle: 'مونتير' });
  } finally { await page.context().close(); }
});
