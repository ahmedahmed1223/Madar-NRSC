import { expect, test } from '@playwright/test';
import { DEFAULT_STATIONS } from '../../src/shared/stations';
import { signIn } from './helpers';

test('actual workload filters distinguish missing capacity data from an explicit work estimate of zero', async ({ browser }, testInfo) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const identity = 'workload-open-estimate';
  const caption = 'تغطية تقديرات العمل المفتوح';
  const headers = { 'X-NRCS-Client': 'web' };
  const sync = async (ops: object[]) => {
    const response = await page.request.post('/api/v1/data/sync', { headers, data: { ops } });
    expect(response.ok()).toBe(true);
    const { results } = await response.json();
    expect(results).toMatchObject(ops.map(() => ({ ok: true })));
  };

  try {
    const payload = await page.request.get('/api/v1/data');
    const settings = (await payload.json()).collections.settings[0];
    const stations = [{ id: 'c03-estimated', name: 'محطة بها تقدير' }, { id: 'c03-unknown', name: 'محطة دون تقدير' }];
    await sync([{ c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v,
      d: { ...settings.d, stations: [...(settings.d.stations ?? DEFAULT_STATIONS), ...stations] },
    }]);
    await sync(stations.map(({ id: stationId }, index) => {
      const id = identity + '-' + index;
      return { c: 'productionCards', id, op: 'upsert', d: {
        id, title: 'خطوات تقدير تجربة', kind: 'NEWS', priority: 'NORMAL', status: 'OPEN', ownerId: 'usr-1',
        steps: [
          { id: 'unknown', type: 'gather', status: 'TODO', complexity: 1, stationId },
          ...(index === 0 ? [{ id: 'zero', type: 'gather', status: 'TODO', complexity: 1, stationId, estimateMinutes: 0 }] : []),
        ],
      } };
    }));

    await page.goto('/workload');
    const controls = page.getByRole('group', { name: 'تصفية عبء العمل وتصديره' });
    const filter = controls.getByRole('combobox', { name: 'المحطة', exact: true });
    const panel = page.getByRole('region', { name: caption, exact: true });
    await filter.selectOption(stations[0].id);
    await expect(panel.getByText(/[1١] من [2٢]/)).toBeVisible();
    await expect(panel.getByText(/[0٠] دقيقة/, { exact: true })).toBeVisible();
    await expect(panel.getByText('دون تقدير', { exact: true }).locator('..').locator('dd')).toHaveText(/[1١]/);
    const received = await panel.locator('time').getAttribute('datetime');
    expect(Number.isFinite(Date.parse(received ?? ''))).toBe(true);
    await expect(panel.getByText(/الطاقة المتاحة غير قابلة للتقدير/)).toBeVisible();
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);

    // A completed-work range must not change the denominator of the current open-work snapshot.
    await controls.getByRole('combobox', { name: 'الفترة', exact: true }).selectOption('month');
    await expect(panel.getByText(/الفترة المختارة \(آخر 30 يوماً\) تخصّ الإنجاز فقط/)).toBeVisible();
    await expect(panel.getByText(/[1١] من [2٢]/)).toBeVisible();
    await panel.screenshot({ path: testInfo.outputPath('workload-estimate-390.png') });

    await filter.selectOption(stations[1].id);
    await expect(panel.getByText(/[0٠] من [1١]/)).toBeVisible();
    await expect(panel.getByText('غير متاح', { exact: true })).toBeVisible();
    await expect(panel.getByText(/[0٠] دقيقة/, { exact: true })).toHaveCount(0);
  } finally { await page.context().close(); }
});
