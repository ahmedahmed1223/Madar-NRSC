import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('a same-database viewer sees and copies the server script without deleting the editable draft', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let producer: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const read = async () => (await admin.page.request.get('/api/v1/data')).json();
    const actorFrom = (data: Awaited<ReturnType<typeof read>>) => data.collections.users.find((row: { d: { email: string } }) =>
      row.d.email === 'producer@akhbar.tv');
    const setup = await read();
    const actor = actorFrom(setup);
    const episode = setup.collections.episodes.find((row: { id: string }) => row.id === 'ep-102');
    const permissions = async (customPermissions: string[]) => {
      const fresh = actorFrom(await read());
      const res = await admin.page.request.post('/api/v1/data/sync', {
        headers: { 'X-NRCS-Client': 'web' },
        data: { ops: [{ c: 'users', op: 'upsert', id: fresh.id, baseV: fresh.v, d: { ...fresh.d, customPermissions } }] },
      });
      expect((await res.json()).results).toMatchObject([{ ok: true }]);
    };
    const edit = ['episodes.view', 'episodes.edit', 'rundown.edit'];
    const view = ['episodes.view', '!episodes.edit', '!rundown.edit', '!rundown.reorder', '!rundown.presenter_teleprompter'];
    await permissions(edit);
    producer = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
    const { page } = producer;
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          writeText: async (value: string) => { document.documentElement.dataset.clipboardFixture = value; },
        } });
      });
    });
    const field = page.locator('#intro-script-textarea');
    const key = 'madar-form-draft:v1:episode-workspace:' + JSON.stringify([setup.dbId, actor.id, episode.id]) + ':script';
    const legacyKey = 'madar-form-draft:v1:episode-script:' + actor.id + ':' + episode.id;
    const legacyBytes = '{"version":1,"value":"قديم بلا نطاق"}';
    const privateDraft = 'مسودة سكريبت خاصة بالصلاحية التحريرية';
    const open = async () => {
      await page.goto('/episodes/' + episode.id);
      await expect(page.getByRole('heading', { name: episode.d.title, exact: true })).toBeVisible();
      await page.locator('#episode-tab-SCRIPT').click();
      await expect(field).toBeEditable();
    };
    await open();
    await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: legacyKey, value: legacyBytes });
    await field.fill(privateDraft);
    await openNav(page, 'الرئيسية');
    await open();
    await expect(field).toHaveValue(privateDraft);
    const draftBytes = await page.evaluate(key => localStorage.getItem(key), key);
    expect(draftBytes).toContain(privateDraft);
    await page.getByRole('button', { name: 'طباعة المقدمة', exact: true }).click();
    const printDialog = page.getByRole('dialog', { name: 'طباعة المقدمة', exact: true });
    await expect(printDialog).toBeVisible();
    const attempted: string[] = [];
    await page.route('**/api/v1/data/sync', async route => {
      const ops = route.request().postDataJSON().ops as { c: string }[];
      if (ops.every(op => op.c === 'editLocks')) return route.continue();
      attempted.push(...ops.map(op => op.c));
      await route.abort();
    });
    const reset = page.waitForResponse(async response => response.url().includes('/api/v1/data/changes?') &&
      response.ok() && (await response.json()).reset === true);
    await permissions(view);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    expect((await (await reset).json()).dbId).toBe(setup.dbId);
    await expect(printDialog).toHaveCount(0);
    await expect(field).toHaveAttribute('readonly', '');
    await expect(field).toHaveValue(episode.d.introScript);
    await expect(page.getByText('استُعيدت مسودة محلية. راجع التغييرات ثم احفظها لدى الخادم.', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'نسخ النص', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-clipboard-fixture', episode.d.introScript);
    const stored = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), [key, legacyKey]);
    expect(stored).toEqual([draftBytes, legacyBytes]);
    await permissions(edit);
    await openNav(page, 'الرئيسية');
    await open();
    await expect(field).toHaveValue(privateDraft);
    expect((await read()).collections.episodes.find((row: { id: string }) => row.id === episode.id)).toEqual(episode);
    expect(attempted).toEqual([]);
  } finally {
    await producer?.page.context().close();
    await admin.page.context().close();
  }
});
