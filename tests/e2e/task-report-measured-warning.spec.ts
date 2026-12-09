import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { stationsOf } from "../../src/shared/stations";

const web = { 'X-NRCS-Client': 'web' };

test('an exact-station report distinguishes complete empty scope from insufficient measured warning evidence', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const station = 'qa-c06-empty';
  const title = 'عطل تجريبي في المحطة المختارة';
  const outOfScope = 'عطل تجريبي في محطة أخرى';
  try {
    const data = (await (await page.request.get('/api/v1/data')).json()).collections;
    const settings = data.settings[0];
    const post = async (ops: object[]) => {
      const response = await page.request.post('/api/v1/data/sync', { headers: web, data: { ops } });
      expect(response.status()).toBe(200);
      expect((await response.json()).results).toEqual(ops.map(() => expect.objectContaining({ ok: true })));
    };
    const newTask = (id: string, title: string, stationId: string) =>
      ({ c: 'tasks', id, op: 'upsert', d: { id, title, stationId, status: 'BLOCKED',
        priority: 'NORMAL', blockedReason: 'بيانات معزولة', dueDate: '2024-01-05' } });
    await post([
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: {
        ...settings.d, stations: [...stationsOf(settings.d), { id: station, name: 'محطة فحص التحذير' }],
      } },
      newTask('task-c06-other', outOfScope, 'gaza'),
    ]);
    await page.goto('/reports');
    const panel = page.getByRole('region', { name: 'تشغيل المهام حسب المحطة' });
    await panel.getByRole('combobox', { name: 'محطة تقرير المهام' }).selectOption(station);
    await panel.getByLabel('من تاريخ', { exact: true }).fill('2024-01-01');
    await panel.getByLabel('إلى تاريخ', { exact: true }).fill('2024-01-31');
    const show = panel.getByRole('button', { name: 'عرض تقرير المهام' });
    await show.click();
    const threshold = panel.getByRole('combobox', { name: 'حدّ متابعة التعطّل' });
    await expect(threshold).toHaveValue('');
    await threshold.selectOption('30');
    await expect(panel.getByText('لا توجد مهام متوقفة ضمن نطاق التقرير.')).toBeVisible();
    await expect(panel.getByRole('link', { name: outOfScope })).toHaveCount(0);

    const taskId = 'task-c06-current';
    await post([newTask(taskId, title, station)]);
    await show.click();
    await expect(panel.getByText(/لم تبلغ الحدّ أيّ من المهام المتوقفة ذات المدة الموثّقة/)).toBeVisible();

    // Keep the live scoped report; remove proof time only for this test row to
    // exercise delivery of a legacy record with no trustworthy transition time.
    let partialCrossing = false;
    await page.route('**/api/v1/data/operational-task-summary?*', async route => {
      const reply = await route.fetch();
      expect(reply.status()).toBe(200);
      const payload = await reply.json();
      expect(payload.data.scope.stationId).toBe(station);
      const rows = payload.data.report.exceptions.rows;
      const selected = rows.find((row: { taskId: string }) => row.taskId === taskId);
      expect(selected?.stageEnteredAt).toEqual(expect.any(String));
      selected.stageEnteredAt = partialCrossing
        ? new Date(Date.parse(payload.data.report.asOf) - 30 * 60_000).toISOString() : null;
      if (partialCrossing) payload.data.report.sourceComplete = false;
      await route.fulfill({ response: reply, json: payload });
    });
    await show.click();
    await expect(panel.getByRole('status').filter({ hasText: 'بيانات غير كافية لتقييم حدّ التعطّل.' })).toBeVisible();
    await expect(panel.getByText(/وقت بدء التعطّل غير موثّق/)).toBeVisible();
    await expect(panel.getByText(/لم تبلغ الحدّ أيّ من المهام/)).toHaveCount(0);
    await expect(panel.getByText(/ليس توقعًا/)).toBeVisible();
    await expect(panel.getByRole('link', { name: title })).toBeVisible();
    await expect(panel.getByRole('link', { name: outOfScope })).toHaveCount(0);
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth && getComputedStyle(node).direction === 'rtl')).toBe(true);
    await panel.screenshot({ path: info.outputPath('c06-insufficient-rtl-390.png') });

    partialCrossing = true;
    await show.click();
    await expect(panel.getByRole('status').filter({ hasText: /بلغت الحدّ/ })).toContainText('القائمة محدودة أو جزئية');
    await expect(panel.getByText('بلغ حدّ التعطّل', { exact: true })).toBeVisible();
    await expect(panel.getByText(/ليس توقعًا/)).toBeVisible();
    await expect(panel.getByRole('link', { name: outOfScope })).toHaveCount(0);
    await threshold.selectOption('120');
    await expect(panel.getByRole('status').filter({ hasText: 'بيانات غير كافية لتقييم حدّ التعطّل.' })).toBeVisible();
    await expect(panel.getByText('بلغ حدّ التعطّل', { exact: true })).toHaveCount(0);
    await threshold.selectOption('');
    await expect(panel.getByText('بيانات غير كافية لتقييم حدّ التعطّل.')).toHaveCount(0);
  } finally { await close(); }
});
