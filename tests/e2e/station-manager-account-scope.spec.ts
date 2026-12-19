import { expect, test } from '@playwright/test';
import { stationsOf } from '../../src/shared/stations';
import { DEMO_PASSWORD, signIn } from './helpers';

const web = { 'X-NRCS-Client': 'web' };

test('a system admin saves and reopens a station-manager-only oversight fence on mobile', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const name = 'مدير محطة بنطاق تجريبي';
  try {
    const snapshot = await (await page.request.get('/api/v1/data')).json();
    const settings = snapshot.collections.settings[0];
    const saved = await page.request.post('/api/v1/data/sync', { headers: web, data: { ops: [{
      c: 'settings', id: 'singleton', op: 'upsert', baseV: settings.v,
      d: { ...settings.d, stations: [...stationsOf(settings.d),
        { id: 'e2e-root', name: 'موقع تجريبي', parentStationId: 'gaza' },
        { id: 'e2e-child', name: 'فرع تجريبي', parentStationId: 'e2e-root' },
      ] },
    }] } });
    expect((await saved.json()).results[0]).toMatchObject({ ok: true });
    const created = await page.request.post('/api/v1/users', { headers: web, data: {
      user: { fullName: name, email: 'qa-station-manager@example.invalid', role: 'STATION_MANAGER',
        departmentId: 'newsroom', jobTitle: 'مدير تنسيق تجريبي', stationId: 'e2e-root' },
      password: DEMO_PASSWORD,
    } });
    expect(created.status(), await created.text()).toBe(201);
    const id = (await created.json()).row.id;
    await page.goto('/users');
    const edit = page.getByRole('button', { name: `تعديل ${name}`, exact: true }).first();
    const form = page.getByRole('region', { name: `تعديل حساب ${name}` });
    const restricted = form.getByRole('checkbox', { name: 'محطات محددة فقط', exact: true });
    const branch = form.getByRole('checkbox', { name: 'فرع تجريبي', exact: true });
    const read = async () => (await (await page.request.get('/api/v1/data')).json()).collections.users
      .find((row: { id: string }) => row.id === id).d.stationScopeIds;
    await edit.click();
    await expect(restricted).not.toBeChecked();
    await restricted.check();
    await branch.check();
    await form.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect.poll(read).toEqual(['e2e-root', 'e2e-child']);
    await edit.click();
    await expect(restricted).toBeChecked();
    await expect(branch).toBeChecked();
    await restricted.uncheck();
    await form.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect.poll(read).toBeNull();
  } finally { await page.context().close(); }
});
