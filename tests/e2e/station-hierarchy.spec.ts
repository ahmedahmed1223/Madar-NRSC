import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

test('station settings create and move branches and field points with a distinct chart hierarchy', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const branchName = 'فرع اختبار الشجرة';
  const fieldName = 'نقطة اختبار الشجرة';
  try {
    await page.goto('/settings');
    await openSettingsSection(page, 'الهيكل التنظيمي');
    await page.getByRole('button', { name: 'تعديل المحطات والمجموعات', exact: true }).first().click();
    const settings = page.getByRole('form', { name: 'المحطات والتكليفات' });
    const row = (name: string) => settings.locator('[data-station-id]').filter({
      has: page.locator('input[id^="station-name-"][value="' + name + '"]'),
    });
    const parent = (name: string) => row(name).getByRole('combobox', { name: 'المحطة الأم', exact: true });
    const draftName = () => row('').getByRole('textbox', { name: /اسم المحطة/ });
    const save = async () => {
      await settings.getByRole('button', { name: 'حفظ', exact: true }).click();
      await expect(settings.getByRole('status')).toHaveText('حُفظت المحطات والمجموعات وأنواع المهام');
    };
    const persisted = async () => (await (await page.request.get('/api/v1/data')).json()).collections.settings[0].d.stations;

    const addBranch = row('غزة').getByRole('button', { name: 'إضافة فرع إلى غزة' });
    await expect(addBranch).toBeVisible();
    await row('غزة').getByRole('radio', { name: 'المحطة الرئيسية' }).check();
    await expect(parent('غزة')).toBeDisabled();
    await addBranch.click();
    await draftName().fill(branchName);
    await expect(parent(branchName)).toHaveValue('gaza');
    await row(branchName).getByRole('checkbox', { name: 'إسطنبول', exact: true }).check();

    await row(branchName).getByRole('button', { name: 'إضافة نقطة ميدانية إلى ' + branchName }).click();
    await draftName().fill(fieldName);
    await expect(row(fieldName).getByRole('combobox', { name: 'نوع الموقع' })).toHaveValue('field');
    await expect(row(fieldName).getByRole('radio', { name: 'المحطة الرئيسية' })).toBeDisabled();
    await expect(parent(branchName).getByRole('option', { name: fieldName })).toHaveCount(0);
    await expect(parent(branchName).getByRole('option', { name: branchName })).toHaveCount(0);
    await expect(row(fieldName).getByRole('button', { name: /إضافة فرع/ })).toHaveCount(0);
    await save();

    const stations = await persisted();
    const branch = stations.find((station: { name: string }) => station.name === branchName);
    const field = stations.find((station: { name: string }) => station.name === fieldName);
    expect(branch).toMatchObject({ parentStationId: 'gaza', linkedIds: ['istanbul'] });
    expect(field).toMatchObject({ parentStationId: branch.id, kind: 'field' });

    await row(branchName).getByRole('button', { name: 'حذف محطة ' + branchName }).click();
    await expect(settings.getByRole('alert')).toContainText('انقل الفروع والنقاط الميدانية التابعة');
    await parent(branchName).selectOption('beirut');
    await settings.getByRole('button', { name: 'حفظ', exact: true }).click();
    const confirm = page.getByRole('alertdialog', { name: 'تأكيد التغييرات' });
    await expect(confirm).toContainText('بيروت');
    await confirm.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
    await expect(settings.getByRole('status')).toHaveText('حُفظت المحطات والمجموعات وأنواع المهام');
    const moved = await persisted();
    expect(moved.find((station: { id: string }) => station.id === branch.id)).toMatchObject({
      name: branchName, parentStationId: 'beirut', linkedIds: ['istanbul'],
    });
    expect(moved.find((station: { id: string }) => station.id === field.id)).toMatchObject({
      parentStationId: branch.id, kind: 'field',
    });

    await openSettingsSection(page, 'الهيكل التنظيمي');
    await page.getByRole('button', { name: 'خريطة المحطات', exact: true }).click();
    const chart = page.getByRole('region', { name: 'خريطة تعاون المحطات' });
    await expect(chart.getByText(/الخطوط المتصلة.*تبعية/)).toBeVisible();
    await chart.getByRole('button', { name: 'عرض الخريطة' }).click();
    await expect(chart.getByTestId('station-parent-' + branch.id + '-beirut')).toHaveCount(1);
    await chart.getByRole('button', { name: 'عرض قائمة المحطات' }).click();
    await chart.getByRole('button', { name: new RegExp(fieldName) }).click();
    await expect(chart.getByRole('region', { name: 'تفاصيل محطة ' + fieldName })).toContainText('المحطة الأم: ' + branchName);
    await chart.getByRole('button', { name: 'تعديل المحطة في الخريطة' }).click();
    const edit = chart.getByRole('form', { name: 'تحرير المحطة في الخريطة' });
    const chartParent = edit.getByRole('combobox', { name: 'المحطة الأم' });
    await expect(chartParent).toHaveValue(branch.id);
    await chartParent.selectOption('gaza');
    await edit.getByRole('button', { name: 'حفظ المحطة' }).click();
    const stationReview = page.getByRole('alertdialog', { name: 'تأكيد التغييرات' });
    await expect(stationReview).toContainText('غزة');
    await stationReview.getByRole('button', { name: 'تأكيد التغييرات' }).click();
    await expect(edit).toHaveCount(0);
    const edited = await persisted();
    expect(edited.find((station: { id: string }) => station.id === field.id)).toMatchObject({
      parentStationId: 'gaza', kind: 'field',
    });

    await page.goto('/reports');
    const stationFilter = page.getByLabel('المحطة', { exact: true });
    const branchReport = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/v1/reports/news' && url.searchParams.get('station') === 'subtree:beirut';
    });
    await stationFilter.selectOption({ label: 'بيروت وتوابعها' });
    expect((await branchReport).ok()).toBe(true);
    await expect(stationFilter).toHaveValue('subtree:beirut');
  } finally {
    await close();
  }
});

test('a branch manager sees its own subtree and explicit cooperation while an administrator sees all stations', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const stations = [
    { id: 'gaza', name: 'غزة', isMain: true },
    { id: 'beirut', name: 'بيروت', linkedIds: ['tripoli-test'] },
    { id: 'istanbul', name: 'إسطنبول', linkedIds: [] },
    { id: 'tripoli-test', name: 'طرابلس', linkedIds: [] },
    { id: 'beirut-field-test', name: 'ميدان بيروت', kind: 'field', parentStationId: 'beirut' },
    { id: 'tripoli-field-test', name: 'ميدان طرابلس', kind: 'field', parentStationId: 'tripoli-test' },
  ];
  type Row = { id: string; v: number; d: Record<string, unknown> };
  const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
  const settings: Row = collections.settings[0];
  const profile = (collections.users as Row[]).find(row => row.d.email === 'editor@akhbar.tv')!;
  const response = await admin.page.request.post('/api/v1/data/sync', {
    headers: { 'X-NRCS-Client': 'web' },
    data: { ops: [
      { c: 'settings', op: 'upsert', id: settings.id, baseV: settings.v, d: { ...settings.d, stations } },
      { c: 'users', op: 'upsert', id: profile.id, baseV: profile.v, d: { ...profile.d, role: 'STATION_MANAGER', customRoleId: undefined, stationId: 'beirut' } },
    ] },
  });
  expect((await response.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true]);
  const manager = await signIn(browser, 'editor@akhbar.tv');
  try {
    await manager.page.goto('/workload');
    const reportTab = manager.page.getByRole('button', { name: 'الأعباء والأداء', exact: true });
    if (await reportTab.isVisible()) await reportTab.click();
    const scope = manager.page.getByRole('combobox', { name: 'المحطة', exact: true });
    await expect(scope.getByRole('option', { name: 'محطاتي', exact: true })).toHaveCount(1);
    for (const allowed of ['غزة', 'بيروت', 'ميدان بيروت', 'طرابلس', 'بيروت وتوابعها']) {
      await expect(scope.getByRole('option', { name: allowed, exact: true })).toHaveCount(1);
    }
    await expect(scope.getByRole('option', { name: 'إسطنبول', exact: true })).toHaveCount(0);
    await expect(scope.getByRole('option', { name: 'ميدان طرابلس', exact: true })).toHaveCount(0);

    await admin.page.goto('/workload');
    const unrestricted = admin.page.getByRole('combobox', { name: 'المحطة', exact: true });
    await expect(unrestricted.getByRole('option', { name: 'كل المحطات', exact: true })).toHaveCount(1);
    await expect(unrestricted.getByRole('option', { name: 'إسطنبول', exact: true })).toHaveCount(1);
    await expect(unrestricted.getByRole('option', { name: 'ميدان طرابلس', exact: true })).toHaveCount(1);
  } finally {
    await manager.page.context().close();
    await admin.page.context().close();
  }
});
