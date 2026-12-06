import { expect, test } from '@playwright/test';
import { stationsOf } from '../../src/shared/stations';
import { openNav, openSettingsSection, signIn } from './helpers';

test('administrator builds a hierarchy, distinguishes local desks and moves a branch', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const { page } = admin;
  const added = new Set<string>();
  const pointId = 'department-chart-field';
  const pointName = 'ميدان التغطية';
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const settings = collections.settings[0];
    const seeded = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: [{ c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d,
        stations: [...stationsOf(settings.d), { id: pointId, name: pointName, kind: 'field', parentStationId: 'istanbul' }],
      } }],
    } });
    expect((await seeded.json()).results[0].ok).toBe(true);
    await page.reload();
    await page.setViewportSize({ width: 1536, height: 900 });
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الهيكل التنظيمي');
    await page.getByRole('group', { name: 'طرق عرض الهيكل التنظيمي' }).getByRole('button', { name: 'مخطط الأقسام', exact: true }).click();
    await expect(page.getByRole('region', { name: 'مخطط الأقسام' }).getByText('غرفة التحرير', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'تحرير مخطط الأقسام' }).click();
    const form = page.getByRole('form', { name: 'الأقسام الإدارية' });
    const chart = form.getByRole('region', { name: 'مخطط الأقسام' });
    const name = form.getByLabel('اسم القسم', { exact: true });
    const root = 'شبكة التنسيق';
    const destination = 'وحدة الاتصال';
    const desk = 'مكتب التغطية المحلية';
    await chart.getByRole('button', { name: 'إضافة قسم رئيسي' }).click();
    await name.fill(destination);
    const destinationId = (await name.getAttribute('id'))!.replace('dept-name-', '');
    added.add(destinationId);
    await chart.getByRole('button', { name: 'إضافة قسم رئيسي' }).click();
    await name.fill(root);
    const rootId = (await name.getAttribute('id'))!.replace('dept-name-', '');
    added.add(rootId);
    const deskIds: string[] = [];
    for (const [station, head] of [['غزة', 'usr-2'], ['بيروت', 'usr-2']]) {
      await chart.getByRole('button', { name: new RegExp(root) }).click();
      await chart.getByRole('button', { name: 'إضافة قسم تابع' }).click();
      await name.fill(desk);
      const id = (await name.getAttribute('id'))!.replace('dept-name-', '');
      deskIds.push(id);
      added.add(id);
      await expect(form.getByLabel('يتبع إداريًا')).toHaveValue('department:' + rootId);
      await form.getByLabel('رئيس القسم').selectOption(head);
      const scope = form.getByRole('group', { name: 'محطات قسم ' + desk });
      for (const other of ['غزة', 'بيروت', 'إسطنبول', pointName].filter(value => value !== station)) {
        await scope.getByRole('checkbox', { name: other, exact: true }).uncheck();
      }
    }
    await form.getByRole('button', { name: 'حفظ الأقسام' }).click();
    await expect(form.getByText('حُفظت الأقسام الإدارية')).toBeVisible();
    await page.reload();
    const branches = chart.getByRole('list', { name: 'فروع ' + root });
    await expect(branches.getByRole('button', { name: new RegExp(desk) })).toHaveCount(2);
    const gaza = new RegExp(desk + '.*غزة');
    const beirut = new RegExp(desk + '.*بيروت');
    const connection = (parentId: string, childId: string) => chart.getByTestId(`department-link-${parentId}-${childId}`);
    await expect(connection(rootId, deskIds[0])).toBeVisible();
    await expect(connection(rootId, deskIds[1])).toBeVisible();
    await branches.getByRole('button', { name: gaza }).click();
    await expect(form.getByLabel('رئيس القسم')).toHaveValue('usr-2');
    await chart.getByRole('button', { name: 'نقل القسم المحدد' }).click();
    await expect(chart.getByRole('status')).toContainText('غزة');
    await expect(branches.getByRole('button', { name: gaza })).toBeDisabled();
    await chart.getByRole('button', { name: new RegExp(destination) }).click();
    await expect(branches.getByRole('button', { name: gaza })).toHaveCount(0);
    await expect(connection(rootId, deskIds[0])).toHaveCount(0);
    await expect(connection(destinationId, deskIds[0])).toBeVisible();
    await expect(form.getByLabel('يتبع إداريًا')).toHaveValue('department:' + destinationId);
    const inspector = form.getByRole('list', { name: 'محرر القسم المحدد' });
    const [desktopChart, desktopInspector] = await Promise.all([chart.boundingBox(), inspector.boundingBox()]);
    expect(desktopChart!.x).toBeGreaterThan(desktopInspector!.x);
    expect(Math.abs(desktopChart!.y - desktopInspector!.y)).toBeLessThan(2);
    await page.setViewportSize({ width: 375, height: 812 });
    await branches.getByRole('button', { name: beirut }).click();
    await expect(name).toBeFocused();
    await expect(form.getByLabel('رئيس القسم')).toHaveValue('usr-2');
    await expect(form.getByLabel('يتبع إداريًا')).toHaveValue('department:' + rootId);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const viewport = chart.getByRole('group', { name: 'التسلسل الإداري للأقسام' });
    expect(await viewport.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    const [mobileChart, mobileInspector] = await Promise.all([chart.boundingBox(), inspector.boundingBox()]);
    expect(mobileInspector!.y).toBeGreaterThan(mobileChart!.y + mobileChart!.height);
    await form.getByRole('button', { name: 'حفظ الأقسام' }).click();
    const confirmation = page.getByRole('alertdialog', { name: 'تأكيد التغييرات' });
    await expect(confirmation).toContainText(destination);
    await confirmation.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
    await expect(form.getByText('حُفظت الأقسام الإدارية')).toBeVisible();
    await page.reload();
    await expect(branches.getByRole('button', { name: beirut })).toBeVisible();
    await expect(branches.getByRole('button', { name: gaza })).toHaveCount(0);
    await expect(connection(destinationId, deskIds[0])).toBeVisible();
    await chart.getByRole('button', { name: gaza }).click();
    const placement = form.getByLabel('يتبع إداريًا');
    const stationOption = placement.getByRole('option', { name: 'محطة إسطنبول', exact: true });
    const stationValue = (await stationOption.getAttribute('value'))!;
    await placement.selectOption(stationValue);
    await expect(connection(destinationId, deskIds[0])).toHaveCount(0);
    await form.getByRole('button', { name: 'حفظ الأقسام' }).click();
    await expect(confirmation).toContainText('إسطنبول');
    await confirmation.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
    await expect(form.getByText('حُفظت الأقسام الإدارية')).toBeVisible();
    await page.reload();
    await expect(connection(destinationId, deskIds[0])).toHaveCount(0);
    await chart.getByRole('button', { name: new RegExp(desk + '.*إسطنبول') }).click();
    await expect(placement).toHaveValue(stationValue);
    await expect(chart.getByRole('button', { name: new RegExp(desk + '.*يتبع محطة إسطنبول') })).toBeVisible();
    await placement.selectOption({ label: 'نقطة ميدانية ' + pointName + ' · محطة إسطنبول' });
    await form.getByRole('button', { name: 'حفظ الأقسام' }).click();
    await expect(confirmation).toContainText(pointName);
    await confirmation.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
    await expect(form.getByText('حُفظت الأقسام الإدارية')).toBeVisible();
    await page.reload();
    await chart.getByRole('button', { name: new RegExp(desk + '.*' + pointName) }).click();
    await expect(placement).toHaveValue('station:' + pointId);
    await expect(chart.getByRole('button', { name: new RegExp(desk + '.*يتبع نقطة ميدانية ' + pointName + ' · محطة إسطنبول') })).toBeVisible();
    await expect(branches.getByRole('button', { name: new RegExp(desk + '.*النطاق: محطة بيروت') })).toBeVisible();
    await chart.getByRole('button', { name: new RegExp(destination) }).click();
    await expect(placement.getByRole('option', { name: desk + ' — محطة بيروت', exact: true })).toHaveAttribute('value', 'department:' + deskIds[1]);
    await expect(placement.getByRole('option', { name: desk + ' — نقطة ميدانية ' + pointName + ' · محطة إسطنبول', exact: true })).toHaveAttribute('value', 'department:' + deskIds[0]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(admin.errors).toEqual([]);
  } finally {
    try {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      const row = collections.settings[0];
      const departments = row.d.departments?.filter((d: { id: string }) => !added.has(d.id));
      const stations = stationsOf(row.d);
      const keptStations = stations.filter(station => station.id !== pointId);
      if (departments?.length !== row.d.departments?.length || keptStations.length !== stations.length) {
        const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' },
          data: { ops: [{ c: 'settings', id: row.id, op: 'upsert', baseV: row.v, d: { ...row.d, departments, stations: keptStations } }] } });
        expect((await response.json()).results[0].ok).toBe(true);
      }
    } finally { await admin.close(); }
  }
});
