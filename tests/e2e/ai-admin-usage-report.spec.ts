import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import { AI_USAGE_CSV_ENDPOINT, AI_USAGE_EXPORT_PERMISSION, AI_USAGE_REPORT_ENDPOINT, AI_USAGE_REPORT_PERMISSION, type AiAdminUsageReport } from '../../src/shared/aiAdminUsageReport';
import { DEFAULT_ROLE_DEFINITIONS } from '../../src/shared/rbac';
import { openNav, signIn } from './helpers';

const title = 'استخدام المساعد';
const endpoint = AI_USAGE_REPORT_ENDPOINT;

test('shows exact scoped amounts and missing data on desktop and phone and clears totals on denial', async ({ browser }, info) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let delegated: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const roleId = 'usage-report-browser-role';
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const reader = collections.users.find((row: { id: string }) => row.id === 'usr-4');
    const role = { ...DEFAULT_ROLE_DEFINITIONS[0], id: roleId, roleCode: 'USAGE_REPORT_READER', isSystemRole: false,
      screens: ['reports'], permissions: [AI_USAGE_REPORT_PERMISSION] };
    const result = await admin.page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'roles', id: roleId, op: 'upsert', d: role },
      { c: 'users', id: reader.id, op: 'upsert', baseV: reader.v, d: {
        ...reader.d, stationId: 'gaza', departmentId: 'newsroom', customRoleId: roleId,
      } },
    ] } });
    expect((await result.json()).results).toMatchObject([{ ok: true }, { ok: true }]);
    delegated = await signIn(browser, reader.d.email, { bypassCSP: true, serviceWorkers: 'block' });
    const { page, errors } = delegated;
    expect((await page.request.get('/api/v1/admin/runtime')).status()).toBe(403);
    expect((await page.request.get('/api/v1/reports/news')).status()).toBe(403);
    const legacyReads: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (['/api/v1/admin/runtime', '/api/v1/reports/news'].includes(path)) legacyReads.push(path);
    });
    let denied = false;
    let clockMeasured = true;
    let requests = 0;
    const totals = {
      requests: 2, attempts: 3, outcomes: { success: 1, failure: 1, unknown: 1 },
      latency: { measured: 2, unmeasured: 1, p50Ms: 75, p95Ms: 1200 },
      classifications: { classified: 2, unclassified: 1, counts: {
        completed: 0, 'valid-empty': 1, 'rate-limited': 1, 'upstream-timeout': 0,
        'provider-failure': 0, 'provider-invalid': 0, 'delivery-unknown': 0,
      } },
      tokens: { input: { sum: '20', known: 1, unknown: 2 }, output: { sum: null, known: 0, unknown: 3 },
        total: { sum: null, known: 0, unknown: 3 } },
      cost: { unknown: 1, byCurrency: [
        { currency: 'EUR', actual: { amount: null, attempts: 0 }, estimated: { amount: '0.000000000017', attempts: 1 } },
        { currency: 'USD', actual: { amount: '0', attempts: 1 }, estimated: { amount: null, attempts: 0 } },
      ] },
    };
    const report: AiAdminUsageReport = {
      coverage: 'recorded-attempts-only', scope: { stationName: 'غزة', departmentName: 'غرفة التحرير' },
      from: '2026-12-08', until: '2026-12-10', totals, reservations: 1, providers: [{ provider: 'openai', totals }],
    };
    const availability = await page.request.get(endpoint + '/availability');
    if (process.env.AI_ADMIN_USAGE_REPORT_ENABLED === 'true' && process.env.AI_PERSONAL_USAGE_SUMMARY_ENABLED === 'true') {
      expect(availability.status()).toBe(200);
      expect((await page.request.get(endpoint + '?from=2026-12-08&until=2026-12-10')).status()).toBe(200);
    } else {
      expect(availability.status()).toBe(200);
      expect(await availability.json()).toEqual({ success: true, data: { available: false } });
      await page.route('**' + endpoint + '/availability', route => route.fulfill({ json: { data: { available: true } } }));
    }
    await page.route(url => url.pathname === endpoint, async route => {
      requests++;
      expect(Object.fromEntries(new URL(route.request().url()).searchParams)).toEqual({
        from: report.from, until: report.until,
      });
      await (denied ? route.fulfill({ status: 403, json: { code: 'FORBIDDEN', error: 'private-mock-diagnostic' } })
        : route.fulfill({ json: { success: true, data: clockMeasured ? report : {
          ...report, totals: { ...report.totals, latency: { measured: 0, unmeasured: 3, p50Ms: null, p95Ms: null } },
        } } }));
    });
    await openNav(page, 'التقارير');
    await expect(page).toHaveURL(/\/reports$/);
    const panel = page.getByRole('region', { name: title });
    await expect(panel).toBeVisible();
    await expect(page.getByRole('button', { name: 'تصدير تقرير CSV' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'طباعة التقرير' })).toHaveCount(0);
    const start = panel.getByLabel('من تاريخ');
    const end = panel.getByLabel('حتى تاريخ (غير شامل)');
    const run = panel.getByRole('button', { name: 'عرض التقرير' });
    await start.fill(report.from);
    await end.fill('2027-02-01');
    await run.click();
    await expect(panel.getByRole('alert')).toContainText('٣١ يومًا');
    expect(requests).toBe(0);
    await end.fill(report.until);
    await run.focus();
    await page.keyboard.press('Enter');
    await expect(panel.getByText('غزة · غرفة التحرير')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'تصدير CSV' })).toHaveCount(0);
    await expect(panel.getByRole('row', { name: 'USD 0 غير متاح' })).toBeVisible();
    await expect(panel.getByText('0.000000000017', { exact: true })).toBeVisible();
    await panel.getByText('المحاولات حسب المزوّد', { exact: true }).click();
    const providerResults = panel.getByRole('table', { name: 'نتائج المحاولات المسجّلة حسب المزوّد' });
    await expect(providerResults.getByRole('rowheader', { name: 'OpenAI', exact: true })).toBeVisible();
    await panel.getByText('الرموز حسب نوع الاستخدام', { exact: true }).click();
    await expect(panel.getByRole('row', { name: /الإخراج غير متاح/ })).toBeVisible();
    const resultDetails = panel.getByText('تصنيف نتائج المحاولات', { exact: true });
    await resultDetails.click();
    await expect(panel.getByText('حدّ طلبات المزوّد (429)', { exact: true })).toBeVisible();
    await expect(panel.getByText('رد صالح بلا اقتراحات', { exact: true })).toBeVisible();
    await expect(panel.getByText('محاولات غير مصنّفة', { exact: true })).toBeVisible();
    const timingSection = panel.getByText('أزمنة الاستجابة المقاسة', { exact: true });
    await timingSection.click();
    const timings = panel.getByRole('table', { name: 'زمن الاستجابة وعدد العينات حسب المزوّد' });
    await expect(timings.getByRole('rowheader', { name: 'الإجمالي' })).toBeVisible();
    const p95 = await page.evaluate(() => new Intl.NumberFormat('ar').format(1200));
    await expect(timings.getByRole('cell', { name: p95, exact: true }).first()).toBeVisible();

    const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
    await page.addScriptTag({ content: axe });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await expect.poll(() => page.locator('html').evaluate(node => ({
          dir: node.getAttribute('dir'), dark: node.classList.contains('dark'), switching: node.classList.contains('theme-transition'),
        }))).toEqual({ dir: 'rtl', dark: colorScheme === 'dark', switching: false });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        const violations = await page.evaluate(async () => (await (window as any).axe.run('[aria-labelledby="ai-usage-title"]', {
          runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
        })).violations.map((violation: { id: string }) => violation.id));
        expect(violations).toEqual([]);
        await panel.getByRole('heading', { name: title }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath('ai-usage-' + width + '-' + colorScheme + '.png') });
        await timings.screenshot({ path: info.outputPath('ai-latency-' + width + '-' + colorScheme + '.png') });
        await resultDetails.locator('..').screenshot({ path: info.outputPath('ai-outcomes-' + width + '-' + colorScheme + '.png') });
      }
    }

    clockMeasured = false;
    await run.click();
    await timingSection.click();
    await expect(panel.getByText('بيانات غير كافية لعرض زمن الاستجابة.')).toBeVisible();
    await expect(timings).toHaveCount(0);

    denied = true;
    await run.click();
    await expect(panel.getByRole('alert')).toContainText('نطاقه الحالي');
    await expect(panel.getByText('0.000000000017', { exact: true })).toHaveCount(0);
    await expect(panel.getByText('private-mock-diagnostic')).toHaveCount(0);
    expect(requests).toBe(3);
    expect(legacyReads).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await delegated?.close(); await admin.close(); }
});


test('downloads the current scoped CSV and refuses a previously offered download after revocation', async ({ browser }, info) => {
  test.skip(process.env.AI_ADMIN_USAGE_REPORT_ENABLED !== 'true' || process.env.AI_PERSONAL_USAGE_SUMMARY_ENABLED !== 'true',
    'Exercise the native local export route only with the report and ledger fixture enabled.');
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let delegated: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const roleId = 'usage-export-browser-role';
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const reader = collections.users.find((row: { id: string }) => row.id === 'usr-3');
    const role = { ...DEFAULT_ROLE_DEFINITIONS[0], id: roleId, roleCode: 'USAGE_EXPORT_BROWSER', isSystemRole: false,
      screens: ['reports'], permissions: [AI_USAGE_REPORT_PERMISSION, AI_USAGE_EXPORT_PERMISSION] };
    const headers = { 'X-NRCS-Client': 'web' };
    const created = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'roles', id: roleId, op: 'upsert', d: role },
      { c: 'users', id: reader.id, op: 'upsert', baseV: reader.v, d: {
        ...reader.d, stationId: 'gaza', departmentId: 'newsroom', customRoleId: roleId,
      } },
    ] } });
    expect((await created.json()).results).toMatchObject([{ ok: true }, { ok: true }]);

    delegated = await signIn(browser, reader.d.email, { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const { page, errors } = delegated;
    await openNav(page, 'التقارير');
    const panel = page.getByRole('region', { name: title });
    await expect(panel).toBeVisible();
    const dates = { from: '2026-12-08', until: '2026-12-10' };
    await panel.getByLabel('من تاريخ').fill(dates.from);
    await panel.getByLabel('حتى تاريخ (غير شامل)').fill(dates.until);
    const exporter = panel.getByRole('button', { name: 'تصدير CSV' });
    await expect(exporter).toHaveCount(0);
    const read = page.waitForResponse(response => new URL(response.url()).pathname === endpoint);
    await panel.getByRole('button', { name: 'عرض التقرير' }).click();
    const report = (await (await read).json());
    expect(report.exportFingerprint).toMatch(/^[a-f0-9]{64}$/);
    await expect(exporter).toBeVisible();
    await expect(panel.getByRole('button', { name: 'تصدير تقرير CSV' })).toHaveCount(0);
    await exporter.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('ai-usage-export-mobile.png') });

    const post = page.waitForRequest(request => new URL(request.url()).pathname === AI_USAGE_CSV_ENDPOINT);
    const downloading = page.waitForEvent('download');
    await exporter.click();
    expect((await post).postDataJSON()).toEqual({ ...dates, fingerprint: report.exportFingerprint });
    const file = await downloading;
    expect(file.suggestedFilename()).toBe('madar-ai-usage-2026-12-08-2026-12-10.csv');
    const csv = readFileSync((await file.path())!, 'utf8');
    expect(csv).toContain('"recorded-attempts-only","2026-12-08","2026-12-10"');
    expect(csv).toContain('"attempts","","0"');
    expect(csv).not.toContain(report.exportFingerprint);

    let extraDownloads = 0;
    page.on('download', () => extraDownloads++);
    await page.route('**' + AI_USAGE_CSV_ENDPOINT, async route => {
      const snapshot = (await (await admin.page.request.get('/api/v1/admin/permissions')).json()).data;
      const policy = await admin.page.request.put('/api/v1/admin/permissions', { headers, data: {
        version: snapshot.version, kind: 'role', id: roleId, permissions: [AI_USAGE_REPORT_PERMISSION],
      } });
      expect(policy.status()).toBe(200);
      const response = await route.fetch();
      expect(response.status()).toBe(403);
      expect(response.headers()['content-disposition']).toBeUndefined();
      await route.fulfill({ response });
    }, { times: 1 });
    const denied = page.waitForResponse(response => new URL(response.url()).pathname === AI_USAGE_CSV_ENDPOINT);
    await exporter.click();
    expect((await denied).status()).toBe(403);
    await expect(exporter).toHaveCount(0);
    expect(extraDownloads).toBe(0);
    expect(errors).toEqual([]);
  } finally { await delegated?.close(); await admin.close(); }
});
