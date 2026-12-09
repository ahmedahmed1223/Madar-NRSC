import { expect, request as requestContext, test, type Page } from '@playwright/test';
import { mp3Fixture } from '../uploadFixtures';
import { DEMO_PASSWORD, signIn, stationDay } from './helpers';

const headers = { 'X-NRCS-Client': 'web' };
const scopePanel = (page: Page) => page.getByRole('dialog', { name: 'مساحة العمل دون اتصال', exact: true });
async function openWorkspace(page: Page, tab: string) {
  await expect(page.getByRole('status').filter({ hasText: 'بيانات العمل جاهزة على هذا الجهاز' })).toBeVisible();
  await page.getByRole('button', { name: 'مساحة العمل دون اتصال', exact: true }).click();
  const panel = scopePanel(page);
  await panel.getByRole('combobox', { name: 'أقسام العمل دون اتصال', exact: true }).selectOption(tab);
  return panel;
}

test('Offline Workspace upload retains the confirmed upload ID after its final library reply is lost', async ({ browser }) => {
  const { page } = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const ctx = page.context();
  const stamp = crypto.randomUUID();
  const name = 'footage-receipt-' + stamp + '.mp3';
  const rows: { id: string; code?: string; ok: boolean }[] = [];
  let chunkWrites = 0;
  let completed = 0;
  try {
    await page.route('**/api/v1/media/resumable/**', route => {
      const req = route.request();
      if (req.method() === 'PUT') chunkWrites++;
      if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/complete')) completed++;
      return route.continue();
    });
    await page.route('**/api/v1/data/sync', async route => {
      const body = route.request().postDataJSON();
      const op = body.ops?.find((candidate: { c: string; d?: { fileName: string } }) => candidate.c === 'media' && candidate.d?.fileName === name);
      if (!op) return route.continue();
      const realReply = await route.fetch();
      const result = (await realReply.json()).results[0];
      rows.push({ id: op.id, ok: result.ok, code: result.code });
      if (rows.length === 1) {
        expect(result.ok).toBe(true);
        expect(result.row.id).toBe(op.id);
        await route.abort('connectionreset');
        return;
      }
      await route.fulfill({ response: realReply });
    });
    await page.goto('/personal-notes');
    const panel = await openWorkspace(page, 'uploads');
    const uploads = panel.getByRole('region', { name: 'الرفع الميداني', exact: true });
    await expect(uploads.getByRole('button', { name: 'إضافة ملفات' })).toBeEnabled();
    await ctx.setOffline(true);
    await uploads.getByLabel('ملفات الرفع الميداني', { exact: true }).setInputFiles({
      name, mimeType: 'audio/mpeg', buffer: mp3Fixture,
    });
    const row = uploads.locator('li').filter({ hasText: name });
    await expect(row.getByText('بانتظار الرفع من هذا الجهاز', { exact: false })).toBeVisible();
    expect(rows).toEqual([]);
    await ctx.setOffline(false);
    await expect(row.getByText('تم الرفع', { exact: false })).toBeVisible({ timeout: 25_000 });
    expect(rows).toEqual([{ id: rows[0].id, ok: true, code: undefined }, { id: rows[0].id, ok: false, code: 'CONFLICT' }]);
    expect(chunkWrites).toBe(1);
    expect(completed).toBe(1);
    const list = (await (await page.request.get('/api/v1/data')).json()).collections.media;
    expect(list.filter((asset: { d: { fileName: string } }) => asset.d.fileName === name)).toEqual([
      expect.objectContaining({ id: rows[0].id, v: 1 }),
    ]);
    const actual = list.find((asset: { id: string }) => asset.id === rows[0].id);
    const bytes = await page.request.get(actual.d.url);
    expect(bytes.ok()).toBeTruthy();
    expect((await bytes.body()).equals(mp3Fixture)).toBe(true);
  } finally {
    await ctx.setOffline(false).catch(() => {});
    await ctx.close().catch(() => {});
  }
});

test('Offline Workspace refreshes a saved roster after reconnect without submitting any roster change', async ({ browser }) => {
  const { page } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const ctx = page.context();
  const admin = await requestContext.newContext({ baseURL: new URL(page.url()).origin });
  const writes: string[] = [];
  const refreshes: string[] = [];
  let resumed = false;
  try {
    const signInAdmin = await admin.post('/api/v1/auth/login', { headers, data: { email: 'admin@akhbar.tv', password: DEMO_PASSWORD } });
    expect(signInAdmin.ok()).toBe(true);
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const date = await stationDay(page);
    const administrator = await (await admin.get('/api/v1/auth/me')).json();
    const roster = async () => (await (await admin.get('/api/v1/data')).json()).collections.roster;
    const save = async (ops: object[]) => {
      const result = (await (await admin.post('/api/v1/data/sync', { headers, data: { ops } })).json()).results;
      expect(result.every((op: { ok: boolean }) => op.ok), JSON.stringify(result)).toBe(true);
    };
    const make = (userId: string, shift: string) => {
      const id = date + ':newsroom:' + shift + ':' + userId;
      return { id, date, shift, departmentId: 'newsroom', userId, userName: 'وردية تجريبية' };
    };
    const old = make(user.id, 'MORNING');
    const next = make(user.id, 'NIGHT');
    const other = make(administrator.user.id, 'EVENING');
    const cache = await roster();
    await save([old, other].map(d => ({ c: 'roster', id: d.id, op: 'upsert', baseV: cache.find((entry: { id: string }) => entry.id === d.id)?.v, d })));
    page.on('request', req => {
      if (resumed && req.url().includes('/api/v1/my-roster?')) refreshes.push(req.url());
      if (req.method() !== 'GET' && req.url().includes('/api/v1/my-roster')) writes.push(req.method());
      if (req.method() === 'POST' && req.url().endsWith('/api/v1/data/sync') &&
        (req.postDataJSON()?.ops || []).some((op: { c: string }) => op.c === 'roster' || op.c === 'rosterPlans')) writes.push('roster sync');
    });
    await page.goto('/personal-notes');
    const panel = await openWorkspace(page, 'roster');
    const rosterPanel = panel.getByRole('region', { name: 'جدول دوامي', exact: true });
    await rosterPanel.getByRole('combobox', { name: 'فترة جدول دوامي' }).selectOption('day');
    const shifts = rosterPanel.getByRole('list', { name: 'وردياتي' });
    await expect(shifts.getByText('06:00 – 14:00', { exact: true })).toBeVisible();
    await expect(shifts.getByText('14:00 – 22:00', { exact: true })).toHaveCount(0);
    await ctx.setOffline(true);
    const saved = await roster();
    await save([
      { c: 'roster', id: old.id, op: 'delete', baseV: saved.find((entry: { id: string }) => entry.id === old.id)?.v },
      { c: 'roster', id: next.id, op: 'upsert', baseV: saved.find((entry: { id: string }) => entry.id === next.id)?.v, d: next },
    ]);
    await expect(shifts.getByText('06:00 – 14:00', { exact: true })).toBeVisible();
    await expect(shifts.getByText('22:00 – 06:00', { exact: true })).toHaveCount(0);
    resumed = true;
    await ctx.setOffline(false);
    await expect(shifts.getByText('22:00 – 06:00', { exact: true })).toBeVisible({ timeout: 16_000 });
    await expect(shifts.getByText('06:00 – 14:00', { exact: true })).toHaveCount(0);
    await expect(shifts.getByText('14:00 – 22:00', { exact: true })).toHaveCount(0);
    expect(writes).toEqual([]);
    expect(refreshes.length).toBeGreaterThan(0);
  } finally {
    await admin.dispose();
    await ctx.setOffline(false).catch(() => {});
    await ctx.close().catch(() => {});
  }
});

test('field uploads explain local quota before queueing and retain another queued file', async ({ browser }) => {
  const { page } = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const ctx = page.context();
  const stamp = crypto.randomUUID();
  const saved = 'queued-before-quota-' + stamp + '.mp3';
  const refused = 'not-queued-at-quota-' + stamp + '.mp3';
  const notice = 'لم تُضف بعض الملفات إلى قائمة الرفع بسبب عدم كفاية مساحة التخزين المحلية. احتفظ بالأصول، وحرّر مساحة ثم أعد اختيار الملفات التي لم تُضف.';
  const snapshot = async () => {
    const reply = await page.request.get('/api/v1/data');
    expect(reply.ok()).toBe(true);
    return (await reply.json()).collections.media as { id: string; v: number; d: { fileName: string; url: string } }[];
  };
  let starts = 0;
  try {
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/media/resumable') starts++;
    });
    await page.goto('/personal-notes');
    const panel = await openWorkspace(page, 'uploads');
    const uploads = panel.getByRole('region', { name: 'الرفع الميداني', exact: true });
    const fileInput = uploads.getByLabel('ملفات الرفع الميداني', { exact: true });
    const row = (name: string) => uploads.locator('li').filter({ hasText: name });
    await expect(fileInput).toBeEnabled();
    await ctx.setOffline(true);
    await fileInput.setInputFiles({ name: saved, mimeType: 'audio/mpeg', buffer: mp3Fixture });
    await expect(row(saved).getByText('بانتظار الرفع من هذا الجهاز', { exact: false })).toBeVisible();

    // Reject only the affected file's first local metadata write, not the browser's
    // working storage or any earlier queued entry.
    await page.evaluate(fileName => {
      const nativeAdd = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (value, key) {
        if (this.transaction.db.name === 'madar-field-media-v1' && this.name === 'entries' && value?.name === fileName) {
          throw new DOMException('Synthetic quota before the queue entry exists', 'QuotaExceededError');
        }
        return nativeAdd.call(this, value, key);
      };
    }, refused);
    await fileInput.setInputFiles({ name: refused, mimeType: 'audio/mpeg', buffer: mp3Fixture });
    await expect(uploads.getByRole('alert')).toHaveText(notice);
    await expect(row(refused)).toHaveCount(0);
    await expect(row(saved)).toHaveCount(1);
    const queued = await page.evaluate(names => new Promise<string[]>((resolve, reject) => {
      const open = indexedDB.open('madar-field-media-v1', 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const read = db.transaction('entries', 'readonly').objectStore('entries').getAll();
        read.onerror = () => { db.close(); reject(read.error); };
        read.onsuccess = () => {
          db.close();
          resolve(read.result.map((entry: { name: string }) => entry.name).filter(name => names.includes(name)));
        };
      };
    }), [saved, refused]);
    expect(queued).toEqual([saved]);
    expect(starts).toBe(0);

    await ctx.setOffline(false);
    await expect(row(saved).getByText('تم الرفع', { exact: false })).toBeVisible({ timeout: 25_000 });
    await expect(row(refused)).toHaveCount(0);
    expect(starts).toBe(1);
    const media = (await snapshot()).filter(asset => [saved, refused].includes(asset.d.fileName));
    expect(media).toEqual([expect.objectContaining({ v: 1, d: expect.objectContaining({ fileName: saved }) })]);
    const actual = await page.request.get(media[0].d.url);
    expect(actual.ok()).toBe(true);
    expect((await actual.body()).equals(mp3Fixture)).toBe(true);
  } finally {
    await ctx.setOffline(false).catch(() => {});
    await ctx.close();
  }
});
