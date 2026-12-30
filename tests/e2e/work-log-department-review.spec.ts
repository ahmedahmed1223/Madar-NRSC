import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { departmentsOf } from '../../src/shared/departments';
import type { User } from '../../src/types';
import { signIn } from './helpers';

const base = '/api/v1/work-log';
const headers = { 'X-NRCS-Client': 'web' };

test('department heads can return and approve achievements only in their own station scope', async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
  const [settings] = collections.settings;
  const departments = [
    { id: 'review-gaza', stationId: 'gaza', name: 'تحرير محطة غزة', head: 'journalist@akhbar.tv', member: 'reporter@akhbar.tv' },
    { id: 'review-beirut', stationId: 'beirut', name: 'تحرير محطة بيروت', head: 'producer@akhbar.tv', member: 'media@akhbar.tv' },
  ];
  const userRow = (email: string): { id: string; v: number; d: User } =>
    collections.users.find((row: { d: User }) => row.d.email === email);
  const scopeOps = departments.flatMap(department => [
    { email: department.head, role: 'JOURNALIST' }, { email: department.member, role: 'REPORTER' },
  ].map(({ email, role }) => {
    const row = userRow(email);
    return { c: 'users', id: row.id, op: 'upsert', baseV: row.v,
      d: { ...row.d, role, stationId: department.stationId, departmentId: department.id } };
  }));
  const scoped = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
    { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: {
      ...settings.d, departments: [...departmentsOf(settings.d), ...departments.map(department => ({
        id: department.id, name: department.name, stationIds: [department.stationId], headUserId: userRow(department.head).id,
      }))],
    } },
    ...scopeOps,
  ] } });
  expect((await scoped.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);

  const [gazaHead, beirutHead, gazaStaff, beirutStaff] = await Promise.all([
    // This context holds the real reconnect response behind page.route. The service
    // worker otherwise handles it before Playwright can pause the request in WebKit.
    signIn(browser, departments[0].head, { viewport: { width: 360, height: 800 }, serviceWorkers: 'block' }),
    signIn(browser, departments[1].head),
    signIn(browser, departments[0].member, { viewport: { width: 390, height: 844 } }),
    signIn(browser, departments[1].member),
  ]);

  try {
    const config = {
      graceDays: 2,
      templates: [{ id: 'station-review', title: 'نموذج اعتماد التحرير', reviewRequired: true, titleFieldId: 'subject',
        fields: [
          { id: 'subject', kind: 'text', required: true, label: 'عنوان المادة' },
          { id: 'result', kind: 'text', required: true, label: 'ملخص الإنجاز' },
        ] }],
    };
    const configure = (head: typeof gazaHead, departmentId: string, titleFieldId: string) =>
      head.page.request.put(base + '/configuration', { headers, data: { ...config, departmentId,
        templates: config.templates.map(template => ({ ...template, titleFieldId })) } });
    expect((await configure(gazaHead, departments[1].id, 'subject')).status()).toBe(403);
    expect((await configure(gazaHead, departments[0].id, 'missing')).status()).toBe(400);
    const gazaConfig = await configure(gazaHead, departments[0].id, 'subject');
    expect(gazaConfig.status(), await gazaConfig.text()).toBe(200);
    const beirutConfig = await configure(beirutHead, departments[1].id, 'subject');
    expect(beirutConfig.status(), await beirutConfig.text()).toBe(200);

    const gazaTitle = 'متابعة التحرير في غزة وتحديث عنوان وملخص التغطية قبل اعتماد المادة للنشرة الرئيسية';
    const beirutTitle = 'متابعة التحرير في بيروت';
    const submit = async (staff: typeof gazaStaff, title: string) => {
      await staff.page.goto('/work-log');
      await staff.page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
      await staff.page.getByLabel('عنوان المادة *', { exact: true }).fill(title);
      await staff.page.getByLabel('ملخص الإنجاز *', { exact: true }).fill('مراجعة النص وتثبيت التفاصيل');
      await staff.page.getByRole('button', { name: 'حفظ الدفعة', exact: true }).click();
      const row = staff.page.getByRole('row').filter({ hasText: title });
      await expect(row.getByText('بانتظار الاعتماد', { exact: true }).filter({ visible: true })).toBeVisible();
      const listed = await staff.page.request.get(base + '/rows', { params: { q: title } });
      return { row, record: (await listed.json()).items[0].entry };
    };
    const [gazaEntry, beirutEntry] = await Promise.all([submit(gazaStaff, gazaTitle), submit(beirutStaff, beirutTitle)]);

    // Changing the setting applies to future submissions and leaves the already submitted title intact.
    expect((await configure(gazaHead, departments[0].id, 'result')).status()).toBe(200);
    for (const [head, own, other] of [[gazaHead, gazaTitle, beirutTitle], [beirutHead, beirutTitle, gazaTitle]] as const) {
      await head.page.goto('/work-log-reports');
      const table = head.page.getByRole('table', { name: 'سجل الإنجازات والأعمال المنجزة' });
      await expect(table.getByRole('row').filter({ hasText: own })).toBeVisible();
      await expect(table.getByRole('row').filter({ hasText: other })).toHaveCount(0);
    }

    const attempt = (actor: typeof gazaHead, entry: typeof gazaEntry.record) => actor.page.request.post(base + '/entries/' + entry.id + '/review',
      { headers, data: { status: 'approved', version: entry.version } });
    expect((await attempt(beirutHead, gazaEntry.record)).status()).toBe(404);
    expect((await attempt(gazaHead, beirutEntry.record)).status()).toBe(404);
    expect((await attempt(gazaStaff, gazaEntry.record)).status()).toBe(404);

    const details = async (head: typeof gazaHead, title: string) => {
      await head.page.getByRole('row').filter({ hasText: title }).getByRole('button', { name: 'مراجعة', exact: true }).click({ timeout: 8_000 });
    };
    const note = 'يرجى إضافة مرجع المصدر';
    await details(gazaHead, gazaTitle);
    const detailTitle = gazaHead.page.getByRole('heading', { name: gazaTitle, exact: true });
    await expect(detailTitle).toBeVisible();
    expect(await detailTitle.evaluate(heading => {
      const range = document.createRange();
      range.selectNodeContents(heading);
      const lines = Array.from(range.getClientRects());
      return lines.length > 1 && lines.every(line => line.left >= 0 && line.right <= window.innerWidth);
    })).toBe(true);
    await expect(gazaHead.page.getByRole('button', { name: 'إرجاع', exact: true })).toBeDisabled();

    const readExcel = async (click: () => Promise<void>) => {
      const [file] = await Promise.all([gazaHead.page.waitForEvent('download', { timeout: 10_000 }), click()]);
      expect(file.suggestedFilename()).toBe('مدار-تقرير-سجل-العمل.xlsx');
      const path = await file.path();
      if (!path) throw new Error('No workbook was downloaded.');
      return JSZip.loadAsync(await readFile(path));
    };
    const baseWorkbook = await readExcel(() => gazaHead.page.getByRole('button', { name: 'تصدير Excel', exact: true }).click());
    const baseDetail = await baseWorkbook.file('xl/worksheets/sheet2.xml')!.async('string');
    expect(baseDetail).toContain(gazaTitle);
    expect(baseDetail).not.toContain(beirutTitle);
    expect(baseDetail).toContain('rightToLeft="1"');
    expect(await baseWorkbook.file('xl/styles.xml')!.async('string')).toContain('FF1E3A8A');
    const filters = gazaHead.page.getByRole('form', { name: 'تصفية تحليل سجل العمل' });
    await filters.getByLabel('القسم', { exact: true }).selectOption(departments[0].id, { timeout: 8_000 });
    await filters.getByLabel('نموذج الإنجاز', { exact: true }).selectOption('station-review', { timeout: 8_000 });
    const chartLink = gazaHead.page.getByRole('link', { name: 'الرسوم البيانية والتقرير' });
    await expect(chartLink).toHaveAttribute('href', '#work-log-analysis');
    await chartLink.click();
    await expect(gazaHead.page.getByRole('region', { name: 'تقرير مخصص لسجل العمل' })).toBeVisible();
    const chart = gazaHead.page.getByRole('figure', { name: /سجلات العمل حسب الحالة/ });
    const reportSearch = filters.getByRole('searchbox', { name: 'بحث تحليل السجل' });
    await reportSearch.fill(beirutTitle);
    await filters.getByRole('button', { name: 'عرض التقرير' }).click();
    await expect(chart.getByText('لا توجد نتائج ضمن عوامل التصفية.')).toBeVisible();
    await reportSearch.fill(gazaTitle);
    await filters.getByRole('button', { name: 'عرض التقرير' }).click();
    const pendingValue = chart.locator('dt').filter({ hasText: 'بانتظار الاعتماد' }).locator('..').locator('dd:not([aria-hidden])');
    await expect(pendingValue).toHaveText(new Intl.NumberFormat('ar').format(1));
    await expect(chart.getByText(beirutTitle, { exact: true })).toHaveCount(0);
    expect(await chart.evaluate(element => {
      const box = element.getBoundingClientRect();
      return getComputedStyle(element).direction === 'rtl' && box.x >= 0 && box.right <= window.innerWidth + 1;
    })).toBe(true);
    await chart.screenshot({ path: testInfo.outputPath('work-log-status-mobile-rtl.png') });
    const pendingUrl = /\/api\/v1\/work-log\?includeRows=0&/;
    await gazaHead.page.context().setOffline(true);
    await expect(chart).toHaveCount(0);
    let releaseReport!: () => void;
    let requestSeen!: () => void;
    const reportGate = new Promise<void>(resolve => { releaseReport = resolve; });
    const reconnectRequest = new Promise<void>(resolve => { requestSeen = resolve; });
    await gazaHead.page.route(pendingUrl, async route => {
      requestSeen();
      await reportGate;
      await route.continue();
    });
    try {
      await gazaHead.page.context().setOffline(false);
      await reconnectRequest;
      await expect(gazaHead.page.getByText('جارٍ تحديث التقرير…', { exact: true })).toBeVisible();
      await expect(chart).toHaveCount(0);
      await expect(gazaHead.page.getByRole('button', { name: 'تصدير Excel', exact: true })).toHaveCount(0);
    } finally {
      releaseReport();
      await gazaHead.page.unrouteAll({ behavior: 'wait' });
    }
    await expect(pendingValue).toHaveText(new Intl.NumberFormat('ar').format(1));
    await expect(reportSearch).toHaveValue(gazaTitle);
    await gazaHead.page.getByRole('button', { name: 'تخصيص ملف Excel' }).click();
    const exporter = gazaHead.page.getByRole('dialog', { name: 'تخصيص ملف Excel' });
    await exporter.getByLabel('المحطة', { exact: true }).uncheck();
    await exporter.getByLabel('ملخص الإنجاز', { exact: true }).check();
    const customWorkbook = await readExcel(() => exporter.getByRole('button', { name: 'تنزيل التقرير المخصص' }).click());
    const customDetail = await customWorkbook.file('xl/worksheets/sheet2.xml')!.async('string');
    expect(customDetail).toContain('مراجعة النص وتثبيت التفاصيل');
    expect(customDetail).not.toContain('>المحطة<');
    expect(customDetail).not.toContain(beirutTitle);
    const deniedExport = await gazaStaff.page.request.post(base + '/report/excel', { headers, data: { filters: {} } });
    expect(deniedExport.status()).toBe(403);

    await gazaHead.page.getByLabel('سبب الإرجاع', { exact: true }).fill(note);
    await gazaHead.page.getByRole('button', { name: 'إرجاع', exact: true }).click();
    await expect(gazaHead.page.getByText('أعيد الإنجاز.', { exact: true })).toBeVisible();
    const returnedValue = chart.locator('dt').filter({ hasText: 'معاد للتعديل' }).locator('..').locator('dd:not([aria-hidden])');
    await expect(returnedValue).toHaveText(new Intl.NumberFormat('ar').format(1));
    await expect(pendingValue).toHaveText(new Intl.NumberFormat('ar').format(0));


    await expect(gazaEntry.row.getByText('معاد للتعديل', { exact: true }).filter({ visible: true })).toBeVisible();
    await gazaEntry.row.getByRole('button', { name: 'تعديل الإنجاز' }).click();
    const editor = gazaStaff.page.getByRole('dialog', { name: 'تعديل الإنجاز' });
    await expect(editor.getByText(note, { exact: false })).toBeVisible();
    await editor.getByLabel('ملخص الإنجاز *', { exact: true }).fill('أُضيف مرجع المصدر إلى سجل التحرير');
    await editor.getByRole('button', { name: 'إعادة الإرسال للاعتماد' }).click();
    await expect(gazaEntry.row.getByText('بانتظار الاعتماد', { exact: true }).filter({ visible: true })).toBeVisible();

    await gazaHead.page.reload();
    await details(gazaHead, gazaTitle);
    await details(beirutHead, beirutTitle);
    await Promise.all([gazaHead, beirutHead].map(async head => {
      await head.page.getByRole('button', { name: 'اعتماد', exact: true }).click();
      await expect(head.page.getByText('اعتمد الإنجاز.', { exact: true })).toBeVisible();
    }));
    for (const [staff, { row }, title] of [[gazaStaff, gazaEntry, gazaTitle], [beirutStaff, beirutEntry, beirutTitle]] as const) {
      await staff.page.reload();
      await staff.page.getByRole('tab', { name: 'الإنجازات السابقة' }).click();
      await expect(row.getByText('معتمد', { exact: true }).filter({ visible: true })).toBeVisible();
      const report = await staff.page.request.get(base + '/mine', { params: { q: title } });
      expect(report.ok()).toBe(true);
      const payload = await report.json();
      expect(JSON.stringify(payload)).toContain(title);
    }
    expect([...gazaHead.errors, ...beirutHead.errors, ...gazaStaff.errors, ...beirutStaff.errors]).toEqual([]);
  } finally {
    await Promise.all([gazaHead, beirutHead, gazaStaff, beirutStaff].map(session => session.close()));
    const current = (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const [currentSettings] = current.settings;
    const restored = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: currentSettings.v, d: {
        ...settings.d,
        departments: departmentsOf(currentSettings.d).map(item => departments.some(department => item.id === department.id)
          ? { ...item, archived: true } : item),
      } },
      ...departments.flatMap(department => [department.head, department.member]).map(email => {
        const original = userRow(email);
        const row = current.users.find((item: { id: string }) => item.id === original.id);
        return { c: 'users', id: row.id, op: 'upsert', baseV: row.v, d: original.d };
      }),
    ] } });
    expect((await restored.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);
    await admin.close();
  }
});
