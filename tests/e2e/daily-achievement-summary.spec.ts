import { expect, test, type Page } from '@playwright/test';
import { addDaysIso } from '../../src/shared/dates';
import { signIn, stationDay } from './helpers';

async function record(page: Page, date: string, title: string) {
  const { configuration } = await (await page.request.get('/api/v1/work-log?metadataOnly=1')).json();
  const created = await page.request.post('/api/v1/work-log/entries', {
    headers: { 'X-NRCS-Client': 'web' },
    data: { workDate: date, entries: [{ templateId: configuration.templates[0].id, values: { subject: 'نموذج الاختبار', result: title } }] },
  });
  expect(created.status(), await created.text()).toBe(201);
  const rows = await (await page.request.get('/api/v1/work-log/rows?' + new URLSearchParams({ view: 'personal', q: title }))).json();
  expect(rows.items).toHaveLength(1);
  return rows.items[0];
}

test('personal daily summary uses authorized own records and edits or dismisses without a work-log write', async ({ browser }) => {
  const employee = await signIn(browser, 'journalist@akhbar.tv');
  const second = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const today = await stationDay(employee.page);
    const own = await record(employee.page, today, 'إنجاز خاص بالأول لاختبار الملخص');
    const older = await record(employee.page, addDaysIso(today, -1), 'إنجاز سابق لاختبار الملخص');
    const other = await record(second.page, today, 'إنجاز خاص بالثاني لاختبار الملخص');
    expect(['recorded', 'approved']).toContain(own.status);
    expect(['recorded', 'approved']).toContain(other.status);

    const mutations: string[] = [];
    const actions: { token?: string; action?: string }[] = [];
    for (const [session, mine, excluded] of [[employee, own, other], [second, other, own]] as const) {
      const { page } = session;
      page.on('request', request => {
        if (request.method() === 'GET') return;
        const path = new URL(request.url()).pathname;
        if (path === '/api/v1/work-log/daily-summary') actions.push(request.postDataJSON());
        else if (/^\/api\/v1\/(work-log|tasks)(?:\/|$)/.test(path)) mutations.push(request.url());
      });
      await page.goto('/work-log');
      const panel = page.getByRole('region', { name: 'اقتراح ملخص إنجاز اليوم' });
      await expect(panel).toBeVisible();
      const editor = panel.getByRole('textbox', { name: 'نص الملخص المقترح' });
      const authorized = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/work-log/daily-summary'
        && response.request().method() === 'GET');
      await panel.getByRole('button', { name: 'اقتراح ملخص اليوم' }).click();
      const response = await authorized;
      expect(response.ok()).toBe(true);
      const result = await response.json();
      expect(result.day).toBe(today);
      expect(result.facts.map((row: { title: string }) => row.title)).toContain(mine.title);
      await expect(editor).toBeVisible();
      await expect(editor).toHaveValue(new RegExp(mine.title));
      expect(await editor.inputValue()).not.toContain(excluded.title);
      expect(await editor.inputValue()).not.toContain(older.title);
      await panel.locator('summary').click();
      await expect(panel.getByRole('listitem').filter({ hasText: mine.title })).toHaveCount(1);
      await expect(panel.getByRole('listitem').filter({ hasText: excluded.title })).toHaveCount(0);
      expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      if (session === second) {
        const edited = 'ملخص حر أكتبه بنفسي';
        await editor.fill(edited);
        await expect(editor).toHaveValue(edited);
        await panel.getByRole('button', { name: 'استخدام النص المعدّل ونسخه' }).click();
      } else {
        await panel.getByRole('button', { name: 'استخدام الملخص ونسخه' }).click();
      }
      await expect(panel.getByRole('status')).toContainText('وثّق مدار قرار الاستخدام');
      await panel.getByRole('button', { name: 'رفض الاقتراح' }).click();
      await expect(editor).toHaveCount(0);
      await expect(panel.getByRole('status')).toContainText('لم يُسجّل أي إنجاز');
      await expect(panel.getByRole('button', { name: 'اقتراح ملخص اليوم' })).toBeFocused();
    }
    expect(mutations).toEqual([]);
    expect(actions.map(item => item.action)).toEqual(['accepted', 'rejected', 'edited', 'rejected']);
    expect(actions.every(item => Object.keys(item).sort().join(',') === 'action,token')).toBe(true);
    expect(JSON.stringify(actions)).not.toContain('ملخص حر أكتبه بنفسي');
  } finally { await employee.close(); await second.close(); }
});

test('shows retry and empty states without inventing a daily summary', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv');
  try {
    let read = 0;
    await page.route('**/api/v1/work-log/daily-summary', route => {
      if (++read === 1) return route.fulfill({ status: 503, json: { error: 'temporary fixture error' } });
      return route.fulfill({ json: { day: '2026-12-08', facts: [], partial: false } });
    });
    await page.goto('/work-log');
    const panel = page.getByRole('region', { name: 'اقتراح ملخص إنجاز اليوم' });
    const generate = panel.getByRole('button', { name: 'اقتراح ملخص اليوم' });
    await expect(generate).toBeEnabled();
    expect(read).toBe(0);
    await generate.click();
    await expect(panel.getByRole('alert')).toContainText('تعذّر إعداد الملخص');
    await generate.click();
    await expect(panel.getByRole('status')).toContainText('لا توجد أعمال مؤكدة');
    await expect(panel.getByRole('textbox')).toHaveCount(0);
    expect(read).toBe(2);
  } finally { await close(); }
});


test('compact landscape keeps primary recording actionable before the optional personal summary', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 844, height: 390 } });
  try {
    await page.goto('/work-log');
    const add = page.getByRole('button', { name: 'إضافة إنجاز', exact: true });
    const panel = page.getByRole('region', { name: 'اقتراح ملخص إنجاز اليوم' });
    await expect(panel).toBeVisible();
    await expect(add).toBeVisible();
    await expect.poll(() => add.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      const summary = [...document.querySelectorAll('section')].find(node => node.querySelector('button')?.textContent?.trim() === 'اقتراح ملخص اليوم');
      return !!summary && !!(element.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING)
        && rect.top >= 0 && rect.bottom <= innerHeight && rect.height >= 44 && element.contains(hit);
    })).toBe(true);
    await add.click();
    await expect(page.getByRole('button', { name: 'حفظ الدفعة', exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'اقتراح ملخص اليوم' })).toBeVisible();
    await panel.getByRole('button', { name: 'اقتراح ملخص اليوم' }).click();
    await expect(panel.getByRole('textbox', { name: 'نص الملخص المقترح' })).toBeVisible();
  } finally { await close(); }
});

test('a supervisor correction invalidates a rendered personal suggestion without recording the stale decision', async ({ browser }) => {
  const employee = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const supervisor = await signIn(browser, 'admin@akhbar.tv');
  const { page } = employee;
  const title = 'إنجاز قبل تصحيح المشرف';
  const replacement = 'إنجاز بعد تصحيح المشرف';
  const endpoint = '/api/v1/work-log/daily-summary';
  const headers = { 'X-NRCS-Client': 'web' };
  const snapshot = async () => {
    const response = await supervisor.page.request.get('/api/v1/data');
    expect(response.ok()).toBe(true);
    return (await response.json()).collections;
  };
  const audits = (data: { auditLogs: { id: string; d: { actionType: string } }[] }) =>
    data.auditLogs.filter(row => row.d.actionType?.startsWith('WORK_LOG_SUMMARY_'));
  try {
    const own = await record(page, await stationDay(page), title);
    const source = own.entry;
    const readEntry = async () => {
      const response = await page.request.get('/api/v1/work-log/rows?' + new URLSearchParams({ view: 'personal', entryId: source.id }));
      expect(response.ok()).toBe(true);
      const { items } = await response.json();
      expect(items).toHaveLength(1);
      return items[0].entry;
    };
    await page.goto('/work-log');
    const panel = page.getByRole('region', { name: 'اقتراح ملخص إنجاز اليوم' });
    const editor = panel.getByRole('textbox', { name: 'نص الملخص المقترح' });
    const generate = panel.getByRole('button', { name: 'اقتراح ملخص اليوم' });
    await generate.click();
    await expect(editor).toHaveValue(new RegExp(title));
    const before = await snapshot();
    const correction = await supervisor.page.request.patch('/api/v1/work-log/entries/' + source.id + '/correction', {
      headers, data: { version: source.version, values: { result: replacement }, reason: 'اختبار تصحيح مصدر الملخص' },
    });
    expect(correction.status(), await correction.text()).toBe(200);
    const corrected = await readEntry();
    expect(corrected.values.result).toBe(replacement);
    expect(corrected.version).toBe(source.version + 1);

    const decision = () => page.waitForResponse(response => new URL(response.url()).pathname === endpoint && response.request().method() === 'POST');
    const accept = panel.getByRole('button', { name: 'استخدام الملخص ونسخه' });
    const stale = decision();
    await accept.click();
    expect((await stale).status()).toBe(409);
    await expect(panel.getByRole('alert')).toContainText('تغيّرت مصادره');
    await expect(panel.getByRole('status')).toHaveCount(0);
    expect(audits(await snapshot())).toEqual(audits(before));
    await panel.getByRole('button', { name: 'إغلاق المسودة دون توثيق' }).click();
    await expect(editor).toHaveCount(0);
    await expect(generate).toBeFocused();
    await generate.click();
    await expect(editor).toHaveValue(new RegExp(replacement));
    expect(await editor.inputValue()).not.toContain(title);
    const fresh = decision();
    await accept.click();
    const response = await fresh;
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ recorded: true, repeated: false });
    const after = await snapshot();
    expect(await readEntry()).toEqual(corrected);
    expect(audits(after)).toHaveLength(audits(before).length + 1);
    expect(JSON.stringify(audits(after))).not.toContain(replacement);
    await supervisor.page.reload();
    expect(audits(await snapshot())).toEqual(audits(after));
  } finally { await employee.close(); await supervisor.close(); }
});

test('keyboard rejection restores focus when the next animation frame is deferred', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const title = 'إنجاز لاختبار استعادة التركيز';
    await record(page, await stationDay(page), title);
    await page.goto('/work-log');
    const panel = page.getByRole('region', { name: 'اقتراح ملخص إنجاز اليوم' });
    const generate = panel.getByRole('button', { name: 'اقتراح ملخص اليوم' });
    const editor = panel.getByRole('textbox', { name: 'نص الملخص المقترح' });
    await generate.click();
    await expect(editor).toHaveValue(new RegExp(title));
    const reject = panel.getByRole('button', { name: 'رفض الاقتراح' });
    await reject.focus();
    await expect(reject).toBeFocused();
    // Keep animation callbacks pending without delaying network or React commits.
    // A returning button must receive focus even if no paint has occurred yet.
    const resumeFrames = await page.evaluateHandle(() => {
      const requestFrame = window.requestAnimationFrame;
      const cancelFrame = window.cancelAnimationFrame;
      const held = new Map<number, FrameRequestCallback>();
      let id = 0;
      window.requestAnimationFrame = callback => { held.set(--id, callback); return id; };
      window.cancelAnimationFrame = handle => {
        if (handle < 0) held.delete(handle);
        else cancelFrame.call(window, handle);
      };
      return () => {
        window.requestAnimationFrame = requestFrame;
        window.cancelAnimationFrame = cancelFrame;
        held.forEach(callback => requestFrame.call(window, callback));
      };
    });
    try {
      const acknowledged = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/work-log/daily-summary'
        && response.request().method() === 'POST');
      await reject.press('Enter');
      expect((await acknowledged).ok()).toBe(true);
      await expect(editor).toHaveCount(0);
      await expect(panel.getByRole('status')).toContainText('لم يُسجّل أي إنجاز');
      await expect(generate).toBeFocused();
    } finally {
      await resumeFrames.evaluate(resume => resume());
      await resumeFrames.dispose();
    }

    await generate.click();
    await expect(editor).toBeVisible();
    let releaseReceipt = () => {};
    const heldReceipt = new Promise<void>(resolve => { releaseReceipt = resolve; });
    let saved = false;
    await page.route('**/api/v1/work-log/daily-summary', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      saved = response.ok();
      await heldReceipt;
      return route.fulfill({ response });
    });
    try {
      await reject.click();
      await expect.poll(() => saved).toBe(true);
      const add = page.getByRole('button', { name: 'إضافة إنجاز', exact: true });
      await add.focus();
      await expect(add).toBeFocused();
      releaseReceipt();
      await expect(editor).toHaveCount(0);
      await expect(add).toBeFocused();
    } finally {
      releaseReceipt();
      await page.unroute('**/api/v1/work-log/daily-summary');
    }
  } finally { await close(); }
});
