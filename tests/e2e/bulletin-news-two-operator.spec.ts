import { expect, test, type Page } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace } from './helpers';

const web = { 'X-NRCS-Client': 'web' };
type SyncInput = { ops?: { id: string; c: string; d?: Record<string, unknown> }[] };
type CreateResult = { ok: boolean; code?: string; row?: { id: string; d: { status: string } } };
type Row = { id: string; v: number; d: Record<string, unknown> };
const snapshot = async (page: Page) => {
  const response = await page.request.get('/api/v1/data');
  expect(response.ok()).toBe(true);
  return (await response.json()).collections as Record<string, Row[]>;
};
const sync = async (page: Page, c: string, id: string, d: Row['d'], baseV?: number) => {
  const response = await page.request.post('/api/v1/data/sync', {
    headers: web, data: { ops: [{ c, id, op: 'upsert', d, baseV }] },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).results[0];
};

test('two editors submitting simultaneously approve one occurrence; wrong-station operator cannot add or see it', async ({ browser }) => {
  test.setTimeout(90_000);
  const sessions: Awaited<ReturnType<typeof browser.newContext>>[] = [];
  const errors: string[] = [];
  const open = async (email: string) => {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
    sessions.push(context);
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return ['localhost', '127.0.0.1'].includes(url.hostname) ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/');
    await page.locator('#login-email').fill(email);
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    await page.locator('button[type=submit]').click();
    if (email !== 'admin@akhbar.tv') {
      await expect(page.getByRole('heading', { name: 'تغيير كلمة المرور' })).toBeVisible();
      await page.getByLabel('كلمة المرور الحالية', { exact: true }).fill(DEMO_PASSWORD);
      await page.getByLabel('كلمة المرور الجديدة', { exact: true }).fill('IsolatedNewsFixture2026!');
      await page.getByLabel('تأكيد كلمة المرور الجديدة', { exact: true }).fill('IsolatedNewsFixture2026!');
      await page.getByRole('button', { name: 'حفظ كلمة المرور', exact: true }).click();
    }
    await enterWorkspace(page);
    return { page };
  };
  let release = () => {};
  try {
    const admin = await open('admin@akhbar.tv');
    const now = new Date().toISOString();
    const bulletinId = 'bul-qa04-two-operators';
    const newsId = 'nws-1';
    const source = (await snapshot(admin.page)).news.find(row => row.id === newsId)!;
    expect(source.d.status).toMatch(/^(APPROVED|PUBLISHED)$/);
    const localEmails = ['two-operator-a@example.invalid', 'two-operator-b@example.invalid'];
    const foreignEmail = 'two-operator-denied@example.invalid';
    const actors = new Map<string, string>();
    const config = (await snapshot(admin.page)).settings[0];
    expect(await sync(admin.page, 'settings', config.id, { ...config.d, stations: [
      { id: 'gaza', name: 'المحطة الأولى', isMain: true, linkedIds: [] },
      { id: 'beirut', name: 'المحطة الثانية', linkedIds: [] },
    ], moduleAccess: { bulletins: { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'disabled' }] } } }, config.v))
      .toMatchObject({ ok: true });
    for (const [index, email] of [...localEmails, foreignEmail].entries()) {
      const created = await admin.page.request.post('/api/v1/users', { headers: web, data: {
        user: { email, fullName: 'محرر اختبار ' + index, role: 'EDITOR',
          departmentId: 'newsroom', stationId: email === foreignEmail ? 'beirut' : 'gaza' },
        password: DEMO_PASSWORD,
      } });
      expect(created.status(), await created.text()).toBe(201);
      actors.set(email, (await created.json()).row.id);
    }
    expect(new Set(actors.values()).size).toBe(3);
    expect(await sync(admin.page, 'bulletins', bulletinId, {
      id: bulletinId, title: 'نشرة البروفة المتزامنة', kind: 'MAIN', date: now.slice(0, 10), startTime: '10:00',
      plannedSeconds: 1200, stationId: 'gaza', anchors: [], status: 'PLANNING', editorId: actors.get(localEmails[0]),
      approvalSteps: [{ id: 'editor-review', kind: 'ROLE', roleCode: 'EDITOR' }], createdAt: now, updatedAt: now,
    })).toMatchObject({ ok: true });

    const denied = await open(foreignEmail);
    const foreign = await snapshot(denied.page);
    expect((foreign.bulletins || []).some(row => row.id === bulletinId)).toBe(false);
    const rejected = await sync(denied.page, 'bulletinStories', 'bst-foreign-test', {
      id: 'bst-foreign-test', bulletinId, newsId, rank: 1000, slug: 'بروفة منع خارج المحطة',
      type: 'READER', script: 'نص معزول', status: 'DRAFT', createdAt: now, updatedAt: now,
    });
    expect(rejected).toMatchObject({ ok: false, code: 'FORBIDDEN' });

    const rotated = [];
    for (const email of localEmails) {
      const { page } = await open(email);
      rotated.push(page);
      await page.goto('/bulletins/' + bulletinId);
      await page.getByRole('button', { name: 'من غرفة الأخبار', exact: true }).click();
      const row = page.locator('#form-page-root').getByRole('listitem').filter({ hasText: String(source.d.title) });
      await row.getByRole('checkbox').check();
    }

    // Release only after both first requests use distinct new IDs. No response is mocked.
    const incoming = new Map<string, string>();
    const gate = new Promise<void>(res => { release = res; });
    for (const [index, page] of rotated.entries()) {
      await page.route('**/api/v1/data/sync', async route => {
        const request = route.request();
        if (request.method() !== 'POST') return route.continue();
        const input = request.postDataJSON() as SyncInput;
        const first = input?.ops?.find(op =>
          op.c === 'bulletinStories' && op.d?.bulletinId === bulletinId && op.d?.newsId === newsId && op.d?.status === 'DRAFT');
        if (first && !incoming.has(localEmails[index])) {
          incoming.set(localEmails[index], first.id);
          if (incoming.size === 2) release();
          await gate;
        }
        await route.continue();
      });
    }
    // Observe both exact first-create terminal responses before any reload. The
    // first response may be the losing request; waiting for only APPROVED is insufficient.
    const terminal = rotated.map((page, index) => page.waitForResponse(response => {
      const request = response.request();
      const id = incoming.get(localEmails[index]);
      if (!id || request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/v1/data/sync') return false;
      const input = request.postDataJSON() as SyncInput;
      return !!input.ops?.some(op => op.id === id && op.c === 'bulletinStories' &&
        op.d?.bulletinId === bulletinId && op.d?.newsId === newsId && op.d?.status === 'DRAFT');
    }, { timeout: 20_000 }).then(async response => {
      const id = incoming.get(localEmails[index])!;
      const input = response.request().postDataJSON() as SyncInput;
      const opIndex = input.ops?.findIndex(op => op.c === 'bulletinStories' && op.id === id) ?? -1;
      expect(opIndex).toBeGreaterThanOrEqual(0);
      expect(response.status()).toBe(200);
      const actual = (await response.json()).results[opIndex] as CreateResult;
      expect(typeof actual.ok).toBe('boolean');
      return { id, actual };
    }));
    const [results] = await Promise.all([
      Promise.all(terminal),
      Promise.all(rotated.map(page => page.locator('#form-page-root').getByRole('button', { name: /إضافة واعتماد/ }).click())),
    ]);
    expect(incoming.size).toBe(2);
    expect(new Set(incoming.values()).size).toBe(2);
    const winners = results.filter(result => result.actual.ok);
    const losers = results.filter(result => !result.actual.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(winners[0].actual).toMatchObject({ ok: true, row: { id: winners[0].id, d: { status: 'DRAFT' } } });
    expect(losers[0].actual).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(losers[0].actual.row).toBeUndefined();
    const matches = async () => (await snapshot(admin.page)).bulletinStories.filter(row => row.d.bulletinId === bulletinId && row.d.newsId === newsId && !row.d.deletedAt && !row.d.killed);
    await expect.poll(async () => (await matches()).map(row => row.d.status)).toEqual(['APPROVED']);
    const rows = await matches();
    expect(rows[0].id).toBe(winners[0].id);
    await test.info().attach('terminal-create-results', {
      contentType: 'application/json',
      body: JSON.stringify(results.map(({ id, actual }) => ({ id, ok: actual.ok, code: actual.code, persistedStatus: actual.row?.d.status }))),
    });
    expect(rows[0].d.approvals).toHaveLength(1);
    for (const [index, page] of rotated.entries()) {
      const picker = page.locator('#form-page-root');
      if (!results[index].actual.ok) {
        await expect(picker.getByRole('alert')).toContainText('بقيت المواد غير المؤكدة محددة');
        await picker.getByRole('button', { name: 'إلغاء', exact: true }).click();
      }
      // Closing the picker traverses a same-document history entry. Wait for
      // it to settle before reloading, which would otherwise race the traversal.
      await page.waitForFunction(() => !history.state?.nrcsFormPage && !document.body.classList.contains('form-page-open'));
      await page.reload({ timeout: 20_000 });
      await page.getByRole('button', { name: 'من غرفة الأخبار', exact: true }).click();
      const item = page.locator('#form-page-root').getByRole('listitem').filter({ hasText: String(source.d.title) });
      await expect(item).toContainText('موجود في النشرة');
      await expect(item.getByRole('checkbox')).toBeDisabled();
      await page.locator('#form-page-root').getByRole('button', { name: 'إلغاء', exact: true }).click();
    }
    expect(await matches()).toHaveLength(1);
    expect(((await snapshot(denied.page)).bulletinStories || []).filter(row => row.d.bulletinId === bulletinId)).toHaveLength(0);
    expect(errors).toEqual([]);
  } finally {
    release();
    await Promise.allSettled(sessions.map(session => session.close()));
  }
});
