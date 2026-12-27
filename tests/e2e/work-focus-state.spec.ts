import { expect, test, type Page } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { signIn, stationDay } from './helpers';

type State = 'CLOSED' | 'ARCHIVED';
const headers = { 'X-NRCS-Client': 'web' };
const endpoint = '/api/v1/work-focus';

async function openConfirmation(page: Page, state: State) {
  const action = state === 'CLOSED' ? 'إغلاق المحدد' : 'أرشفة المحدد';
  await page.getByRole('button', { name: action, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'تأكيد ' + action, exact: true });
  const confirm = dialog.getByRole('button', { name: state === 'CLOSED' ? 'تأكيد الإغلاق' : 'تأكيد الأرشفة', exact: true });
  // Visibility alone also passes for the old inline prompt, several screens below the action.
  await expect(dialog).toBeVisible();
  const cancel = dialog.getByRole('button', { name: 'إلغاء', exact: true });
  await expect(cancel).toBeInViewport({ ratio: 0.95 });
  return { dialog, confirm, cancel };
}

const waitForChange = (page: Page, path: string) => page.waitForResponse(response =>
  new URL(response.url()).pathname === path && response.request().method() === 'PATCH');

async function seedDirective(page: Page, title: string, opts: { parentId?: string; departmentId?: string } = {}) {
  const today = await stationDay(page);
  const created = await page.request.post(endpoint, { headers, data: {
    title, parentId: opts.parentId, stationIds: opts.departmentId ? ['gaza'] : [], departmentIds: opts.departmentId ? [opts.departmentId] : [],
    startsOn: today, endsOn: today, priority: 'NORMAL', state: 'OPEN',
  } });
  expect(created.status(), await created.text()).toBe(201);
  return (await created.json()).id as string;
}

for (const closeFirst of [true, false]) {
  test(closeFirst ? 'close a directive then archive it after refresh' : 'archive an open directive directly on mobile', async ({ browser }) => {
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
      serviceWorkers: 'block',
      viewport: closeFirst ? { width: 1440, height: 900 } : { width: 390, height: 844 },
    });
    try {
      const title = closeFirst ? 'متابعة التغطية الميدانية حتى الإغلاق' : 'أرشفة توجيهات التغطية';
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await page.goto('/work-focus');
      await button('محدد جديد').click();
      await page.getByLabel('عنوان المحدد', { exact: true }).fill(title);
      await page.getByLabel('الوصف', { exact: true }).fill('متابعة الأخبار وإعداد التغطية.\n'.repeat(95));
      await button('حفظ المحدد').click();
      const detail = page.getByRole('region', { name: title, exact: true });
      await expect(detail.getByText('مفتوح', { exact: true })).toBeVisible();
      const path = '/api/v1' + new URL(page.url()).pathname;
      let revision = 1;
      async function change(state: State) {
        const label = state === 'CLOSED' ? 'مغلق' : 'مؤرشف';
        const first = await openConfirmation(page, state);
        await expect(first.confirm).toBeInViewport({ ratio: 0.95 });
        await first.cancel.click();
        await expect(first.dialog).toBeHidden();
        const unchanged = await page.request.get(path);
        expect((await unchanged.json()).focus).toMatchObject({ revision, state: revision === 1 ? 'OPEN' : 'CLOSED' });
        const { dialog, confirm } = await openConfirmation(page, state);
        const [response] = await Promise.all([waitForChange(page, path), confirm.click()]);
        expect(response.status(), await response.text()).toBe(200);
        expect(response.request().postDataJSON()).toMatchObject({ state, revision });
        revision++;
        expect(await response.json()).toMatchObject({ state, revision });
        await expect(dialog).toBeHidden();
        await expect(page.getByText(state === 'CLOSED' ? /تم إغلاق المحدد/ : /تمت أرشفة المحدد/)).toBeInViewport();
        await expect(detail.getByText(label, { exact: true })).toBeVisible();
        await page.reload();
        await expect(detail.getByText(label, { exact: true })).toBeVisible();
        await expect(button('إغلاق المحدد')).toHaveCount(0);
      }
      if (closeFirst) await change('CLOSED');
      await change('ARCHIVED');
      await expect(button('أرشفة المحدد')).toHaveCount(0);
      await page.getByRole('link', { name: 'كل المحددات', exact: true }).click();
      await button('الأرشيف').click();
      await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible();
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}

test('both actions explain why an open branch blocks its parent', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const parent = await seedDirective(page, 'ملف المتابعة اليومية');
    const child = await seedDirective(page, 'فرع ما زال مفتوحًا', { parentId: parent });
    await page.goto('/work-focus/' + parent);
    for (const state of ['CLOSED', 'ARCHIVED'] as const) {
      const { dialog, confirm, cancel } = await openConfirmation(page, state);
      await expect(dialog.getByRole('alert')).toContainText('أغلق الفروع المفتوحة');
      await expect(dialog.getByRole('link', { name: 'فرع ما زال مفتوحًا' })).toHaveAttribute('href', '/work-focus/' + child);
      await expect(confirm).toHaveCount(0);
      await cancel.click();
    }
    const unchanged = await page.request.get(endpoint + '/' + parent);
    expect((await unchanged.json()).focus).toMatchObject({ revision: 1, state: 'OPEN' });
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('an editor leading a department can close and archive its directive but not one for every station', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const email = 'editor@akhbar.tv';
  try {
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const [settings] = collections.settings;
    const editor = collections.users.find((row: { d: { email: string } }) => row.d.email === email);
    const department = { id: 'focus-editorial', name: 'قسم متابعة المحددات', stationIds: ['gaza'], headUserId: editor.id };
    const setup = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v,
        d: { ...settings.d, departments: [...departmentsOf(settings.d), department] } },
    ] } });
    expect((await setup.json()).results).toEqual([expect.objectContaining({ ok: true })]);
    const scopedTitle = 'أولويات تغطية القسم';
    const scoped = await seedDirective(admin.page, scopedTitle, { departmentId: department.id });
    const global = await seedDirective(admin.page, 'أولويات جميع المحطات');
    const { page, close, errors } = await signIn(browser, email, { serviceWorkers: 'block' });
    try {
      await page.goto('/work-focus/' + global);
      await expect(page.getByRole('heading', { name: 'أولويات جميع المحطات' })).toBeVisible();
      await expect(page.getByRole('button', { name: /^(إغلاق|أرشفة) المحدد$/ })).toHaveCount(0);
      await page.goto('/work-focus/' + scoped);
      for (const state of ['CLOSED', 'ARCHIVED'] as const) {
        const denied = await page.request.patch(endpoint + '/' + global, { headers, data: { revision: 1, state } });
        expect(denied.status()).toBe(403);
        const { confirm } = await openConfirmation(page, state);
        const [response] = await Promise.all([waitForChange(page, endpoint + '/' + scoped), confirm.click()]);
        expect(response.status(), await response.text()).toBe(200);
        await page.reload();
        const detail = page.getByRole('region', { name: scopedTitle, exact: true });
        await expect(detail.getByText(state === 'CLOSED' ? 'مغلق' : 'مؤرشف', { exact: true })).toBeVisible();
      }
      expect(errors).toEqual([]);
    } finally { await close(); }
  } finally { await admin.close(); }
});

test('stale confirmation cannot archive a newer revision', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const id = await seedDirective(page, 'ملف المتابعة قبل التعديل');
    const path = endpoint + '/' + id;
    await page.goto('/work-focus/' + id);
    const { dialog, confirm } = await openConfirmation(page, 'ARCHIVED');
    const title = 'ملف المتابعة بعد تعديل الزميل';
    const modified = await page.request.patch(path, { headers, data: { revision: 1, title } });
    expect(modified.status(), await modified.text()).toBe(200);
    const [response] = await Promise.all([waitForChange(page, path), confirm.click()]);
    expect(response.status()).toBe(409);
    await expect(dialog.getByRole('alert')).toBeInViewport();
    await dialog.getByRole('button', { name: /تحميل المحدد/ }).click();
    await expect(dialog).toBeHidden();
    const detail = page.getByRole('region', { name: title, exact: true });
    await expect(detail.getByText('مفتوح', { exact: true })).toBeVisible();
    expect((await (await page.request.get(path)).json()).focus).toMatchObject({ title, revision: 2, state: 'OPEN' });
    expect(errors).toEqual([]);
  } finally { await close(); }
});
