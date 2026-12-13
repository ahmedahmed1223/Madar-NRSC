import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('typed unified search cannot reveal a revoked cached task after reassignment', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const member = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  const page = member.page;
  const headers = { 'X-NRCS-Client': 'web' };
  const former = 'g03-typed-previous-task';
  const permitted = 'g03-typed-permitted-task';
  const oldTitle = 'اسم التكليف السابق الزقنبرون';
  const newTitle = 'اسم التكليف الجديد المحمي';
  const permittedTitle = 'متابعة المراسلة المتاحة زلمبروت';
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
      await upsert('tasks', id, { id, title, stationId: 'gaza', assigneeId: memberId, assigneeName: 'علامة خاصة للمراسل', creatorId: adminId, status: 'TODO', priority: 'NORMAL', relatedEntityTitle: 'وسم خاص غير معروض في البحث' });
      await page.goto('/tasks/' + id);
      await expect(page.getByRole('button', { name: 'التفاصيل والتسليم', exact: true })).toBeVisible();
    }
    await openNav(page, 'الرئيسية');
    const openLauncher = () => page.keyboard.press('Control+k');
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    const option = (title: string) => launcher.getByRole('option').filter({ hasText: title });
    const query = launcher.getByRole('combobox', { name: 'بحث في الأخبار والبرامج والحلقات والضيوف والمهام', exact: true });
    await openLauncher();
    await query.fill(oldTitle);
    await expect(option(oldTitle)).toBeVisible();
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
    const dbId = (await (await page.request.get('/api/v1/data')).json()).dbId;
    const typed = (query: string, scope = { userId: memberId, dbId }) => page.request.post('/api/v1/data/task-launcher-search', {
      headers, data: { query, scope },
    });
    expect((await typed(oldTitle, { userId: adminId, dbId })).status()).toBe(409);
    expect((await typed(oldTitle, { userId: memberId, dbId: dbId + '-other' })).status()).toBe(409);
    expect(await (await typed(oldTitle)).json()).toMatchObject({ hits: [], scope: { userId: memberId, dbId } });
    expect(await (await typed('وسم خاص غير معروض في البحث')).json()).toMatchObject({ hits: [] });
    const permittedResult = await (await typed(permittedTitle)).json();
    expect(permittedResult.hits).toEqual([{ id: permitted, title: permittedTitle, status: 'TODO', assignee: expect.any(String) }]);
    // Previously rendered option must be refused on current server authorization.
    await option(oldTitle).click();
    await expect(launcher.getByText(/لا نتائج لـ/)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(backgroundPath);
    await page.keyboard.press('Escape');
    await page.evaluate(({ memberId, oldTitle }) => {
      localStorage.setItem('nrcs-recent-searches:global:' + memberId, JSON.stringify([oldTitle]));
    }, { memberId, oldTitle });
    // Capture the first value exposed on reopen, before a delayed reset could hide it.
    await openLauncher();
    expect(await query.inputValue()).toBe('');
    await expect(launcher.getByRole('button', { name: oldTitle, exact: true })).toHaveCount(0);
    await query.fill(oldTitle);
    await expect(query).toHaveValue(oldTitle);
    await expect(launcher.getByText(/لا نتائج لـ/)).toBeVisible();
    await expect(option(oldTitle)).toHaveCount(0);
    await expect(launcher.getByText(/المسند إليه:/)).toHaveCount(0);
    await expect(launcher.getByText('مطلوبة', { exact: true })).toHaveCount(0);
    await expect(launcher.getByRole('button', { name: /المهام.*[١1]/ })).toHaveCount(0);
    await query.fill('الزقنبرو');
    await expect(launcher.getByText('الزقنبرون', { exact: true })).toHaveCount(0);
    let started = () => {};
    const requesting = new Promise<void>(resolve => { started = resolve; });
    const held = new Promise<void>(resolve => { releaseHeld = resolve; });
    let holdOnce = true;
    await page.route('**/api/v1/data/task-launcher-search', async route => {
      if (holdOnce && route.request().postDataJSON()?.query === permittedTitle) {
        holdOnce = false;
        const response = await route.fetch();
        started();
        await held;
        await route.fulfill({ response }).catch(() => {});
        return;
      }
      await route.continue();
    });
    await query.fill(permittedTitle);
    await requesting;
    await query.fill(oldTitle);
    await expect(launcher.getByText(/لا نتائج لـ/)).toBeVisible();
    releaseHeld();
    await expect(option(permittedTitle)).toHaveCount(0);
    const markerTitle = 'لا يجوز إظهار عنوان من مساحة أخرى';
    for (const scope of [{ userId: adminId, dbId }, { userId: memberId, dbId: dbId + '-other' }]) {
      const foreignQuery = scope.userId === adminId ? 'سياق الحساب الأجنبي' : 'سياق قاعدة البيانات الأخرى';
      await query.fill('');
      const foreignResponse = page.waitForResponse(response =>
        response.url().endsWith('/api/v1/data/task-launcher-search') &&
        response.request().postDataJSON()?.query === foreignQuery,
      );
      const foreignTest = async (route: import('@playwright/test').Route) => {
        if (route.request().postDataJSON()?.query !== foreignQuery) return route.fallback();
        await route.fulfill({ json: { success: true, query: foreignQuery, scope, hits: [
          { id: former, title: markerTitle, status: 'TODO', assignee: 'اسم الحساب الأجنبي' },
        ] } });
      };
      await page.route('**/api/v1/data/task-launcher-search', foreignTest);
      await query.fill(foreignQuery);
      await foreignResponse;
      await expect(launcher.getByText(/لا نتائج لـ/)).toBeVisible();
      await expect(option(markerTitle)).toHaveCount(0);
      await page.unroute('**/api/v1/data/task-launcher-search', foreignTest);
    }
    await query.fill(permittedTitle);
    await expect(option(permittedTitle)).toBeVisible();
    await page.context().setOffline(true);
    await expect(option(permittedTitle)).toHaveCount(0);
    await page.context().setOffline(false);
    await expect(option(permittedTitle)).toBeVisible();
    await expect(option(newTitle)).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe(backgroundPath);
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

test('connected Arabic task search opens a later authorized result without projecting a restricted match', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const member = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = member;
  const headers = { 'X-NRCS-Client': 'web' };
  const storedTerm = 'مِرْصادُ الأُفُق';
  const queryText = 'مرصاد الافق';
  const hiddenTitle = storedTerm + ' خاص بالمحطة الأخرى';
  const getSettings = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections.settings[0];
  const save = async (ops: object[]) => {
    const response = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops } });
    expect(response.ok()).toBe(true);
    expect((await response.json()).results).toMatchObject(ops.map(() => ({ ok: true })));
  };
  let original: Record<string, unknown> | undefined;
  try {
    const adminId = (await (await admin.page.request.get('/api/v1/auth/me')).json()).user.id;
    const memberId = (await (await page.request.get('/api/v1/auth/me')).json()).user.id;
    const settings = await getSettings();
    original = settings.d.moduleAccess || {};
    await save([{ c: 'settings', id: settings.id, baseV: settings.v, op: 'upsert',
      d: { ...settings.d, moduleAccess: { ...original,
        tasks: { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'selected', audiences: [{ userIds: [adminId] }] }] },
      } },
    }]);
    const task = (id: string, title: string, stationId: string, assigneeId: string) => ({
      c: 'tasks', id, op: 'upsert', d: { id, title, stationId, assigneeId, creatorId: adminId, status: 'TODO', priority: 'NORMAL' },
    });
    const allowed = Array.from({ length: 43 }, (_, i) => task(
      'w11-live-task-' + i, storedTerm + ' مهمة ' + String(i).padStart(2, '0'), 'gaza', memberId,
    ));
    await save([...allowed, task('w11-private-station-task', hiddenTitle, 'beirut', adminId)]);
    await page.reload();
    await expect(page.locator('main')).toBeVisible();
    await page.keyboard.press('Control+k');
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    const query = launcher.getByRole('combobox', { name: 'بحث في الأخبار والبرامج والحلقات والضيوف والمهام', exact: true });
    const list = launcher.getByRole('listbox');
    const options = list.getByRole('option');
    const reply = page.waitForResponse(response => response.url().endsWith('/api/v1/data/task-launcher-search') &&
      response.request().postDataJSON()?.query === queryText);
    await query.fill(queryText);
    const response = await reply;
    expect(response.ok()).toBe(true);
    const data = await response.json() as { hits: { id: string; title: string }[] };
    expect(data.hits.map(hit => hit.id).sort()).toEqual(allowed.map(item => item.id).sort());
    expect(data.hits.some(hit => hit.title === hiddenTitle)).toBe(false);
    await expect(options).toHaveCount(40);
    const later = data.hits[41];
    const laterOption = options.filter({ has: page.getByText(later.title, { exact: true }) });
    await expect(laterOption).toHaveCount(0);
    await launcher.getByRole('button', { name: /عرض المزيد من النتائج/ }).click();
    await expect(options).toHaveCount(43);
    await expect(list.getByText(hiddenTitle, { exact: true })).toHaveCount(0);
    await expect(laterOption).toBeVisible();
    const writes: string[] = [];
    page.on('request', request => {
      if (request.url().endsWith('/api/v1/data/sync')) writes.push(request.url());
    });
    await laterOption.click();
    await expect(page).toHaveURL(new RegExp('/tasks/' + later.id + '$'));
    await expect(page.getByRole('button', { name: 'التفاصيل والتسليم', exact: true })).toBeVisible();
    expect(writes).toEqual([]);
  } finally {
    if (original) {
      const settings = await getSettings();
      await save([{ c: 'settings', id: settings.id, baseV: settings.v, op: 'upsert', d: { ...settings.d, moduleAccess: original } }]);
    }
    await member.close();
    await admin.close();
  }
});
