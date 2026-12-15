import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

const stations = [{ id: 'gaza', name: 'غزة' }, { id: 'beirut', name: 'بيروت' }];
const roles = [{ id: 'media', name: 'مسؤول الوسائط' }];
const account = { remote: 'dropbox-team', provider: 'dropbox', label: 'Dropbox الفريق' };
const item = { id: 'team', label: 'أرشيف الفريق', remote: account.remote, provider: account.provider,
  root: '/الفريق', stationId: 'gaza', writable: true, managed: true, editVersion: 'opaque-ver-1' };
const endpoint = '**/api/v1/storage/destinations/configuration';
const title = 'حسابات التخزين والوجهات المتصلة';

test('allows an administrator to choose a Dropbox upload folder without changing the browsing root', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const { page } = session;
  let uploadBase = '';
  try {
    await page.route(endpoint, route => route.fulfill({ json: { data: {
      destinations: [{ ...item, canSetUploadBase: true, uploadBase }], accounts: [account], stations, roles,
    } } }));
    await page.route(endpoint + '/team', route => {
      const payload = route.request().postDataJSON();
      expect(payload).toEqual({ version: item.editVersion, label: item.label, writable: true, uploadBase: 'للرفع' });
      uploadBase = payload.uploadBase;
      return route.fulfill({ json: { data: { editVersion: 'opaque-ver-2' } } });
    });
    await page.goto('/settings');
    await openSettingsSection(page, 'التخزين');
    await page.getByText(title, { exact: true }).click();
    const list = page.getByRole('region', { name: 'الوجهات المحفوظة' });
    await list.getByRole('button', { name: 'تعديل الوجهة «أرشيف الفريق»' }).click();
    const field = list.getByRole('textbox', { name: 'مجلد الرفع الافتراضي داخل الوجهة' });
    await expect(field).toHaveValue('');
    await field.fill('للرفع');
    expect(uploadBase).toBe('');
    await list.getByRole('button', { name: 'حفظ تعديل الوجهة' }).click();
    await expect(list.getByText('للرفع', { exact: true })).toBeVisible();
    await expect(list.getByText('/الفريق', { exact: true })).toBeVisible();
    await list.getByRole('button', { name: 'تعديل الوجهة «أرشيف الفريق»' }).click();
    await expect(field).toHaveValue('للرفع');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await session.close(); }
});

test('edits safe fields on a phone and shows the persisted destination', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
  const { page } = session;
  let saved: Record<string, unknown> = { ...item, uploadDefault: 'station' };
  try {
    await page.route(endpoint, route => route.fulfill({ json: { data: {
      destinations: [saved, { ...item, id: 'legacy', label: 'إعداد الخادم', managed: false }],
      accounts: [account], stations, roles,
    } } }));
    await page.route(endpoint + '/team', route => {
      expect(route.request().method()).toBe('PUT');
      expect(route.request().postDataJSON()).toEqual({ version: 'opaque-ver-1', label: 'أرشيف المكتب', writable: false });
      saved = { ...item, label: 'أرشيف المكتب', writable: false, editVersion: 'opaque-ver-2' };
      return route.fulfill({ json: { data: saved } });
    });
    await page.goto('/settings');
    await openSettingsSection(page, 'التخزين');
    await page.getByText(title, { exact: true }).click();
    const list = page.getByRole('region', { name: 'الوجهات المحفوظة' });
    await expect(list.getByRole('button', { name: /^تعديل الوجهة/ })).toHaveCount(1);
    await list.getByRole('button', { name: 'تعديل الوجهة «أرشيف الفريق»' }).click();
    const form = list.getByRole('form', { name: 'تعديل إعدادات الوجهة «أرشيف الفريق»' });
    await expect(form.getByText('/الفريق', { exact: true })).toBeVisible();
    await expect(form.getByText('غزة', { exact: true })).toBeVisible();
    await expect(form.getByText('Dropbox الفريق', { exact: true })).toBeVisible();
    await expect(form.getByRole('group', { name: 'المحطات المستثناة' })).toHaveCount(0);
    await form.getByRole('textbox', { name: 'اسم الوجهة' }).fill('أرشيف المكتب');
    await form.getByRole('checkbox', { name: 'السماح بالرفع وإدارة الملفات لمن لديه الصلاحية' }).uncheck();
    await expect(form.getByText(/يلغي تعيين/)).toBeVisible();
    await form.getByRole('button', { name: 'حفظ تعديل الوجهة' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'حُفظت تعديلات الوجهة' })).toBeVisible();
    await expect(list.getByText('أرشيف المكتب', { exact: true })).toBeVisible();
    await expect(list.getByText('افتراضي للمحطة', { exact: true })).toHaveCount(0);
    await expect(form).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  } finally { await session.close(); }
});

test('retains shared-destination draft and never replays a stale update', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = session;
  let submitted = 0;
  let current = { ...item, stationId: '*', excludedStationIds: ['beirut'] };
  try {
    await page.route(endpoint, route => route.fulfill({ json: { data: {
      destinations: [current], accounts: [account], stations, exclusionStations: stations, roles,
    } } }));
    await page.route(endpoint + '/team', route => {
      expect(route.request().postDataJSON()).toEqual({ version: 'opaque-ver-1',
        label: 'مسودة محفوظة', writable: true, excludedRoleIds: ['media'] });
      submitted++;
      current = { ...current, label: 'اسم من جلسة أخرى', editVersion: 'opaque-ver-2' };
      return route.fulfill({ status: 409, json: { error: 'تغيّر الإصدار' } });
    });
    await page.goto('/settings');
    await openSettingsSection(page, 'التخزين');
    await page.getByText(title, { exact: true }).click();
    const list = page.getByRole('region', { name: 'الوجهات المحفوظة' });
    await list.getByRole('button', { name: 'تعديل الوجهة «أرشيف الفريق»' }).click();
    const form = list.getByRole('form', { name: 'تعديل إعدادات الوجهة «أرشيف الفريق»' });
    await expect(form.getByRole('checkbox', { name: 'بيروت' })).toBeChecked();
    await form.getByRole('checkbox', { name: 'مسؤول الوسائط' }).check();
    await form.getByRole('textbox', { name: 'اسم الوجهة' }).fill('مسودة محفوظة');
    await form.getByRole('button', { name: 'حفظ تعديل الوجهة' }).click();
    await expect(form.getByRole('alert')).toContainText('تغيّرت');
    await expect(form.getByRole('textbox', { name: 'اسم الوجهة' })).toHaveValue('مسودة محفوظة');
    await expect(form.getByRole('checkbox', { name: 'مسؤول الوسائط' })).toBeChecked();
    await expect(form.getByRole('button', { name: 'حفظ تعديل الوجهة' })).toBeDisabled();
    await form.getByRole('button', { name: 'عرض أحدث إعدادات الوجهة' }).click();
    await expect(list.getByText('اسم من جلسة أخرى', { exact: true })).toBeVisible();
    await expect(form.getByRole('textbox', { name: 'اسم الوجهة' })).toHaveValue('مسودة محفوظة');
    await expect(form.getByRole('button', { name: 'حفظ تعديل الوجهة' })).toBeDisabled();
    expect(submitted).toBe(1);
  } finally { await session.close(); }
});
