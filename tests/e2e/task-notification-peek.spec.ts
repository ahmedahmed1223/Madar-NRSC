import { expect, test, type Page } from '@playwright/test';
import { DEMO_PASSWORD, signIn } from './helpers';

const csrf = { 'X-NRCS-Client': 'web' };
const panelName = 'معاينة المهمة';
const snapshotTitle = 'عنوان قديم سري غير صالح للعرض';
const snapshotBody = 'وصف قديم سري لا يُستخدم في المعاينة';
const title = 'عنوان المهمة المحمّل من الخادم';

async function createFixture(admin: Pick<Page, 'request'>, user: Page, suffix: string, link?: string) {
  const { user: actor } = await (await admin.request.get('/api/v1/auth/me')).json();
  const { user: recipient } = await (await user.request.get('/api/v1/auth/me')).json();
  const id = 'peek-task-' + suffix;
  const task = {
    id, title, description: 'تفاصيل خاصة لا تظهر في المعاينة', assigneeId: recipient.id, creatorId: actor.id,
    status: 'TODO', priority: 'NORMAL', dueDate: '2036-06-01T12:00:00Z',
  };
  const notice = {
    id: 'peek-notice-' + suffix, userId: recipient.id, title: snapshotTitle, message: snapshotBody,
    type: 'TASK', category: 'assignment', linkUrl: link || '/tasks/' + id, isRead: false, createdAt: new Date().toISOString(),
  };
  const response = await admin.request.post('/api/v1/data/sync', { headers: csrf, data: { ops: [
    { c: 'tasks', op: 'upsert', id, d: task },
    { c: 'notifications', op: 'upsert', id: notice.id, d: notice },
  ] } });
  const { results } = await response.json();
  expect(results.map((row: { ok: boolean }) => row.ok)).toEqual([true, true]);
  return { id, notice };
}

async function snapshot(page: Pick<Page, 'request'>, collection: string, id: string) {
  const { collections } = await (await page.request.get('/api/v1/data')).json();
  return collections[collection].find((row: { id: string }) => row.id === id);
}

test('at 390px the task peek fetches a scoped fresh record without moving, mutating or exposing the snapshot', async ({ browser }, testInfo) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  // These intercepted reference reads must reach page.route in WebKit as well.
  const mobile = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  let release = () => {};
  try {
    const { id, notice } = await createFixture(admin.page, mobile.page, 'mobile');
    const page = mobile.page;
    let requested = 0;
    const paused = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/v1/data/references', async route => {
      const body = route.request().postDataJSON();
      if (body.collection === 'tasks' && body.ids[0] === id && ++requested === 1) await paused;
      await route.continue();
    });
    await page.goto('/alerts');
    const history = page.getByRole('region', { name: 'الإشعارات والتنبيهات', exact: true });
    const trigger = history.getByRole('button', { name: panelName, exact: true }).last();
    await expect(trigger).toBeVisible({ timeout: 4500 });
    await expect(history.getByText(snapshotTitle)).toHaveCount(0);
    await expect(history.getByText(snapshotBody)).toHaveCount(0);
    await expect(history.getByText(title)).toHaveCount(0);
    const before = await snapshot(admin.page, 'tasks', id);
    await trigger.click();
    const panel = history.getByRole('region', { name: panelName, exact: true });
    await expect(panel.getByRole('status')).toContainText('جارٍ التحقق من المهمة');
    expect(await panel.getByRole('button', { name: 'فتح المهمة' }).count()).toBe(0);
    release();
    await expect(panel.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(panel).toContainText('مطلوبة');
    await expect(panel).toContainText('موعد التسليم');
    await expect(panel.locator('dt:has-text("تاريخ الإنشاء") + dd time')).toHaveAttribute('datetime', before.d.createdAt);
    await expect(panel.getByText('تفاصيل خاصة لا تظهر في المعاينة')).toHaveCount(0);
    await expect(page).toHaveURL(/\/alerts$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await snapshot(admin.page, 'tasks', id)).v).toBe(before.v);
    expect((await snapshot(page, 'notifications', notice.id)).d.isRead).toBe(false);
    await page.screenshot({ path: testInfo.outputPath('quick-peek-mobile.png') });
    await panel.getByRole('button', { name: 'فتح المهمة', exact: true }).click();
    await expect(page).toHaveURL(new RegExp('/tasks/' + id + '$'));
    expect((await snapshot(page, 'notifications', notice.id)).d.isRead).toBe(false);
  } finally {
    release();
    await mobile.close();
    await admin.close();
  }
});

test('desktop keeps keyboard focus and removes the open preview and historic titles after permission is revoked', async ({ browser }, testInfo) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const reporter = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  let settings: any;
  const setModules = async (moduleAccess: any) => {
    const current = await snapshot(admin.page, 'settings', 'singleton');
    const res = await admin.page.request.post('/api/v1/data/sync', { headers: csrf, data: { ops: [{
      c: 'settings', op: 'upsert', id: current.id, baseV: current.v, d: { ...current.d, moduleAccess },
    }] } });
    expect((await res.json()).results[0]).toMatchObject({ ok: true });
  };
  try {
    const { id } = await createFixture(admin.page, reporter.page, 'desktop');
    const page = reporter.page;
    await page.goto('/alerts');
    const history = page.getByRole('region', { name: 'الإشعارات والتنبيهات', exact: true });
    const trigger = history.getByRole('button', { name: panelName, exact: true }).last();
    await expect(trigger).toBeVisible();
    await trigger.focus();
    await trigger.press('Enter');
    const panel = history.getByRole('region', { name: panelName, exact: true });
    await expect(panel.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await page.screenshot({ path: testInfo.outputPath('quick-peek-desktop.png') });
    await trigger.press('Escape');
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.press('Space');
    await expect(panel.getByRole('heading', { name: title, exact: true })).toBeVisible();

    settings = (await snapshot(admin.page, 'settings', 'singleton')).d.moduleAccess;
    await setModules({ ...settings, tasks: { mode: 'disabled' } });
    const response = await page.request.post('/api/v1/data/references', { headers: csrf, data: { collection: 'tasks', ids: [id] } });
    expect(response.status()).toBe(403);
    await expect(panel.getByRole('heading', { name: title, exact: true })).toHaveCount(0);
    await expect(history.getByText(snapshotTitle)).toHaveCount(0);
    await expect(history.getByText(snapshotBody)).toHaveCount(0);
    await expect(history.getByRole('button', { name: /عنوان قديم سري/ })).toHaveCount(0);
    const search = history.getByRole('searchbox', { name: 'بحث في الإشعارات' });
    await search.fill(snapshotTitle);
    await expect(history.getByText('لا إشعارات تطابق البحث.')).toBeVisible();
  } finally {
    if (settings !== undefined) await setModules(settings);
    else {
      const current = await snapshot(admin.page, 'settings', 'singleton');
      if (current?.d.moduleAccess?.tasks?.mode === 'disabled') await setModules({});
    }
    await reporter.close();
    await admin.close();
  }
});


test('a temporary error can retry; missing and malformed task links do not expose task names or navigation', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const owner = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const gone = await createFixture(admin.page, owner.page, 'missing', '/tasks/missing-quick-peek-target');
    const invalid = await createFixture(admin.page, owner.page, 'malformed', '/tasks/missing-quick-peek-target/extra');
    const page = owner.page;
    let failedOnce = false;
    await page.route('**/api/v1/data/references', async route => {
      const body = route.request().postDataJSON();
      if (body.ids?.[0] === 'missing-quick-peek-target' && !failedOnce) {
        failedOnce = true;
        await route.fulfill({ status: 503, json: { error: 'رسالة خادم خاصة لا تُعرض' } });
      } else await route.continue();
    });
    await page.goto('/alerts');
    const history = page.getByRole('region', { name: 'الإشعارات والتنبيهات', exact: true });
    const noticeRow = (id: string) => history.locator('li').filter({ has: page.locator('#notification-history-title-' + id) });
    const goneRow = noticeRow(gone.notice.id);
    await goneRow.getByRole('button', { name: panelName, exact: true }).click();
    const panel = goneRow.getByRole('region', { name: panelName, exact: true });
    await expect(panel.getByText('تعذّر تحميل المعاينة.')).toBeVisible();
    await expect(history.getByText('رسالة خادم خاصة لا تُعرض')).toHaveCount(0);
    await panel.getByRole('button', { name: 'إعادة المحاولة' }).click();
    await expect(panel.getByText('معاينة المهمة غير متاحة.')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'فتح المهمة' })).toHaveCount(0);
    await expect(noticeRow(invalid.notice.id).getByText('إشعار مهمة', { exact: true })).toBeVisible();
    await expect(noticeRow(invalid.notice.id).getByRole('button', { name: panelName })).toHaveCount(0);
    await expect(history.getByText(snapshotTitle)).toHaveCount(0);
  } finally {
    await owner.close();
    await admin.close();
  }
});

test('a station rebinding hides an already open preview even when the incremental task record is suppressed', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const viewer = await signIn(browser, 'reporter@akhbar.tv');
  const set = async (c: string, id: string, d: any, v: number) => {
    const response = await admin.page.request.post('/api/v1/data/sync', { headers: csrf, data: { ops: [
      { c, id, d, op: 'upsert', baseV: v },
    ] } });
    expect((await response.json()).results[0]).toMatchObject({ ok: true });
  };
  let previous: any;
  try {
    const fixture = await createFixture(admin.page, viewer.page, 'station-rebind');
    const actor = (await (await admin.page.request.get('/api/v1/auth/me')).json()).user.id;
    const initial = await snapshot(admin.page, 'tasks', fixture.id);
    await set('tasks', fixture.id, { ...initial.d, stationId: 'gaza' }, initial.v);

    const settings = await snapshot(admin.page, 'settings', 'singleton');
    previous = settings.d;
    await set('settings', 'singleton', { ...previous, moduleAccess: { ...previous.moduleAccess,
      tasks: { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'selected', audiences: [{ userIds: [actor] }] }] },
    } }, settings.v);

    const page = viewer.page;
    await page.goto('/alerts');
    const history = page.getByRole('region', { name: 'الإشعارات والتنبيهات', exact: true });
    const row = history.locator('li').filter({ has: page.locator('#notification-history-title-' + fixture.notice.id) });
    const trigger = row.getByRole('button', { name: panelName, exact: true });
    await trigger.click();
    const panel = row.getByRole('region', { name: panelName, exact: true });
    await expect(panel.getByRole('heading', { name: title, exact: true })).toBeVisible();
    const before = await (await page.request.get('/api/v1/data')).json();
    const authorized = await snapshot(admin.page, 'tasks', fixture.id);
    await set('tasks', fixture.id, { ...authorized.d, stationId: 'beirut' }, authorized.v);

    const references = await page.request.post('/api/v1/data/references', { headers: csrf, data: { collection: 'tasks', ids: [fixture.id] } });
    expect((await references.json()).rows).toEqual([]);
    const changes = await (await page.request.get('/api/v1/data/changes?since=' + before.rev + '&access=' + encodeURIComponent(before.access))).json();
    expect(changes.reset).toBe(false);
    expect(changes.changes).not.toContainEqual(expect.objectContaining({ c: 'tasks', id: fixture.id }));
    await expect(panel.getByText('معاينة المهمة غير متاحة.')).toBeVisible({ timeout: 4500 });
    await expect(panel.getByRole('heading', { name: title, exact: true })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'فتح المهمة', exact: true })).toHaveCount(0);
  } finally {
    if (previous) {
      const settings = await snapshot(admin.page, 'settings', 'singleton');
      await set('settings', 'singleton', { ...settings.d, moduleAccess: previous.moduleAccess || {} }, settings.v);
    }
    await viewer.close();
    await admin.close();
  }
});

test('never renders or opens an exact-id response produced under a different workspace', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const viewer = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  const foreignTitle = 'سر من قاعدة مختلفة بنفس المعرف';
  try {
    const fixture = await createFixture(admin.page, viewer.page, 'different-context');
    const page = viewer.page;
    await page.route('**/api/v1/data/references', async route => {
      const body = route.request().postDataJSON();
      if (body.collection !== 'tasks' || body.ids[0] !== fixture.id) return route.continue();
      const response = await route.fetch();
      const json = await response.json();
      for (const row of json.rows) row.d.title = foreignTitle;
      await route.fulfill({ response, json: { ...json, scope: { userId: fixture.notice.userId, dbId: 'foreign-db-produced-response' } } });
    });
    await page.goto('/alerts');
    const row = page.locator('li').filter({ has: page.locator('#notification-history-title-' + fixture.notice.id) });
    await row.getByRole('button', { name: panelName, exact: true }).click();
    const panel = row.getByRole('region', { name: panelName, exact: true });
    await expect(panel.getByText('معاينة المهمة غير متاحة.')).toBeVisible();
    await expect(panel.getByText(foreignTitle)).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'فتح المهمة', exact: true })).toHaveCount(0);
  } finally {
    await viewer.close();
    await admin.close();
  }
});

test('revocation during a keyboard deep-link check stays in the inbox and returns focus to the preview', async ({ browser, request }) => {
  const login = await request.post('/api/v1/auth/login', {
    headers: csrf, data: { email: 'admin@akhbar.tv', password: DEMO_PASSWORD },
  });
  expect(login.ok()).toBe(true);
  const admin = { request };
  const viewer = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  let release = () => {};
  try {
    const fixture = await createFixture(admin, viewer.page, 'open-after-revocation');
    const page = viewer.page;
    await page.goto('/alerts');
    const history = page.getByRole('region', { name: 'الإشعارات والتنبيهات', exact: true });
    const row = history.locator('li').filter({ has: page.locator('#notification-history-title-' + fixture.notice.id) });
    const trigger = row.getByRole('button', { name: panelName, exact: true });
    await trigger.click();
    const panel = row.getByRole('region', { name: panelName, exact: true });
    await expect(panel.getByRole('heading', { name: title, exact: true })).toBeVisible();
    const open = panel.getByRole('button', { name: 'فتح المهمة', exact: true });
    const hold = new Promise<void>(resolve => { release = resolve; });
    let notifyStarted = () => {};
    const started = new Promise<void>(resolve => { notifyStarted = resolve; });
    let first = true;
    await page.route('**/api/v1/data/references', async route => {
      const body = route.request().postDataJSON();
      if (first && body.collection === 'tasks' && body.ids[0] === fixture.id) {
        first = false;
        notifyStarted();
        await hold;
      }
      await route.continue().catch(() => { /* Request may have been superseded after revocation. */ });
    });

    await open.focus();
    await open.press('Enter');
    await started;
    await expect(panel.getByRole('status')).toContainText('جارٍ التحقق');
    await expect(panel.getByText(title, { exact: true })).toHaveCount(0);
    const task = await snapshot(admin, 'tasks', fixture.id);
    const response = await request.post('/api/v1/data/sync', { headers: csrf, data: { ops: [{
      c: 'tasks', op: 'delete', id: fixture.id, baseV: task.v,
    }] } });
    expect((await response.json()).results[0]).toMatchObject({ ok: true });
    release();

    await expect(panel.getByRole('status')).toHaveText('معاينة المهمة غير متاحة.');
    await expect(page).toHaveURL(/\/alerts$/);
    await expect(history.getByText(title, { exact: true })).toHaveCount(0);
    await expect(open).toHaveCount(0);
    expect((await snapshot(page, 'notifications', fixture.notice.id)).d.isRead).toBe(false);
    await expect(trigger).toBeFocused({ timeout: 1500 });
    await trigger.press('Escape');
    await expect(panel).toBeHidden();
  } finally {
    release();
    // This journey opens no editor or edit lease; don’t mask the test error during cleanup.
    await viewer.page.context().close();
  }
});
