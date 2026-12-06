import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { stationsOf } from '../../src/shared/stations';
import { openNav, openSettingsSection, signIn } from './helpers';

test('station actions in the map preview and cancel changes before committing them', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const { page } = admin;
  const readSettings = async () => (await (await page.request.get('/api/v1/data')).json()).collections.settings[0];
  const original = await readSettings();
  const first = { id: 'chart-test-first', name: 'فرع التجربة الأول', parentStationId: 'gaza' };
  const second = { id: 'chart-test-second', name: 'فرع التجربة الثاني', parentStationId: 'gaza' };
  const update = async (row: typeof original, data: typeof original.d) => {
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: [{ c: 'settings', id: row.id, op: 'upsert', baseV: row.v, d: data }],
    } });
    expect((await response.json()).results[0].ok).toBe(true);
  };
  try {
    await update(original, { ...original.d, stations: [...stationsOf(original.d), first, second] });
    await page.reload();
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الهيكل التنظيمي');
    await page.getByRole('button', { name: 'خريطة المحطات', exact: true }).click();
    const map = page.getByRole('region', { name: 'خريطة تعاون المحطات' });
    await map.getByRole('button', { name: 'عرض قائمة المحطات' }).click();
    const list = map.getByRole('list', { name: 'قائمة المحطات وروابطها' });
    const firstNode = list.getByRole('button', { name: new RegExp(first.name) });
    await firstNode.click();
    const details = map.getByRole('region', { name: 'تفاصيل محطة ' + first.name });
    const order = async () => (await readSettings()).d.stations.filter((item: { id: string }) => item.id.startsWith('chart-test-')).map((item: { id: string }) => item.id);
    await details.getByRole('button', { name: 'تأخير المحطة' }).click();
    await expect(list.getByRole('button', { name: /فرع التجربة/ }).first()).toContainText(second.name);
    expect(await order()).toEqual([first.id, second.id]);
    await map.getByRole('button', { name: 'إلغاء ترتيب المحطات' }).click();
    await expect(list.getByRole('button', { name: /فرع التجربة/ }).first()).toContainText(first.name);
    await details.getByRole('button', { name: 'تأخير المحطة' }).click();
    await map.getByRole('button', { name: 'حفظ ترتيب المحطات' }).click();
    await page.getByRole('alertdialog', { name: 'تأكيد التغييرات' }).getByRole('button', { name: 'تأكيد التغييرات' }).click();
    await expect.poll(order).toEqual([second.id, first.id]);
    await details.getByRole('button', { name: 'نقل المحطة' }).click();
    const editor = map.getByRole('form', { name: 'تحرير المحطة في الخريطة' });
    const parent = editor.getByRole('combobox', { name: 'المحطة الأم', exact: true });
    await expect(parent).toBeVisible();
    await parent.selectOption('beirut');
    await editor.getByRole('button', { name: 'حفظ المحطة' }).click();
    const review = page.getByRole('alertdialog', { name: 'تأكيد التغييرات' });
    await expect(review).toContainText('بيروت');
    await review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await editor.getByRole('button', { name: 'إلغاء تعديل المحطة' }).click();
    await expect(details).toContainText('المحطة الأم: غزة');
    await details.getByRole('button', { name: 'نقل المحطة' }).click();
    await parent.selectOption('beirut');
    await editor.getByRole('button', { name: 'حفظ المحطة' }).click();
    await review.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
    await expect(details).toContainText('المحطة الأم: بيروت');
    await details.getByRole('button', { name: 'حذف المحطة' }).click();
    const removal = page.getByRole('dialog', { name: 'حذف محطة ' + first.name });
    await expect(removal).toContainText('لا زملاء ولا مهام مفتوحة');
    await removal.getByRole('button', { name: 'تراجع' }).click();
    await expect(firstNode).toBeVisible();
    await details.getByRole('button', { name: 'حذف المحطة' }).click();
    await removal.getByRole('button', { name: 'حذف المحطة', exact: true }).click();
    await expect(firstNode).toHaveCount(0);
    await expect.poll(order).toEqual([second.id]);
    expect(admin.errors).toEqual([]);
  } finally {
    const latest = await readSettings();
    await update(latest, original.d);
    await admin.close();
  }
});

test('department chart reviews ordering and deletion and can discard the draft', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const { page } = admin;
  const readSettings = async () => (await (await page.request.get('/api/v1/data')).json()).collections.settings[0];
  const original = await readSettings();
  const first = { id: 'chart-dept-first', name: 'قسم التجربة الأول' };
  const second = { id: 'chart-dept-second', name: 'قسم التجربة الثاني' };
  const update = async (data: typeof original.d) => {
    const row = await readSettings();
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: [{ c: 'settings', id: row.id, op: 'upsert', baseV: row.v, d: data }],
    } });
    expect((await response.json()).results[0].ok).toBe(true);
  };
  try {
    await update({ ...original.d, departments: [...departmentsOf(original.d), first, second] });
    await page.reload();
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الهيكل التنظيمي');
    await page.getByRole('button', { name: 'مخطط الأقسام', exact: true }).click();
    const chart = page.getByRole('region', { name: 'مخطط الأقسام' });
    const form = page.getByRole('form', { name: 'الأقسام الإدارية' });
    const items = chart.getByRole('button', { name: /^قسم التجربة/ });
    const save = form.getByRole('button', { name: 'حفظ الأقسام' });
    const review = page.getByRole('alertdialog', { name: 'تأكيد التغييرات' });
    const order = async () => (await readSettings()).d.departments.filter((item: { id: string }) => item.id.startsWith('chart-dept-')).map((item: { id: string }) => item.id);
    await items.first().click();
    await chart.getByRole('button', { name: 'تأخير القسم', exact: true }).click();
    await expect(items.first()).toContainText(second.name);
    await save.click();
    await expect(review).toContainText('ترتيب');
    await review.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
    await expect.poll(order).toEqual([second.id, first.id]);
    await expect(form.getByText('حُفظت الأقسام الإدارية')).toBeVisible();

    await items.last().click();
    await chart.getByRole('button', { name: 'حذف القسم المحدد' }).click();
    await save.click();
    await expect(review).toContainText(first.name);
    await review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(await order()).toEqual([second.id, first.id]);
    await form.getByRole('button', { name: 'إلغاء التعديلات' }).click();
    await expect(items).toHaveCount(2);

    await items.last().click();
    await chart.getByRole('button', { name: 'حذف القسم المحدد' }).click();
    await save.click();
    await expect(review).toContainText(first.name);
    await review.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
    await expect.poll(order).toEqual([second.id]);
    await expect(items).toHaveCount(1);
    expect(admin.errors).toEqual([]);
  } finally {
    await update(original.d);
    await admin.close();
  }
});
