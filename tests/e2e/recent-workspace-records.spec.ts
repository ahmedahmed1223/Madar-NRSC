import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('launcher resumes a record opened from its own screen without storing its title', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.keyboard.press('Control+k');
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    await expect(launcher.getByRole('status').filter({ hasText: 'لا توجد سجلات مفتوحة حديثًا' })).toBeVisible();
    await page.keyboard.press('Escape');
    await openNav(page, 'الأخبار');
    await page.locator('button[title="تحرير الخبر"]').first().click();
    const headline = page.locator('#news-headline-input');
    await expect(headline).not.toHaveValue('');
    const title = await headline.inputValue();
    const pathname = new URL(page.url()).pathname;
    const id = decodeURIComponent(pathname.split('/').at(-1) || '');
    expect(id).not.toBe('');
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage)
      .filter(key => key.startsWith('nrcs-recent-records:'))
      .flatMap(key => JSON.parse(localStorage.getItem(key) || '[]'))))
      .toEqual([{ kind: 'news', id }]);
    await openNav(page, 'الرئيسية');
    await page.reload();
    await expect(page.locator('main')).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(launcher.getByText('فتح مؤخراً', { exact: true })).toBeVisible();
    const recent = launcher.getByRole('option').filter({ hasText: title });
    await expect(recent).toHaveCount(1);
    await recent.click();
    await expect(headline).toHaveValue(title);
    await expect.poll(() => new URL(page.url()).pathname).toBe(pathname);
    await openNav(page, 'الرئيسية');
    await page.keyboard.press('Control+k');
    await launcher.getByRole('button', { name: 'مسح السجل' }).click();
    await expect(launcher.getByText('فتح مؤخراً', { exact: true })).toHaveCount(0);
    await expect(launcher.getByRole('status').filter({ hasText: 'لا توجد سجلات مفتوحة حديثًا' })).toBeVisible();
  } finally {
    await close();
  }
});

test('a saved task in the launcher cannot reveal its cached name after reassignment; a permitted sibling remains', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const member = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  const page = member.page;
  const headers = { 'X-NRCS-Client': 'web' };
  const former = 'g03-previous-task';
  const permitted = 'g03-permitted-task';
  const oldTitle = 'اسم التكليف السابق المحمي';
  const newTitle = 'اسم التكليف الجديد المحمي';
  const permittedTitle = 'التكليف الآخر المتاح';
  const getData = async () => (await admin.page.request.get('/api/v1/data')).json();
  const upsert = async (c: string, id: string, d: unknown, baseV = 0) => {
    const response = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [{ c, id, d, baseV, op: 'upsert' }] } });
    expect((await response.json()).results[0]).toMatchObject({ ok: true });
  };
  let original: Record<string, unknown> | undefined;
  let releaseHeld = () => {};
  try {
    const adminId = (await (await admin.page.request.get('/api/v1/auth/me')).json()).user.id;
    const memberId = (await (await page.request.get('/api/v1/auth/me')).json()).user.id;
    const settings = (await getData()).collections.settings[0];
    original = settings.d;
    await upsert('settings', settings.id, { ...settings.d, moduleAccess: { ...settings.d.moduleAccess,
      tasks: { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'selected', audiences: [{ userIds: [adminId] }] }] },
    } }, settings.v);
    for (const [id, title] of [[former, oldTitle], [permitted, permittedTitle]]) {
      await upsert('tasks', id, { id, title, stationId: 'gaza', assigneeId: memberId, creatorId: adminId, status: 'TODO', priority: 'NORMAL' });
      await page.goto('/tasks/' + id);
      await expect(page.getByRole('button', { name: 'التفاصيل والتسليم', exact: true })).toBeVisible();
    }
    await openNav(page, 'الرئيسية');
    const openLauncher = () => page.keyboard.press('Control+k');
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    const option = (title: string) => launcher.getByRole('option').filter({ hasText: title });
    const firstProof = page.waitForResponse(response => response.url().endsWith('/api/v1/data/references') &&
      response.request().postDataJSON()?.ids?.[0] === former);
    await openLauncher();
    await expect(option(oldTitle)).toBeVisible();
    const priorAllowed = await (await firstProof).json();
    expect(priorAllowed.rows.map((row: { id: string }) => row.id)).toEqual([former]);
    await expect(option(permittedTitle)).toBeVisible();
    const backgroundPath = new URL(page.url()).pathname;
    const writes: string[] = [];
    page.on('request', request => { if (request.url().endsWith('/api/v1/data/sync')) writes.push(request.url()); });
    // Preserve the previous authorized cache while the change feed is delayed.
    // Fresh reference reads still reach the real server.
    await page.route('**/api/v1/data/changes?*', route => route.abort());
    const record = (await getData()).collections.tasks.find((row: { id: string }) => row.id === former);
    await upsert('tasks', former, { ...record.d, title: newTitle, stationId: 'beirut', assigneeId: adminId }, record.v);
    const data = await (await page.request.post('/api/v1/data/references', { headers, data: { collection: 'tasks', ids: [former, permitted] } })).json();
    expect(data.rows.map((row: { id: string }) => row.id)).toEqual([permitted]);
    // Selecting an unexpired, previously authorized option is not a grant.
    await option(oldTitle).click();
    await expect(launcher).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(backgroundPath);
    await expect(option(oldTitle)).toHaveCount(0);
    await page.keyboard.press('Escape');
    let observedHold = () => {};
    const startedHold = new Promise<void>(resolve => { observedHold = resolve; });
    const held = new Promise<void>(resolve => { releaseHeld = resolve; });
    let injectOnce = true;
    await page.route('**/api/v1/data/references', async route => {
      if (injectOnce && route.request().postDataJSON()?.ids?.[0] === former) {
        injectOnce = false;
        observedHold();
        await held;
        await route.fulfill({ json: priorAllowed }).catch(() => {});
        return;
      }
      await route.continue();
    });
    await openLauncher();
    await startedHold;
    await expect(option(permittedTitle)).toBeVisible({ timeout: 3_000 });
    await expect(option(oldTitle)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await openLauncher();
    await expect(option(permittedTitle)).toBeVisible();
    releaseHeld(); // Old, once-authorized response is stale after closing and reopening.
    await expect(option(oldTitle)).toHaveCount(0);
    await expect(option(newTitle)).toHaveCount(0);
    await page.context().setOffline(true);
    await expect(option(permittedTitle)).toHaveCount(0);
    await page.context().setOffline(false);
    await expect(option(permittedTitle)).toBeVisible();
    await expect(option(oldTitle)).toHaveCount(0);
    await option(permittedTitle).click();
    await expect(page).toHaveURL(new RegExp('/tasks/' + permitted + '$'));
    await expect(page.getByRole('button', { name: 'التفاصيل والتسليم', exact: true })).toBeVisible();
    expect(writes).toEqual([]);
  } finally {
    releaseHeld();
    if (original) {
      const settings = (await getData()).collections.settings[0];
      await upsert('settings', settings.id, { ...settings.d, moduleAccess: original.moduleAccess || {} }, settings.v);
    }
    await page.context().setOffline(false);
    await member.close();
    await admin.close();
  }
});
