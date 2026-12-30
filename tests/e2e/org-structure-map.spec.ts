import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

const H = { 'X-NRCS-Client': 'web' };

test('administrator explores station cooperation and switches organizational views on phone and dark mode', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const { page } = admin;
  const before = await (await page.request.get('/api/v1/data')).json();
  const original = before.collections.settings[0];
  try {
    const stations = [
      { id: 'gaza', name: 'غزة', isMain: true, linkedIds: [] },
      { id: 'beirut', name: 'بيروت', linkedIds: ['istanbul'] },
      { id: 'istanbul', name: 'إسطنبول', linkedIds: [] },
    ];
    const saved = await page.request.post('/api/v1/data/sync', { headers: H, data: { ops: [{
      c: 'settings', id: original.id, op: 'upsert', baseV: original.v,
      d: { ...original.d, stations, stationGroups: [{ id: 'north', name: 'منطقة الشمال', stationIds: ['beirut', 'istanbul'] }] },
    }] } });
    expect((await saved.json()).results[0].ok).toBe(true);

    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الهيكل التنظيمي');
    const views = page.getByRole('group', { name: 'طرق عرض الهيكل التنظيمي' });
    await views.getByRole('button', { name: 'خريطة المحطات', exact: true }).click();
    const map = page.getByRole('region', { name: 'خريطة تعاون المحطات' });
    await expect(map).toBeVisible();
    const mainNode = map.getByRole('button', { name: /غزة/ });
    await expect(mainNode).toHaveAttribute('data-node-shape', 'main-station');
    const mainBox = await mainNode.boundingBox();
    const branchBox = await map.getByRole('button', { name: /إسطنبول/ }).boundingBox();
    expect(mainBox!.x).toBeGreaterThan(branchBox!.x);
    const link = map.getByTestId('station-link-beirut-istanbul');
    await expect(link).toHaveCount(1);
    expect(await link.evaluate((element: SVGLineElement) => element.getBBox().width)).toBeGreaterThan(0);
    const beirut = map.getByRole('button', { name: /بيروت/ });
    await beirut.focus();
    await beirut.press('Enter');
    await expect(beirut).toHaveAttribute('aria-pressed', 'true');
    const details = page.getByRole('region', { name: 'تفاصيل محطة بيروت' });
    await expect(details).toContainText('منطقة الشمال');
    await expect(details).toContainText('تتابع وتكلّف');
    await expect(details).toContainText('إسطنبول');
    await details.getByRole('button', { name: 'تعديل المحطة في الخريطة' }).click();
    const editor = map.getByRole('form', { name: 'تحرير المحطة في الخريطة' });
    await editor.getByLabel('اسم المحطة').fill('بيروت التحرير');
    await editor.getByRole('button', { name: 'حفظ المحطة', exact: true }).click();
    const rename = page.getByRole('alertdialog', { name: 'تأكيد التغييرات' });
    await expect(rename).toContainText('بيروت التحرير');
    await rename.getByRole('button', { name: 'تأكيد التغييرات' }).click();
    // The map updates optimistically; closing the editor requires server acknowledgement.
    await expect(editor).toHaveCount(0);
    await expect(map.getByRole('button', { name: /بيروت التحرير/ })).toBeVisible();
    const edited = await (await page.request.get('/api/v1/data')).json();
    expect(edited.collections.settings[0].d.stations.find((station: { id: string }) => station.id === 'beirut').name).toBe('بيروت التحرير');

    await map.getByRole('button', { name: 'عرض قائمة المحطات', exact: true }).click();
    const list = page.getByRole('list', { name: 'قائمة المحطات وروابطها' });
    await expect(list).toBeVisible();
    await list.getByRole('button', { name: /إسطنبول/ }).click();
    await expect(page.getByRole('region', { name: 'تفاصيل محطة إسطنبول' })).toContainText('بيروت');

    await views.getByRole('button', { name: 'مخطط الأقسام', exact: true }).click();
    const departmentMap = page.getByRole('region', { name: 'مخطط الأقسام' });
    await expect(departmentMap).toBeVisible();
    await expect(departmentMap.getByRole('button', { name: /إضافة قسم/ }).first()).toBeVisible();
    const search = page.getByRole('searchbox', { name: 'بحث في الأقسام' });
    await search.fill('قسم غير موجود للاختبار');
    await expect(page.getByText(/^0 من .*قسمًا/)).toBeVisible();
    await expect(departmentMap.getByRole('button', { name: /غرفة التحرير/ })).toHaveCount(0);
    await search.clear();
    await page.getByRole('combobox', { name: 'تصفية الأقسام حسب المحطة' }).selectOption('beirut');
    await views.getByRole('button', { name: 'مصفوفة الأقسام والمحطات', exact: true }).click();
    const matrix = page.getByRole('table');
    await expect(matrix).toBeVisible();
    await page.getByRole('combobox', { name: 'المحطات في المصفوفة' }).selectOption('beirut');
    await expect(matrix.getByRole('columnheader', { name: 'بيروت التحرير' })).toBeVisible();
    await expect(matrix.getByRole('columnheader', { name: 'إسطنبول' })).toHaveCount(0);

    await views.getByRole('button', { name: 'خريطة المحطات', exact: true }).click();
    await page.setViewportSize({ width: 375, height: 812 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator('#workspace-account-button').click();
    await page.getByRole('button', { name: /المظهر:/ }).first().click();
    await page.getByRole('menuitemradio', { name: /^ليلي/ }).click();
    await expect(map).toBeVisible();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await map.screenshot({ path: 'test-results/org-structure-mobile-dark.png', animations: 'disabled' });
    expect(admin.errors).toEqual([]);
  } finally {
    const latest = (await (await page.request.get('/api/v1/data')).json()).collections.settings[0];
    await page.request.post('/api/v1/data/sync', { headers: H, data: { ops: [{
      c: 'settings', id: latest.id, op: 'upsert', baseV: latest.v,
      d: { ...latest.d, stations: original.d.stations, stationGroups: original.d.stationGroups },
    }] } });
    await admin.close();
  }
});
