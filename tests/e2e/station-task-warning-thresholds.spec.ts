import { expect, test } from '@playwright/test';
import { stationsOf } from '../../src/shared/stations';
import { signIn } from './helpers';

test('persists station limits on mobile and presents unknown forecast separately from measured breaches', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const headers = { 'X-NRCS-Client': 'web' };
  const station = 'fixture-measured-station';
  const peer = 'fixture-measured-peer';
  try {
    const bootstrap = await (await page.request.get('/api/v1/data')).json();
    const { id, v, d } = bootstrap.collections.settings[0];
    const seed = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id, op: 'upsert', baseV: v, d: { ...d, stations: [...stationsOf(d),
        { id: station, name: 'محطة فحص الحدود' }, { id: peer, name: 'محطة منفصلة' },
      ] } },
      { c: 'tasks', id: 'c06-measured-cutoff', op: 'upsert', d: {
        id: 'c06-measured-cutoff', title: 'موعد صريح موثّق', stationId: station, status: 'TODO', priority: 'NORMAL', dueDate: '2024-01-05T10:00:00Z',
      } },
      { c: 'tasks', id: 'c06-date-only-cutoff', op: 'upsert', d: {
        id: 'c06-date-only-cutoff', title: 'تاريخ موعد بلا ساعة', stationId: station, status: 'TODO', priority: 'NORMAL', dueDate: '2024-01-05',
      } },
    ] } });
    expect(seed.ok()).toBe(true);
    expect((await seed.json()).results).toEqual([0, 1, 2].map(() => expect.objectContaining({ ok: true })));
    await page.goto('/reports');
    const report = page.getByRole('region', { name: 'تشغيل المهام حسب المحطة' });
    const selection = report.getByRole('combobox', { name: 'محطة تقرير المهام' });
    async function load(id: string) {
      await selection.selectOption(id);
      await report.getByRole('button', { name: 'عرض تقرير المهام' }).click();
      const limits = report.getByRole('region', { name: 'حدود متابعة المحطة' });
      await expect(limits).toBeVisible();
      return limits;
    }
    let limits = await load(station);
    await expect(limits.getByText('الحد غير مضبوط', { exact: true })).toHaveCount(2);
    await expect(limits.getByText('توقّع العبء القادم', { exact: true })).toBeVisible();
    await expect(limits.getByText('بيانات غير كافية', { exact: true })).toBeVisible();
    const save = limits.getByRole('button', { name: 'حفظ حدود المحطة' });
    await expect(save).toBeDisabled();
    await limits.getByLabel('حد تجاوز الموعد بالدقائق').fill('30');
    await limits.getByLabel('حد عدد المهام المفتوحة').fill('1');
    await save.click();
    await expect(limits.getByText('تجاوز الحد', { exact: true })).toHaveCount(2);
    await expect(limits.getByText(/مهام بلا وقت موعد موثّق/)).toBeVisible();
    await expect(limits.getByText('بيانات غير كافية', { exact: true })).toBeVisible();
    expect(await limits.evaluate(node => node.scrollWidth <= node.clientWidth && getComputedStyle(node).direction === 'rtl')).toBe(true);
    await limits.screenshot({ path: info.outputPath('c06-station-thresholds-rtl-390.png') });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    limits = await load(station);
    expect(await limits.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await limits.screenshot({ path: info.outputPath('c06-station-thresholds-rtl-1440.png') });
    await expect(limits.getByLabel('حد تجاوز الموعد بالدقائق')).toHaveValue('30');
    await expect(limits.getByLabel('حد عدد المهام المفتوحة')).toHaveValue('1');
    limits = await load(peer);
    await expect(limits.getByText('الحد غير مضبوط', { exact: true })).toHaveCount(2);
    await expect(limits.getByLabel('حد تجاوز الموعد بالدقائق')).toHaveValue('');
  } finally { await close(); }
});
