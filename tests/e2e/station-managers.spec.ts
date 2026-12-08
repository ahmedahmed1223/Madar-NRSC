import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

test('each exact station, branch and field point can show multiple managers without inheriting assignments', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv');
  const { page } = session;
  type Row = { id: string; v: number; d: Record<string, unknown> };
  const headers = { 'X-NRCS-Client': 'web' };
  const { collections } = await (await page.request.get('/api/v1/data')).json();
  const settings: Row = collections.settings[0];
  const stations = [
    { id: 'gaza', name: 'غزة', isMain: true },
    { id: 'beirut', name: 'بيروت', parentStationId: 'gaza', linkedIds: [] },
    { id: 'istanbul', name: 'إسطنبول', linkedIds: [] },
    { id: 'unassigned-test', name: 'موقع بلا إدارة', linkedIds: [] },
    { id: 'field-leads-test', name: 'نقطة الاختبار', kind: 'field', parentStationId: 'beirut', linkedIds: [] },
  ];
  const seeded = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [
    { c: 'settings', op: 'upsert', id: settings.id, baseV: settings.v, d: { ...settings.d, stations } },
  ] } });
  expect((await seeded.json()).results).toEqual([expect.objectContaining({ ok: true })]);
  const people = [
    ['مدير ميداني أول', 'field-leads-test', 'STATION_MANAGER'],
    ['مدير ميداني ثان', 'field-leads-test', 'STATION_MANAGER'],
    ['مدير الفرع الأول', 'beirut', 'STATION_MANAGER'],
    ['مدير الفرع الثاني', 'beirut', 'STATION_MANAGER'],
    ['مدير المركز الأول', 'gaza', 'MAIN_STATION_MANAGER'],
    ['مدير المركز الثاني', 'gaza', 'MAIN_STATION_MANAGER'],
    ['مدير المحطة الأول', 'istanbul', 'STATION_MANAGER'],
    ['مدير المحطة الثاني', 'istanbul', 'STATION_MANAGER'],
    ['مدير عام مكلف', 'istanbul', 'GENERAL_MANAGER', ['field-leads-test']],
    ['مدير عام مركزي', 'istanbul', 'GENERAL_MANAGER'],
    ['موظف بالنقطة', 'field-leads-test', 'JOURNALIST'],
    ['مدير موقوف بالنقطة', 'field-leads-test', 'STATION_MANAGER', [], false],
  ] as const;
  try {
    for (const [index, [fullName, stationId, role, managedStationIds, isActive]] of people.entries()) {
      const response = await page.request.post('/api/v1/users', { headers, data: {
        password: 'FixtureStationLead!318', user: { fullName, stationId, role, managedStationIds, isActive, email: `lead-fixture-${index}@example.test` },
      } });
      expect(response.status(), JSON.stringify(await response.json())).toBe(201);
    }
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/settings');
      await openSettingsSection(page, 'الهيكل التنظيمي');
      await page.getByRole('button', { name: 'تعديل المحطات والمجموعات', exact: true }).first().click();
      const form = page.getByRole('form', { name: 'المحطات والتكليفات' });
      const leads = (station: string) => form.locator(`[data-station-id="${station}"]`).getByRole('group', { name: 'مسؤولو الموقع' });
      const field = leads('field-leads-test');
      await expect(field).toContainText('مدير ميداني أول');
      await expect(field).toContainText('مدير ميداني ثان');
      await expect(field.getByRole('list', { name: 'تكليف الإدارة العامة لهذا الموقع' })).toContainText('مدير عام مكلف');
      for (const absent of ['مدير الفرع الأول', 'مدير المركز الأول', 'مدير عام مركزي', 'موظف بالنقطة', 'مدير موقوف بالنقطة']) await expect(field).not.toContainText(absent);
      await expect(leads('beirut')).toContainText('مدير الفرع الأول');
      await expect(leads('beirut')).toContainText('مدير الفرع الثاني');
      await expect(leads('beirut')).not.toContainText('مدير ميداني أول');
      await expect(leads('gaza')).toContainText('مدير المركز الأول');
      await expect(leads('gaza')).toContainText('مدير المركز الثاني');
      await expect(leads('gaza')).not.toContainText('مدير الفرع الأول');
      await expect(leads('istanbul')).toContainText('مدير المحطة الأول');
      await expect(leads('istanbul')).toContainText('مدير المحطة الثاني');
      await expect(leads('unassigned-test')).toContainText('لا يوجد مدير موقع معيّن.');
      await expect(field.getByRole('link', { name: 'فتح إدارة الحسابات' })).toHaveAttribute('href', '/users');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    }
    const accountLink = page.locator('[data-station-id="field-leads-test"]').getByRole('link', { name: 'فتح إدارة الحسابات' });
    await accountLink.click();
    await expect(page).toHaveURL(/\/users$/);
    await expect(page.getByRole('main').getByRole('heading', { name: 'المستخدمون والصلاحيات' })).toBeVisible();
    expect(session.errors).toEqual([]);
  } finally {
    await session.close();
  }
});
