import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const resumeLabel = 'متابعة المهمة السابقة';

async function installSyntheticRecorder(page: Page) {
  await page.addInitScript(() => {
    let trackStops = 0;
    Object.defineProperty(window, 'mockVoiceStopCount', { get: () => trackStops });
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true, value: async () => ({ getTracks: () => [{ stop: () => { trackStops++; } }] }),
    });
    class TestRecorder {
      static isTypeSupported() { return true; }
      mimeType = 'audio/webm';
      state = 'inactive';
      onstop?: () => void;
      ondataavailable?: (event: { data: Blob }) => void;
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        const data = new Blob(['synthetic-audio-bytes'], { type: this.mimeType });
        queueMicrotask(() => { this.ondataavailable?.({ data }); this.onstop?.(); });
      }
    }
    Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: TestRecorder });
  });
}
const syntheticStops = (page: Page) => page.evaluate(() => Number(Reflect.get(window, 'mockVoiceStopCount')));

for (const width of [1440, 390]) {
  const id = `scoped-task-resume-${width}`;
  const title = `متابعة مهمة الوردية ${width}`;
  test(`explicit task resume is fresh and read-only on ${width}px`, async ({ browser }, info) => {
    const { page } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width, height: 844 } });
    try {
      const result = await page.request.post('/api/v1/data/sync', {
        headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{ c: 'tasks', id, op: 'upsert', d: { id, title, assigneeId: 'usr-1', status: 'TODO', priority: 'NORMAL' } }] },
      });
      expect((await result.json()).results[0].ok).toBe(true);
      await page.goto('/tasks');
      await page.getByRole('button', { name: 'قائمة', exact: true }).click();
      if (width === 1440) await page.getByRole('combobox', { name: 'ترتيب المهام' }).selectOption('PRIORITY');
      if (width === 1440) await page.getByRole('button', { name: 'عرض التفاصيل بجانب القائمة' }).click();
      await page.getByRole('button', { name: title, exact: true }).click();
      const panel = page.getByRole(width === 1440 ? 'region' : 'dialog', { name: title, exact: true });
      await expect(panel).toBeVisible();
      await page.reload();
      await expect(panel).toHaveCount(0);
      const resume = page.getByRole('button', { name: resumeLabel });
      await expect(resume).toBeVisible({ timeout: 4_000 });
      if (width === 1440) await page.getByRole('combobox', { name: 'ترتيب المهام' }).selectOption('DUE');
      await page.screenshot({ path: info.outputPath('saved-task-context.png') });
      const scopedReads: unknown[] = [];
      const mutations: string[] = [];
      page.on('request', request => {
        if (request.url().includes('/api/v1/data/references') && request.postDataJSON().scope) scopedReads.push(request.postDataJSON());
        if (request.url().endsWith('/api/v1/data/sync')) mutations.push(request.url());
      });
      await resume.click();
      await expect(panel).toBeVisible();
      expect(scopedReads).toEqual([expect.objectContaining({ collection: 'tasks', ids: [id], scope: { userId: 'usr-1', dbId: expect.any(String) } })]);
      expect(mutations).toEqual([]);
      if (width === 1440) await expect(page.getByRole('combobox', { name: 'ترتيب المهام' })).toHaveValue('PRIORITY');
      await panel.getByRole('button', { name: 'إغلاق تفاصيل المهمة' }).click();
      await page.reload();
      await expect(resume).toHaveCount(0);
    } finally {
      await page.context().close();
    }
  });
}

test('local references cannot cross actor, DB or station and an unsafe response renders no task', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const reporter = await signIn(browser, 'reporter@akhbar.tv');
  const page = admin.page;
  const csrf = { 'X-NRCS-Client': 'web' };
  const id = 'scope-mismatch-resume';
  const title = 'مهمة محلية لا تُستعاد من قاعدة أخرى';
  const foreignTitle = 'عنوان مهمة من مساحة أخرى';
  const prefix = 'madar:tasks:resume:v1:';
  try {
    const save = await page.request.post('/api/v1/data/sync', { headers: csrf, data: { ops: [
      { c: 'tasks', id, op: 'upsert', d: { id, title, assigneeId: 'usr-1', status: 'TODO', priority: 'NORMAL' } },
    ] } });
    expect((await save.json()).results[0].ok).toBe(true);
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'قائمة', exact: true }).click();
    await page.getByRole('button', { name: title, exact: true }).click();
    const saved = await page.evaluate(prefix => {
      const key = Object.keys(localStorage).find(item => item.startsWith(prefix))!;
      return { key, value: localStorage.getItem(key)! };
    }, prefix);
    expect(JSON.parse(saved.value)).toEqual({ id, view: 'LIST', sort: 'FOLLOW_UP', split: false });

    await reporter.page.evaluate(({ key, value }) => localStorage.setItem(key, value), saved);
    await reporter.page.goto('/tasks');
    await expect(reporter.page.getByRole('heading', { name: 'المهام', exact: true })).toBeVisible();
    await expect(reporter.page.getByRole('button', { name: resumeLabel })).toHaveCount(0);

    await page.evaluate(({ key, value, prefix }) => {
      const [user, db, station] = JSON.parse(key.slice(prefix.length));
      localStorage.removeItem(key);
      localStorage.setItem(prefix + JSON.stringify([user, db + '-other', station]), value);
      localStorage.setItem(prefix + JSON.stringify([user, db, 'another-station']), value);
    }, { ...saved, prefix });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'المهام', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: resumeLabel })).toHaveCount(0);
    await page.evaluate(({ key, value }) => localStorage.setItem(key, value), saved);

    await page.route('**/api/v1/data/references', async route => {
      const body = route.request().postDataJSON();
      if (body.scope && body.ids[0] === id) {
        await route.fulfill({ json: { success: true, rows: [{ c: 'tasks', id, d: { id, title: foreignTitle } }],
          scope: { userId: body.scope.userId, dbId: 'other-database' } } });
      } else await route.continue();
    });
    await page.reload();
    await page.getByRole('button', { name: resumeLabel }).click();
    await expect(page.getByText('المهمة السابقة لم تعد متاحة.', { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText(foreignTitle, { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: resumeLabel })).toHaveCount(0);
  } finally {
    await reporter.page.context().close();
    await page.context().close();
  }
});

test('reassignment to a restricted station invalidates an opened and a saved task context', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const member = await signIn(browser, 'reporter@akhbar.tv');
  const page = member.page;
  await installSyntheticRecorder(page);
  const id = 'restricted-station-task-resume';
  const firstTitle = 'تكليف في محطة غزة قبل إعادة التعيين';
  const newTitle = 'عنوان سري بعد إعادة التعيين';
  const csrf = { 'X-NRCS-Client': 'web' };
  const stored = async (c: string, id: string) =>
    (await (await admin.page.request.get('/api/v1/data')).json()).collections[c].find((row: { id: string }) => row.id === id);
  const upsert = async (c: string, id: string, d: unknown, baseV = 0) => {
    const result = await admin.page.request.post('/api/v1/data/sync', { headers: csrf, data: { ops: [
      { c, id, d, op: 'upsert', baseV },
    ] } });
    expect((await result.json()).results[0]).toMatchObject({ ok: true });
  };
  let original: Record<string, unknown> | undefined;
  try {
    const adminId = (await (await admin.page.request.get('/api/v1/auth/me')).json()).user.id;
    const reporterId = (await (await page.request.get('/api/v1/auth/me')).json()).user.id;
    const settings = await stored('settings', 'singleton');
    original = settings.d;
    await upsert('settings', 'singleton', { ...original, moduleAccess: { ...settings.d.moduleAccess,
      tasks: { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'selected', audiences: [{ userIds: [adminId] }] }] },
    } }, settings.v);
    await upsert('tasks', id, { id, title: firstTitle, stationId: 'gaza', assigneeId: reporterId, creatorId: adminId, status: 'TODO', priority: 'NORMAL' });
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'قائمة', exact: true }).click();
    await page.getByRole('button', { name: firstTitle, exact: true }).click();
    await page.reload();
    const resume = page.getByRole('button', { name: resumeLabel });
    await resume.click();
    const panel = page.getByRole('dialog', { name: firstTitle, exact: true });
    await expect(panel).toBeVisible();
    const uploads: string[] = [];
    page.on('request', request => { if (request.url().endsWith('/api/v1/work/upload')) uploads.push(request.url()); });
    await panel.getByRole('button', { name: 'تسجيل ملاحظة صوتية' }).click();
    await expect(panel.getByRole('button', { name: 'إيقاف التسجيل' })).toBeVisible();

    const current = await stored('tasks', id);
    await upsert('tasks', id, { ...current.d, title: newTitle, stationId: 'beirut', assigneeId: adminId }, current.v);
    const lookup = await page.request.post('/api/v1/data/references', { headers: csrf, data: { collection: 'tasks', ids: [id] } });
    expect((await lookup.json()).rows).toEqual([]);
    await expect(panel).toHaveCount(0, { timeout: 4_500 });
    await expect.poll(() => syntheticStops(page)).toBe(1);
    await expect(page.locator('audio')).toHaveCount(0);
    expect(uploads).toEqual([]);
    await expect(page.getByRole('dialog', { name: newTitle, exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'المهام', exact: true })).toBeVisible();
    await expect(resume).toHaveCount(0);
  } finally {
    if (original) {
      const settings = await stored('settings', 'singleton');
      await upsert('settings', 'singleton', { ...settings.d, moduleAccess: original.moduleAccess || {} }, settings.v);
    }
    await member.page.context().close();
    await admin.page.context().close();
  }
});

test('the restored split drawer hides task details while a revision check is waiting', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  await installSyntheticRecorder(page);
  const id = 'pending-recheck-task-resume';
  const title = 'عنوان يجب حجبه حتى يكتمل الفحص';
  const csrf = { 'X-NRCS-Client': 'web' };
  const create = async (taskId: string, name: string) => {
    const response = await page.request.post('/api/v1/data/sync', { headers: csrf, data: { ops: [
      { c: 'tasks', id: taskId, op: 'upsert', d: { id: taskId, title: name, assigneeId: 'usr-1', status: 'TODO', priority: 'NORMAL' } },
    ] } });
    expect((await response.json()).results[0].ok).toBe(true);
  };
  let release = () => {};
  try {
    await create(id, title);
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'قائمة', exact: true }).click();
    await page.getByRole('button', { name: 'عرض التفاصيل بجانب القائمة' }).click();
    await page.getByRole('button', { name: title, exact: true }).click();
    await page.reload();
    await page.getByRole('button', { name: resumeLabel }).click();
    const pane = page.getByRole('region', { name: title, exact: true });
    await expect(pane).toBeVisible();
    await pane.getByRole('button', { name: 'إضافة رابط تسليم' }).click();
    await pane.getByRole('textbox', { name: 'اسم رابط التسليم' }).fill('مسودة رابط لا تُرسل تلقائيًا');
    const uploads: string[] = [];
    page.on('request', request => { if (request.url().endsWith('/api/v1/work/upload')) uploads.push(request.url()); });
    await pane.getByRole('button', { name: 'تسجيل ملاحظة صوتية' }).click();
    await expect(pane.getByRole('button', { name: 'إيقاف التسجيل' })).toBeVisible();
    const hold = new Promise<void>(resolve => { release = resolve; });
    let held = false;
    await page.route('**/api/v1/data/references', async route => {
      const body = route.request().postDataJSON();
      if (body.scope && body.ids[0] === id) {
        held = true;
        await hold;
      }
      await route.continue();
    });
    await create(id + '-unrelated', 'مهمة مستقلة لتحديث مراجعة الخادم');
    await expect.poll(() => held, { timeout: 4500 }).toBe(true);
    await expect(pane).toHaveCount(0, { timeout: 1500 });
    await expect(page.getByRole('status').filter({ hasText: 'جارٍ التحقق من صلاحية عرض المهمة' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'اسم رابط التسليم' })).toHaveCount(0);
    await expect(page.locator('audio')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'إرفاق التسجيل' })).toHaveCount(0);
    await expect.poll(() => syntheticStops(page)).toBe(1);
    // The underlying authorized list is unaffected by masking the drawer.
    await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();
    release();
    await expect(pane).toBeVisible();
    await expect(pane.getByRole('textbox', { name: 'اسم رابط التسليم' })).toHaveValue('مسودة رابط لا تُرسل تلقائيًا');
    await expect(pane.getByLabel('معاينة الملاحظة الصوتية')).toBeVisible();
    await expect(pane.getByRole('button', { name: 'إرفاق التسجيل' })).toBeVisible();
    await expect(pane.getByRole('button', { name: 'إيقاف التسجيل' })).toHaveCount(0);
    expect(uploads).toEqual([]);
    await expect(page.getByRole('dialog', { name: title, exact: true })).toHaveCount(0);
  } finally {
    release();
    await page.context().close();
  }
});
