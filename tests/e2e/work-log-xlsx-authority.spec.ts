import { readFile } from 'node:fs/promises';
import { expect, test, type APIRequestContext } from '@playwright/test';
import JSZip from 'jszip';
import { stationWall } from '../../src/shared/stationTime';
import { stationsOf } from '../../src/shared/stations';
import { signIn } from './helpers';

const api = '/api/v1/work-log';
const headers = { 'X-NRCS-Client': 'web' };
type Row = { id: string; v: number; d: Record<string, unknown> };

test('manager XLSX matches the applied work-log filters and counts a shared delivery once', async ({ browser }, testInfo) => {
  const manager = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const staff = await signIn(browser, 'journalist@akhbar.tv', { serviceWorkers: 'block' });
  const page = manager.page;
  try {
    const meta = await staff.page.request.get(api + '?metadataOnly=1');
    expect(meta.ok()).toBe(true);
    const { configuration, timeZone, userId } = await meta.json();
    const collections = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const snapshot = await collections();
    const employee = (snapshot.users as Row[]).find(row => row.id === userId)!;
    const stationId = stationsOf(snapshot.settings[0].d).find(station => station.id === 'gaza')!.id;
    const { user: creator } = await (await page.request.get('/api/v1/auth/me')).json();
    const sync = async (request: APIRequestContext, c: 'users' | 'tasks', id: string, d: Record<string, unknown>, baseV?: number) => {
      const response = await request.post('/api/v1/data/sync', { headers,
        data: { ops: [{ c, op: 'upsert', id, baseV, d }] } });
      expect(response.status()).toBe(200);
      const { results } = await response.json() as { results: { ok: boolean; code?: string; message?: string }[] };
      expect(results.map(({ ok, code, message }) => ({ ok, code, message }))).toMatchObject([{ ok: true }]);
    };
    // The seeded journalist has no station. Bind this synthetic fixture to an existing
    // station without editing roles or permissions; an unknown station cannot prove dedup.
    await sync(page.request, 'users', employee.id, { ...employee.d, stationId }, employee.v);
    const { user: stationedEmployee } = await (await staff.page.request.get('/api/v1/auth/me')).json();
    expect(stationedEmployee.stationId).toBe(stationId);
    const departmentId = configuration.departmentId as string;
    const suffix = Date.now().toString(36);
    const token = 'xlsxproof' + suffix;
    const templateId = 'xlsx-' + suffix;
    const id = 'xlsx-task-' + suffix;
    const taskTitle = token + ' تلقائي';
    const linkedTitle = token + ' يدوي مرتبط';
    const excludedTitle = 'عنوان غير مطابق للبحث';
    const foreignTitle = token + ' من محطة أخرى';
    const configured = await page.request.put(api + '/configuration', { headers, data: {
      departmentId, graceDays: 2, templates: [...configuration.templates, { id: templateId, title: 'نموذج تجربة Excel',
        reviewRequired: false, fields: [{ id: 'subject', label: 'العنوان', kind: 'text', required: true },
        { id: 'details', label: 'تفاصيل العمل', kind: 'longText' },
        { id: 'items', label: 'عدد المواد', kind: 'number' }] }],
    } });
    expect(configured.status(), await configured.text()).toBe(200);
    const task = async () => ((await collections()).tasks as Row[]).find(row => row.id === id)!;
    await sync(page.request, 'tasks', id, { id, title: taskTitle, stationId, departmentId,
      creatorId: creator.id, assigneeId: userId, priority: 'NORMAL', status: 'TODO' });
    for (const status of ['IN_PROGRESS', 'IN_REVIEW', 'COMPLETED']) {
      const current = await task();
      const request = status === 'COMPLETED' ? page.request : staff.page.request;
      await sync(request, 'tasks', id, { ...current.d, status, deliveryNote: 'تسليم تجريبي' }, current.v);
    }
    const ended = Date.parse(String((await task()).d.completedAt));
    expect(Number.isFinite(ended)).toBe(true);
    const workDate = stationWall(ended, timeZone).date;

    const saved = await staff.page.request.post(api + '/entries', { headers, data: { workDate, entries: [
      { templateId, source: { kind: 'task', id }, values: { subject: linkedTitle, details: 'مراجعة الصوت والصورة', items: 0 } },
      { templateId, values: { subject: excludedTitle } },
    ] } });
    expect(saved.status(), await saved.text()).toBe(201);

    // A matching record in the same department but a different station is a
    // meaningful negative control; the station filter must remove it even
    // without an employee filter. All records are synthetic in this fixture.
    const foreign = (snapshot.users as Row[]).find(row => row.d.email === 'reporter@akhbar.tv')!;
    const foreignStation = 'beirut';
    await sync(page.request, 'users', foreign.id, {
      ...foreign.d, stationId: foreignStation, departmentId,
    }, foreign.v);
    const foreignSave = await page.request.post(api + '/entries', { headers, data: {
      employeeId: foreign.id, workDate,
      entries: [{ templateId, values: { subject: foreignTitle } }],
    } });
    expect(foreignSave.status(), await foreignSave.text()).toBe(201);

    const stationFilters = { departmentId, stationId, from: workDate, to: workDate, q: token };
    const rowsResponse = await page.request.get(api + '/rows', { params: { ...stationFilters, view: 'reports' } });
    expect(rowsResponse.status(), await rowsResponse.text()).toBe(200);
    const { items } = await rowsResponse.json();
    expect(items).toHaveLength(2);
    const automatic = items.find((row: { title: string }) => row.title === taskTitle);
    expect(automatic).toMatchObject({
      employeeId: userId, stationId, completion: { source: { kind: 'task', id } },
    });
    expect(automatic.completion.id).toEqual(expect.any(String));
    expect(automatic.completion.id.length).toBeGreaterThan(0);
    expect(automatic.key).toBe('automatic:' + automatic.completion.id);
    const repeat = await page.request.get(api + '/rows', { params: { ...stationFilters, view: 'reports' } });
    expect(repeat.status()).toBe(200);
    expect((await repeat.json()).items.map((row: { key: string }) => row.key).sort())
      .toEqual(items.map((row: { key: string }) => row.key).sort());
    expect(items.find((row: { title: string }) => row.title === linkedTitle)).toMatchObject({
      employeeId: userId, stationId, entry: { source: { kind: 'task', id } },
    });
    const otherRows = await page.request.get(api + '/rows', { params: { ...stationFilters, stationId: foreignStation, view: 'reports' } });
    expect(otherRows.status(), await otherRows.text()).toBe(200);
    expect((await otherRows.json()).items.map((row: { title: string }) => row.title)).toEqual([foreignTitle]);
    const crossStation = await page.request.get(api, { params: { ...stationFilters, stationId: foreignStation, includeRows: '0' } });
    expect(crossStation.status()).toBe(200);
    expect((await crossStation.json()).report.totals).toMatchObject({ total: 1, counted: 1 });

    const filters = { ...stationFilters, employeeId: userId };
    const projected = await page.request.get(api, { params: { ...filters, includeRows: '0' } });
    expect(projected.status(), await projected.text()).toBe(200);
    expect((await projected.json()).report.totals).toMatchObject({ total: 2, counted: 1 });

    const stale = await page.request.post(api + '/report/excel', { headers, data: { filters, fieldKeys: ['unknown'] } });
    expect(stale.status()).toBe(400);
    const legacy = await page.request.post(api + '/report/excel', { headers,
      data: { filters: { ...filters, templateId }, columns: [], fields: ['details'] } });
    expect(legacy.status()).toBe(200);
    const legacyBook = await JSZip.loadAsync(await legacy.body());
    const legacyRows = await legacyBook.file('xl/worksheets/sheet2.xml')!.async('string');
    expect(legacyRows).toContain('مراجعة الصوت والصورة');
    expect(legacyRows).not.toContain('عدد المواد');
    await page.goto('/work-log-reports');
    const form = page.getByRole('form', { name: 'تصفية تحليل سجل العمل' });
    await form.getByRole('combobox', { name: 'القسم', exact: true }).selectOption(departmentId);
    // Unlike department, these native selects have no explicit aria-label;
    // the implicit label text also collects the nested option labels.
    const selectApplied = async (placeholder: RegExp, value: string) => {
      const select = form.locator('select').filter({
        has: page.locator('option[value=""]').filter({ hasText: placeholder }),
      });
      await expect(select, 'One report-form filter should match the exact placeholder').toHaveCount(1, { timeout: 5_000 });
      await expect.poll(() => select.locator('option').evaluateAll(
        (options, expected) => options.some(option => (option as HTMLOptionElement).value === expected), value,
      ), { timeout: 5_000, message: 'The report filter must offer the synthetic fixture option' }).toBe(true);
      await select.selectOption({ value }, { timeout: 5_000 });
      await expect(select).toHaveValue(value);
    };
    await selectApplied(/^كل المحطات المتاحة$/, stationId);
    await selectApplied(/^كل الموظفين المتاحين$/, userId);
    await form.getByLabel('من تاريخ', { exact: true }).fill(workDate);
    await form.getByLabel('إلى تاريخ', { exact: true }).fill(workDate);
    await form.getByLabel('بحث تحليل السجل').fill(token);
    await form.getByRole('button', { name: 'عرض التقرير' }).click();
    const results = page.getByRole('region', { name: 'نتائج تقرير سجل العمل' });
    await expect(results).toContainText(token);
    await expect(results.getByText('الإنجازات المحتسبة', { exact: true }).locator('..').locator('dd')).toHaveText(/^[1١]$/);
    await expect(results.getByText(/السجلات المطابقة:/)).toContainText(/[2٢]/);
    expect(await results.evaluate(el => el.scrollWidth <= el.clientWidth && getComputedStyle(el).direction === 'rtl')).toBe(true);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'تصدير Excel', exact: true }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/i);
    const path = await download.path();
    if (!path) throw new Error('Missing actual workbook download');
    const bytes = await readFile(path);
    expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const zip = await JSZip.loadAsync(bytes);
    const summary = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    const detail = await zip.file('xl/worksheets/sheet2.xml')!.async('string');
    const rows = [...summary.matchAll(/<row\b[^>]*>.*?<\/row>/gs)].map(match => match[0]);
    expect(rows.find(row => row.includes('إجمالي السجلات المطابقة'))).toContain('<v>2</v>');
    expect(rows.find(row => row.includes('الإنجازات المحتسبة'))).toContain('<v>1</v>');
    for (const label of ['الفترة من', 'الفترة إلى']) expect(rows.find(row => row.includes(label))).toContain(workDate);
    expect(rows.find(row => row.includes('البحث'))).toContain(token);
    expect(detail).toContain('rightToLeft="1"');
    expect(detail.match(/<row\b/g)).toHaveLength(3); // header plus two records, not two counted deliveries
    expect(detail.split(taskTitle)).toHaveLength(2);
    expect(detail.split('<row ').filter(row => row.includes(linkedTitle))).toHaveLength(1);
    expect(detail).toContain('تفاصيل العمل');
    expect(detail).toContain('مراجعة الصوت والصورة');
    expect(detail).toContain('عدد المواد');
    expect(detail).toContain('<v>0</v>');
    expect(detail).not.toContain(excludedTitle);
    expect(detail).not.toContain(foreignTitle);

    await page.getByRole('button', { name: 'تخصيص ملف Excel' }).click();
    const dialog = page.getByRole('dialog', { name: 'تخصيص ملف Excel' });
    await expect(dialog.getByLabel('تفاصيل العمل', { exact: true })).toBeChecked();
    await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await dialog.screenshot({ path: testInfo.outputPath('excel-fields.png') });
    await dialog.getByRole('button', { name: 'إلغاء تحديد الحقول' }).click();
    await expect(dialog.getByLabel('تفاصيل العمل', { exact: true })).not.toBeChecked();
    await dialog.getByRole('button', { name: 'استعادة الافتراضي' }).click();
    await dialog.getByLabel('تفاصيل العمل', { exact: true }).uncheck();
    const [custom] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'تنزيل التقرير المخصص' }).click()]);
    const customZip = await JSZip.loadAsync(await readFile((await custom.path())!));
    const customRows = await customZip.file('xl/worksheets/sheet2.xml')!.async('string');
    expect(customRows).not.toContain('تفاصيل العمل');
    expect(customRows).not.toContain('مراجعة الصوت والصورة');
    expect(customRows).toContain('عدد المواد');

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(results).toBeVisible();
    const denied = await staff.page.request.post(api + '/report/excel', { headers, data: { filters } });
    const deniedBody = await denied.text();
    expect(denied.status(), deniedBody).toBe(403);
    expect(denied.headers()['content-disposition']).toBeUndefined();
    expect(deniedBody).not.toContain(taskTitle);
  } finally {
    await staff.close();
    await manager.close();
  }
});
