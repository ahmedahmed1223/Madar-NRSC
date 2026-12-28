import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import type { EntityRow } from '../../src/shared/collections';
import { signIn } from './helpers';

test('device access requires confirmation for each distinct studio grant and preserves legacy catalog access', async ({ browser }, info) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
  const operator = collections.users.find((row: EntityRow) => row.id === 'usr-2');
  try {
    const result = await admin.page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{
      c: 'users', id: operator.id, op: 'upsert', baseV: operator.v,
      d: { ...operator.d, stationId: 'gaza', departmentId: 'newsroom', role: 'EDITOR', customPermissions: [
        'media.view', 'media.graphics_approve', 'bulletins.view', 'rundown.view', '!system.settings', '!onair.control',
      ] },
    }] } });
    expect((await result.json()).results[0]).toMatchObject({ ok: true });
  } finally { await admin.close(); }
  const { page, close, errors } = await signIn(browser, operator.d.email, { serviceWorkers: 'block' });
  const root = '/api/v1/graphics-control/devices';
  const headers = { 'X-NRCS-Client': 'web' };
  const writes: object[] = [];
  try {
    const registration = await page.request.post(root, { headers, data: {
      name: 'جهاز التجربة', mode: 'lan', fingerprint: randomBytes(32).toString('hex'),
    } });
    expect(registration.ok(), await registration.text()).toBe(true);
    const { device } = await registration.json();
    expect(device).toMatchObject({ allowCatalog: false, allowPrompter: false, allowOgraf: false });
    const catalog = await page.request.post(root + '/' + device.id + '/catalog-access', {
      headers, data: { revision: device.revision, allowCatalog: true },
    });
    expect(catalog.ok(), await catalog.text()).toBe(true);
    const read = async () => (await (await page.request.get(root)).json()).items.find((row: { id: string }) => row.id === device.id);
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().includes(root)) {
        writes.push({ path: new URL(req.url()).pathname, body: req.postDataJSON() });
      }
    });
    await page.goto('/media/graphics-control');
    const panel = page.getByRole('region', { name: 'أجهزة كنترول الجرافيك' });
    const prompter = panel.getByRole('checkbox', { name: 'ملقّن مدار' });
    const graphics = panel.getByRole('checkbox', { name: 'كنترول OGraf' });
    const save = panel.getByRole('button', { name: 'حفظ صلاحيات الجهاز' });
    const confirm = page.getByRole('alertdialog');
    await expect(prompter).toBeVisible();
    await expect(prompter).not.toBeChecked();
    await expect(graphics).not.toBeChecked();
    await expect(save).toBeDisabled();
    await prompter.check();
    await save.click();
    await expect(confirm).toContainText(device.name);
    await confirm.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(writes).toEqual([]);
    for (const [allowPrompter, allowOgraf] of [[true, false], [true, true], [false, true], [false, false]]) {
      const revision = (await read()).revision;
      await prompter.setChecked(allowPrompter);
      await graphics.setChecked(allowOgraf);
      await save.click();
      await expect(confirm).toContainText('ملقّن مدار');
      await expect(confirm).toContainText('OGraf');
      await confirm.getByRole('button', { name: 'تأكيد الصلاحيات' }).click();
      await expect(panel).toContainText('حُفظت صلاحيات الجهاز');
      expect(writes.at(-1)).toEqual({ path: root + '/' + device.id + '/studio-access', body: { revision, allowPrompter, allowOgraf } });
      expect(await read()).toMatchObject({ revision: revision + 1, allowCatalog: true, allowPrompter, allowOgraf });
      await expect(panel).toContainText('حسب التاريخ · مسموح');
      await expect(save).toBeDisabled();
      if (allowPrompter && allowOgraf) {
        await page.reload();
        await expect(prompter).toBeChecked();
        await expect(graphics).toBeChecked();
        await page.setViewportSize({ width: 390, height: 844 });
        await save.scrollIntoViewIfNeeded();
        expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        await page.screenshot({ path: info.outputPath('studio-access-mobile.png') });
      }
    }
    expect(writes).toHaveLength(4);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
