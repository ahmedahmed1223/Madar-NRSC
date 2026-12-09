import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('opens a saved episode only as a fresh read-only summary and never reopens a cleared reference', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = admin.page;
  const panel = page.getByRole('region', { name: 'متابعة الحلقة المحفوظة' });
  const open = panel.getByRole('button', { name: 'عرض ملخص الحلقة المحفوظة' });
  const clear = panel.getByRole('button', { name: 'إزالة الحلقة المحفوظة' });
  const id = 'e2e-episode-resume-verified';
  const title = 'حلقة للتحقق من متابعة آمنة';
  const csrf = { 'X-NRCS-Client': 'web' };
  const collections = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
  const apply = async (ops: object[]) => (await (await page.request.post('/api/v1/data/sync', { headers: csrf, data: { ops } })).json()).results;
  try {
    const source = (await collections()).episodes[0].d;
    expect(await apply([{ c: 'episodes', id, op: 'upsert', d: { ...source, id, title,
      status: 'PLANNING', introScript: 'نص لا ينبغي عرضه', seasonNumber: 99, episodeNumber: 99,
      guests: [], questions: [], rundown: [], rundownSegments: [], topics: [],
    } }])).toMatchObject([{ ok: true }]);
    await page.goto('/episodes');
    await page.getByRole('searchbox', { name: 'البحث في الحلقات' }).fill(title);
    const pin = page.getByRole('button', { name: 'حفظ مرجع الحلقة للمتابعة: ' + title, exact: true });
    await pin.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('madar:episodes:resume:v1:'))))
      .toEqual([[expect.stringContaining('usr-1'), id]]);
    await page.reload();
    await expect(open).toBeVisible();
    await expect(panel.getByRole('heading')).toHaveCount(0);
    const reads: unknown[] = [];
    const commands: string[] = [];
    page.on('request', req => {
      if (req.url().endsWith('/data/references') && req.postDataJSON()?.scope) reads.push(req.postDataJSON());
      if (req.method() === 'POST' && /\/data\/(sync|context)$|\/locks|\/on-air|\/graphics/.test(req.url())) commands.push(req.url());
    });
    await open.click();
    await expect(panel.getByRole('heading', { name: title, exact: true })).toBeVisible();
    expect(reads).toEqual([{ collection: 'episodes', ids: [id], scope: { userId: 'usr-1', dbId: expect.any(String) } }]);
    await expect(page).toHaveURL(/\/episodes$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(panel.getByText('نص لا ينبغي عرضه', { exact: true })).toHaveCount(0);
    expect(commands).toEqual([]);

    let release = () => {};
    let entered = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    const received = new Promise<void>(resolve => { entered = resolve; });
    const mask = async (route: import('@playwright/test').Route) => {
      const body = route.request().postDataJSON();
      if (!body.scope || body.ids[0] !== id) { await route.continue(); return; }
      try {
        const response = await route.fetch();
        entered();
        await held;
        await route.fulfill({ response });
      } catch { /* Clearing is allowed to abort the display request. */ }
    };
    await page.route('**/api/v1/data/references', mask);
    try {
      await open.click();
      await received;
      await clear.click();
      await expect(panel).toHaveCount(0);
    } finally { release(); }
    await page.unroute('**/api/v1/data/references', mask);
    await expect(panel).toHaveCount(0);
    await page.reload();
    await expect(panel).toHaveCount(0);

    await page.getByRole('searchbox', { name: 'البحث في الحلقات' }).fill(title);
    await pin.click();
    const stored = (await collections()).episodes.find((row: { id: string }) => row.id === id);
    expect(await apply([{ c: 'episodes', id, op: 'delete', baseV: stored.v }])).toMatchObject([{ ok: true }]);
    await page.reload();
    await open.click();
    await expect(page.getByRole('status').filter({ hasText: 'الحلقة المحفوظة لم تعد متاحة.' })).toBeVisible();
    await expect(panel).toHaveCount(0);
    expect(commands).toEqual([]);
  } finally { await admin.close(); }
});
