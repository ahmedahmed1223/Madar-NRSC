import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('selects an active Dropbox member from a second directory page', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const { page } = admin;
  const credentials = { appKey: 'samplekey', appSecret: 'sample-secret', refreshToken: 'test-team-refresh' };
  try {
    const status = (await (await page.request.get('/api/v1/storage/status')).json()).data;
    await page.route('**/api/v1/storage/dropbox/team-members', route => {
      const { cursor, ...submitted } = route.request().postDataJSON();
      expect(submitted).toEqual(credentials);
      const data = cursor === 'next-page'
        ? { members: [{ id: 'dbmid:reporter', name: 'Team Reporter' }] }
        : { members: [{ id: 'dbmid:editor', name: 'Team Editor' }], cursor: 'next-page' };
      return route.fulfill({ json: { success: true, data } });
    });
    await page.route('**/api/v1/storage/dropbox/connect', route => route.fulfill({ json: {
      success: true,
      data: { ...status, dropbox: { ...status.dropbox, connected: true, account: 'Team Reporter', accountMode: 'member' } },
    } }));
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'التخزين');
    await page.getByRole('tab', { name: 'اتصال الخدمات' }).click();
    const dropbox = page.getByRole('group', { name: 'Dropbox', exact: true });
    await dropbox.getByText('ربط Dropbox', { exact: true }).click();
    await dropbox.getByRole('radio', { name: 'لديّ Refresh token' }).check();
    await dropbox.getByRole('radio', { name: 'عضو من فريق Dropbox' }).check();
    await dropbox.getByLabel('App key', { exact: true }).fill(credentials.appKey);
    await dropbox.getByLabel('App secret', { exact: true }).fill(credentials.appSecret);
    await dropbox.getByLabel('Refresh token', { exact: true }).fill(credentials.refreshToken);
    await dropbox.getByRole('button', { name: 'عرض أعضاء الفريق النشطين' }).click();
    await expect(dropbox.getByRole('combobox', { name: 'عضو الفريق النشط' }).locator('option', { hasText: 'Team Editor' })).toHaveCount(1);
    await dropbox.getByRole('button', { name: 'عرض المزيد من الأعضاء' }).click();
    await dropbox.getByRole('combobox', { name: 'عضو الفريق النشط' }).selectOption({ label: 'Team Reporter' });
    await expect(dropbox.getByLabel('معرّف عضو الفريق')).toHaveValue('dbmid:reporter');
    const submission = page.waitForRequest(req => req.url().endsWith('/storage/dropbox/connect'));
    await dropbox.getByRole('button', { name: 'ربط', exact: true }).click();
    expect((await submission).postDataJSON()).toEqual({ ...credentials, accountMode: 'member', teamMemberId: 'dbmid:reporter' });
    await expect(dropbox.getByText(/بيانات الربط محفوظة.*Team Reporter/)).toBeVisible();
  } finally {
    await admin.close();
  }
});

test('links two Dropbox team accounts and checks the named storage destination on mobile', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const { page } = admin;
  const base = '**/api/v1/storage/destinations/configuration';
  const accounts: Array<Record<string, unknown>> = [];
  const members = [{ id: 'dbmid:montage', name: 'Montage' }];
  try {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.route(base, route => route.fulfill({ json: { data: { accounts, stations: [{ id: 'main', name: 'المركز' }], destinations: [] } } }));
    await page.route(base + '/accounts/dropbox/members', route => {
      expect(route.request().postDataJSON()).toMatchObject({ refreshToken: 'fixture-studio-token' });
      return route.fulfill({ json: { data: { members } } });
    });
    await page.route(base + '/accounts', route => {
      const { label, provider, dropboxMode, dropboxMemberId, refreshToken } = route.request().postDataJSON();
      expect(provider).toBe('dropbox');
      if (accounts.length === 0) {
        expect({ dropboxMode, refreshToken }).toEqual({ dropboxMode: 'team-space', refreshToken: 'fixture-edit-token' });
      } else {
        expect({ dropboxMode, dropboxMemberId, refreshToken }).toEqual({
          dropboxMode: 'member', dropboxMemberId: members[0].id, refreshToken: 'fixture-studio-token',
        });
      }
      const data = { label, provider, dropboxMode, dropboxMemberId, dropboxTeamSpace: true, native: true, remote: 'madar-account-' + accounts.length };
      accounts.push(data);
      return route.fulfill({ status: 201, json: { data } });
    });
    await page.route(base + '/test', route => {
      expect(route.request().postDataJSON()).toMatchObject({ remote: 'madar-account-1', root: 'Field/Arabic', check: 'write' });
      return route.fulfill({ json: { data: { write: 'folder', accountType: 'team' } } });
    });
    await page.goto('/settings');
    await openSettingsSection(page, 'التخزين');
    await page.getByText('حسابات التخزين والوجهات المتصلة', { exact: true }).click();
    const accountsPanel = page.getByRole('region', { name: 'حسابات Drive وDropbox' });
    for (const account of [
      { label: 'Dropbox التحرير', mode: 'team-space', token: 'fixture-edit-token' },
      { label: 'Dropbox الاستديو', mode: 'member', token: 'fixture-studio-token' },
    ]) {
      await accountsPanel.getByRole('button', { name: 'إضافة حساب تخزين' }).click();
      await accountsPanel.getByRole('combobox', { name: 'الخدمة', exact: true }).selectOption('dropbox');
      await accountsPanel.getByLabel('اسم الحساب في مدار').fill(account.label);
      await accountsPanel.getByLabel('نطاق التخزين').selectOption(account.mode);
      await accountsPanel.getByLabel('مفتاح تطبيق Dropbox (App key)', { exact: true }).fill('samplekey');
      await accountsPanel.getByLabel('سر التطبيق', { exact: true }).fill('fixture-secret');
      await accountsPanel.getByLabel('رمز التجديد (Refresh token)', { exact: true }).fill(account.token);
      if (account.mode === 'member') {
        await accountsPanel.getByRole('button', { name: 'عرض أعضاء الفريق', exact: true }).click();
        await accountsPanel.getByLabel('العضو النشط').selectOption(members[0].id);
      }
      await accountsPanel.getByRole('button', { name: 'فحص وحفظ الحساب' }).click();
      await expect(accountsPanel.getByText(account.label, { exact: true })).toBeVisible();
    }
    await page.getByRole('textbox', { name: 'اسم الوجهة' }).fill('وارد المراسلين');
    await page.getByRole('combobox', { name: 'حساب التخزين', exact: true }).selectOption('madar-account-1');
    await page.getByRole('combobox', { name: 'المحطة', exact: true }).selectOption('main');
    await page.getByRole('textbox', { name: 'مسار المجلد في الحساب' }).fill('Field/Arabic');
    await expect(page.getByText(/وجهة التخزين.*Dropbox الاستديو.*Field\/Arabic/)).toBeVisible();
    await page.getByRole('button', { name: 'فحص إذن الكتابة' }).click();
    await expect(page.getByText(/حساب فريق: إذن الكتابة متاح، ولا يظهر قيد القراءة فقط/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  } finally { await admin.close(); }
});
