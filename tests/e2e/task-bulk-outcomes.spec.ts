import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('bulk task priority gives each task an honest outcome and retries only the rejected task', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const specs = [
    { id: 'bulk-outcome-first', title: 'اختبار نتيجة المهمة الأولى', priority: 'NORMAL' },
    { id: 'bulk-outcome-retry', title: 'اختبار نتيجة المهمة الثانية', priority: 'NORMAL' },
    { id: 'bulk-outcome-noop', title: 'اختبار نتيجة المهمة الثالثة', priority: 'HIGH' },
  ];
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const setup = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: specs.map(task => ({
      c: 'tasks', op: 'upsert', id: task.id, d: { ...task, creatorId: user.id, assigneeId: user.id,
        status: 'TODO', dueDate: '2036-06-01T12:00:00Z' },
    })) } });
    expect((await setup.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true, true]);
    const data = await (await page.request.get('/api/v1/data')).json();
    const writes: string[] = [];
    let rejectOnce = true;
    await page.route('**/api/v1/data/sync', async route => {
      const { ops } = route.request().postDataJSON() as { ops: { c: string; id: string }[] };
      const matching = ops.filter(op => op.c === 'tasks' && specs.some(task => task.id === op.id));
      writes.push(...matching.map(op => op.id));
      if (rejectOnce && matching.some(op => op.id === specs[1].id)) {
        rejectOnce = false;
        return route.fulfill({ json: { rev: data.rev, dbId: data.dbId, results: ops.map(op => ({
          ok: false, code: 'CONFLICT', message: 'رفض اختباري', current: data.collections.tasks.find((row: { id: string }) => row.id === op.id),
        })) } });
      }
      return route.continue();
    });
    await page.goto('/tasks');
    await page.getByRole('group', { name: 'طريقة العرض' }).getByRole('button', { name: 'قائمة', exact: true }).click();
    const list = page.getByRole('region', { name: 'قائمة المهام' });
    const selection = (index: number) => list.getByRole('checkbox', { name: 'تحديد المهمة: ' + specs[index].title, exact: true });
    for (const index of [0, 1, 2]) await selection(index).check();
    await list.getByRole('button', { name: 'تغيير الأولوية', exact: true }).click();
    const result = list.getByRole('region', { name: 'نتائج التحديث الجماعي للمهام' });
    await expect(result).toBeVisible();
    const line = (index: number) => result.getByRole('listitem').filter({ hasText: specs[index].title });
    await expect(line(0)).toContainText('تم التحديث');
    await expect(line(1)).toContainText('لم يؤكد الخادم التحديث');
    await expect(line(2)).toContainText('القيمة مطبقة أصلًا');
    await expect(selection(0)).not.toBeChecked();
    await expect(selection(1)).toBeChecked();
    await expect(selection(2)).not.toBeChecked();
    await result.getByRole('button', { name: 'إعادة محاولة غير المؤكد فقط', exact: true }).click();
    await expect(line(1)).toContainText('تم التحديث');
    await expect(line(0)).toContainText('تم التحديث');
    await expect(line(2)).toContainText('القيمة مطبقة أصلًا');
    await expect(selection(1)).not.toBeChecked();
    expect(writes.sort()).toEqual([specs[0].id, specs[1].id, specs[1].id].sort());
    const confirmed = await (await page.request.get('/api/v1/data')).json();
    expect(confirmed.collections.tasks.filter((row: { id: string }) => specs.some(task => task.id === row.id))
      .map((row: { d: { priority: string } }) => row.d.priority)).toEqual(['HIGH', 'HIGH', 'HIGH']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await page.unroute('**/api/v1/data/sync');
    await close();
  }
});

test('bulk task status explains an unmet requirement without writing or offering retry', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  const id = 'bulk-outcome-blocked-requirement';
  const title = 'اختبار سبب تعطل المهمة';
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const [settings] = collections.settings;
    const setup = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'settings', op: 'upsert', id: settings.id, baseV: settings.v, d: { ...settings.d,
        taskWorkflow: { ...settings.d.taskWorkflow, requireBlockedReason: true } } },
      { c: 'tasks', op: 'upsert', id, d: { id, title, creatorId: user.id, assigneeId: user.id,
        priority: 'NORMAL', status: 'TODO', dueDate: '2036-06-01T12:00:00Z' } },
    ] } });
    expect((await setup.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true]);
    let rowWrites = 0;
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().endsWith('/api/v1/data/sync')) {
        rowWrites += (req.postDataJSON().ops as { c: string; id: string }[])
          .filter(op => op.c === 'tasks' && op.id === id).length;
      }
    });
    await page.goto('/tasks');
    await page.getByRole('group', { name: 'طريقة العرض' }).getByRole('button', { name: 'قائمة', exact: true }).click();
    const list = page.getByRole('region', { name: 'قائمة المهام' });
    const selection = list.getByRole('checkbox', { name: 'تحديد المهمة: ' + title, exact: true });
    await selection.check();
    await list.getByRole('combobox', { name: 'حالة جماعية' }).selectOption('BLOCKED');
    await list.getByRole('button', { name: 'تغيير الحالة', exact: true }).click();
    const result = list.getByRole('region', { name: 'معاينة تغيير الحالة' });
    await expect(result.getByRole('listitem').filter({ hasText: title })).toContainText('يلزم تحديد سبب التعطّل.');
    await expect(result.getByRole('button', { name: 'تأكيد تغيير الحالة' })).toBeDisabled();
    await expect(selection).toBeChecked();
    expect(rowWrites).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const search = page.getByRole('searchbox', { name: 'بحث في المهام', exact: true });
    await search.fill('تضييق نطاق النتائج');
    await expect(result).toHaveCount(0);
    await search.clear();
    await expect(selection).not.toBeChecked();
    await expect(result).toHaveCount(0);
  } finally {
    await close();
  }
});

for (const committedBeforeLoss of [true, false]) test(`reviews ten statuses, bounds changes, and verifies loss ${committedBeforeLoss ? 'after commit' : 'before sending'} without writing`, async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const segment = committedBeforeLoss ? 'بعد الحفظ' : 'قبل الحفظ';
  const prefix = 'اختبار معاينة جماعية ' + segment;
  const specs = Array.from({ length: 10 }, (_, i) => ({
    id: 'bulk-review-' + (committedBeforeLoss ? 'after-' : 'before-') + i, title: prefix + ' ' + i,
    status: i < 2 ? 'TODO' : 'IN_PROGRESS',
  }));
  const statusOf = (index: number) => async () => {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const task = collections.tasks.find((row: { id: string }) => row.id === specs[index].id);
    return { version: task.v, status: task.d.status, title: task.d.title };
  };
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const setup = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: specs.map(task => ({
      c: 'tasks', op: 'upsert', id: task.id, d: { ...task, creatorId: user.id, assigneeId: user.id,
        priority: 'NORMAL', dueDate: '2036-06-01T12:00:00Z' },
    })) } });
    expect((await setup.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual(specs.map(() => true));
    const old = await statusOf(0)();
    const pending = await statusOf(1)();
    const writes: { id: string; baseV: number; requestId: string }[] = [];
    let changed = false;
    let lost = false;
    await page.route('**/api/v1/data/sync', async route => {
      const { ops } = route.request().postDataJSON();
      const matching = ops.filter((op: { c: string; id: string }) => op.c === 'tasks' && specs.some(task => task.id === op.id));
      writes.push(...matching.map(({ id, baseV, requestId }: { id: string; baseV: number; requestId: string }) => ({ id, baseV, requestId })));
      if (!changed && matching.some((op: { id: string }) => op.id === specs[0].id)) {
        changed = true;
        const { collections } = await (await page.request.get('/api/v1/data')).json();
        const row = collections.tasks.find((task: { id: string }) => task.id === specs[0].id);
        const intervening = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
          ops: [{ c: 'tasks', op: 'upsert', id: row.id, baseV: row.v, d: { ...row.d, title: 'تعديل بين المعاينة والحفظ' } }],
        } });
        expect((await intervening.json()).results[0].ok).toBe(true);
        const rejected = await route.fetch();
        expect((await rejected.json()).results[0]).toMatchObject({ ok: false, code: 'CONFLICT' });
        return route.fulfill({ response: rejected });
      }
      if (!lost && matching.some((op: { id: string }) => op.id === specs[1].id)) {
        lost = true;
        if (committedBeforeLoss) {
          const committed = await route.fetch();
          expect((await committed.json()).results[0].ok).toBe(true);
        }
        return route.abort();
      }
      return route.continue();
    });
    await page.goto('/tasks');
    await page.getByRole('group', { name: 'طريقة العرض' }).getByRole('button', { name: 'قائمة', exact: true }).click();
    await page.getByRole('searchbox', { name: 'بحث في المهام', exact: true }).fill(prefix);
    const list = page.getByRole('region', { name: 'قائمة المهام' });
    for (const item of specs) await list.getByRole('checkbox', { name: 'تحديد المهمة: ' + item.title, exact: true }).check();
    // Exercise the entire preview, send, read-only verification and receipt replay
    // on a mobile engine with AbortController but without native signal combinators.
    if (committedBeforeLoss) await page.evaluate(() => {
      for (const method of ['timeout', 'any']) Object.defineProperty(AbortSignal, method, { configurable: true, value: undefined });
    });
    await list.getByRole('button', { name: 'تغيير الحالة', exact: true }).click();
    const preview = list.getByRole('region', { name: 'معاينة تغيير الحالة' });
    await expect(preview.getByRole('status')).toContainText('2 قابلة للمحاولة · 8 حالتها مطبقة');
    await expect(preview.getByRole('listitem')).toHaveCount(10);
    expect(writes).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('w07-preview-390.png') });
    await preview.getByRole('button', { name: 'تأكيد تغيير الحالة' }).click();
    await expect(preview.getByRole('listitem').filter({ hasText: specs[1].title })).toContainText('لم يؤكد الخادم التحديث');
    expect(await statusOf(0)()).toEqual({ version: old.version + 1, status: 'TODO', title: 'تعديل بين المعاينة والحفظ' });
    const expectedBeforeRetry = committedBeforeLoss ? { ...pending, version: pending.version + 1, status: 'IN_PROGRESS' } : pending;
    expect(await statusOf(1)()).toEqual(expectedBeforeRetry);
    const unknown = preview.getByRole('listitem').filter({ hasText: specs[1].title });
    await preview.getByRole('button', { name: /تحقّق من (الحالة الحالية|غير المؤكد فقط)/ }).click();
    const verification = committedBeforeLoss ? 'الحالة الحالية مطابقة دون إقرار لهذه المحاولة' : 'الحالة الحالية غير مطابقة';
    await expect(unknown).toContainText(new RegExp(verification + '|تأكّد التحديث'));
    expect(writes).toHaveLength(2);
    await expect(unknown).toContainText(verification);
    expect(await statusOf(1)()).toEqual(expectedBeforeRetry);
    await preview.getByRole('button', { name: 'إعادة إرسال غير المؤكد' }).click();
    expect(writes).toHaveLength(2);
    await preview.getByRole('button', { name: 'تأكيد إعادة الإرسال' }).click();
    await expect(unknown).toContainText('تأكّد التحديث');
    expect(writes).toHaveLength(3);
    expect(writes.find(op => op.id === specs[0].id)).toMatchObject({ baseV: old.version });
    expect(writes.filter(op => op.id === specs[1].id)).toEqual([writes.find(op => op.id === specs[1].id), writes.find(op => op.id === specs[1].id)]);
    expect(await statusOf(1)()).toEqual({ ...pending, version: pending.version + 1, status: 'IN_PROGRESS' });
  } finally {
    await page.unroute('**/api/v1/data/sync');
    await close();
  }
});

test('removes reviewed task titles when real station permission is revoked before confirmation', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const producer = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  const page = producer.page;
  const id = 'bulk-review-revoked';
  const title = 'عنوان مهمة يفقد نطاقها أثناء المعاينة';
  const getData = async () => (await admin.page.request.get('/api/v1/data')).json();
  const write = async (c: string, id: string, d: unknown, baseV?: number) => {
    const res = await admin.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{ c, id, d, baseV, op: 'upsert' }] },
    });
    expect((await res.json()).results[0]).toMatchObject({ ok: true });
  };
  let prior: unknown;
  let changed = false;
  try {
    const adminId = (await (await admin.page.request.get('/api/v1/auth/me')).json()).user.id;
    const actorId = (await (await page.request.get('/api/v1/auth/me')).json()).user.id;
    const { collections } = await getData();
    const settings = collections.settings[0];
    prior = settings.d.moduleAccess;
    await write('tasks', id, { id, title, creatorId: adminId, assigneeId: actorId, stationId: 'gaza',
      status: 'TODO', priority: 'NORMAL', dueDate: '2036-06-01T12:00:00Z' });
    const baseline = (await getData()).collections.tasks.find((row: { id: string }) => row.id === id);
    let sends = 0;
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().endsWith('/api/v1/data/sync'))
        sends += req.postDataJSON().ops.filter((op: { c: string; id: string }) => op.c === 'tasks' && op.id === id).length;
    });
    await page.goto('/tasks');
    await page.getByRole('group', { name: 'طريقة العرض' }).getByRole('button', { name: 'قائمة', exact: true }).click();
    // The earlier cases share this demo database; the new task need not be on page one.
    await page.getByRole('searchbox', { name: 'بحث في المهام', exact: true }).fill(title);
    const list = page.getByRole('region', { name: 'قائمة المهام' });
    const selection = list.getByRole('checkbox', { name: 'تحديد المهمة: ' + title, exact: true });
    await expect(selection).toBeVisible();
    await selection.check();
    await list.getByRole('button', { name: 'تغيير الحالة', exact: true }).click();
    const preview = list.getByRole('region', { name: 'معاينة تغيير الحالة' });
    await expect(preview.getByRole('listitem').filter({ hasText: title })).toContainText('قابلة للمحاولة');
    await expect(preview.getByRole('button', { name: 'تأكيد تغيير الحالة' })).toBeEnabled();
    await preview.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('w07-preview-1440.png') });
    await write('settings', settings.id, { ...settings.d, moduleAccess: { ...settings.d.moduleAccess,
      tasks: { mode: 'everyone', scopes: [{ stationId: 'gaza', mode: 'selected', audiences: [{ userIds: [adminId] }] }] },
    } }, settings.v);
    changed = true;
    const denied = await page.request.post('/api/v1/data/references', {
      headers: { 'X-NRCS-Client': 'web' }, data: { collection: 'tasks', ids: [id] },
    });
    expect((await denied.json()).rows).toEqual([]);
    await expect(preview.getByText(title, { exact: true })).toHaveCount(0);
    await expect(preview.locator('button:not(:disabled)').filter({ hasText: 'تأكيد تغيير الحالة' })).toHaveCount(0);
    expect(sends).toBe(0);
    const server = (await getData()).collections.tasks.find((row: { id: string }) => row.id === id);
    expect({ v: server.v, status: server.d.status }).toEqual({ v: baseline.v, status: 'TODO' });
  } finally {
    if (changed) {
      const settings = (await getData()).collections.settings[0];
      await write('settings', settings.id, { ...settings.d, moduleAccess: prior || {} }, settings.v);
    }
    await producer.close();
    await admin.close();
  }
});

test('SPA navigation during a pending bulk status send stops later rows', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const specs = ['a', 'b'].map(suffix => ({ id: 'bulk-nav-' + suffix, title: 'معاينة مغادرة الدفعة ' + suffix }));
  let release = () => {};
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const setup = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: specs.map(task => ({
      c: 'tasks', op: 'upsert', id: task.id, d: { ...task, creatorId: user.id, assigneeId: user.id,
        status: 'TODO', priority: 'NORMAL', dueDate: '2036-06-01T12:00:00Z' },
    })) } });
    expect((await setup.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true]);
    const writes: string[] = [];
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/v1/data/sync', async route => {
      const matching = route.request().postDataJSON().ops.filter((op: { id: string; c: string }) =>
        op.c === 'tasks' && specs.some(task => task.id === op.id));
      if (!matching.length) return route.continue();
      writes.push(...matching.map((op: { id: string }) => op.id));
      if (writes.length === 1) { await held; return route.abort().catch(() => {}); }
      return route.continue();
    });
    await page.goto('/tasks');
    await page.evaluate(() => { document.documentElement.dataset.bulkReviewPage = 'original'; });
    await page.getByRole('group', { name: 'طريقة العرض' }).getByRole('button', { name: 'قائمة', exact: true }).click();
    await page.getByRole('searchbox', { name: 'بحث في المهام', exact: true }).fill('معاينة مغادرة الدفعة');
    const list = page.getByRole('region', { name: 'قائمة المهام' });
    for (const item of specs) await list.getByRole('checkbox', { name: 'تحديد المهمة: ' + item.title, exact: true }).check();
    await list.getByRole('button', { name: 'تغيير الحالة', exact: true }).click();
    const preview = list.getByRole('region', { name: 'معاينة تغيير الحالة' });
    await preview.getByRole('button', { name: 'تأكيد تغيير الحالة' }).click();
    await expect.poll(() => writes.length).toBe(1);
    await openNav(page, 'ملاحظاتي');
    await expect(page).toHaveURL(/\/personal-notes/);
    expect(await page.evaluate(() => document.documentElement.dataset.bulkReviewPage)).toBe('original');
    await expect(preview).toHaveCount(0);
    const next = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/api/v1/data/sync') &&
      req.postDataJSON().ops.some((op: { c: string; id: string }) => op.c === 'tasks' &&
        specs.some(task => task.id === op.id && task.id !== writes[0])), { timeout: 800 });
    release();
    await expect(next).rejects.toThrow(/Timeout/);
    const result = await (await page.request.get('/api/v1/data')).json();
    expect(result.collections.tasks.filter((r: { id: string }) => specs.some(t => t.id === r.id))
      .map((r: { d: { status: string } }) => r.d.status)).toEqual(['TODO', 'TODO']);
    expect(writes).toHaveLength(1);
  } finally {
    release();
    await page.unroute('**/api/v1/data/sync');
    await close();
  }
});

test('a status filter does not hide bulk receipts or prevent a confirmed replay', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const prefix = 'نتائج دفعة حالة مفلترة';
  const tasks = [
    { id: 'bulk-filter-receipt', title: prefix + ' أ' },
    { id: 'bulk-filter-confirmed', title: prefix + ' ب' },
  ];
  const headers = { 'X-NRCS-Client': 'web' };
  const attempts: { id: string; requestId: string; baseV: number; resultV?: number }[] = [];
  const versions = async () => {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    return tasks.map(({ id }) => {
      const row = collections.tasks.find((item: { id: string }) => item.id === id);
      return { v: row.v, status: row.d.status, history: row.d.statusHistory?.length ?? 0 };
    });
  };
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const initial = await page.request.post('/api/v1/data/sync', { headers, data: { ops: tasks.map(task => ({
      c: 'tasks', op: 'upsert', id: task.id, d: { ...task, creatorId: user.id, assigneeId: user.id,
        status: 'TODO', priority: 'NORMAL', dueDate: '2036-06-01T12:00:00Z' },
    })) } });
    expect((await initial.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true]);
    const baseline = await versions();
    await page.goto('/tasks');
    await page.getByRole('group', { name: 'طريقة العرض' }).getByRole('button', { name: 'قائمة', exact: true }).click();
    await page.getByRole('searchbox', { name: 'بحث في المهام', exact: true }).fill(prefix);
    const list = page.getByRole('region', { name: 'قائمة المهام' });
    await list.getByRole('combobox', { name: 'تصفية عمود حالة المهمة' }).selectOption('TODO');
    const selection = (title: string) => list.getByRole('checkbox', { name: 'تحديد المهمة: ' + title, exact: true });
    for (const { title } of tasks) await selection(title).check();
    await page.route('**/api/v1/data/sync', async route => {
      const { ops } = route.request().postDataJSON();
      const index = ops.findIndex((op: { c: string; id: string }) => op.c === 'tasks' && tasks.some(task => task.id === op.id));
      if (index < 0) return route.continue();
      const { id, requestId, baseV } = ops[index];
      const response = await route.fetch();
      const result = (await response.json()).results[index];
      const drop = id === tasks[0].id && !attempts.some(attempt => attempt.id === id);
      attempts.push({ id, requestId, baseV, resultV: result.row?.v });
      return drop ? route.abort('connectionreset') : route.fulfill({ response });
    });
    await list.getByRole('button', { name: 'تغيير الحالة', exact: true }).click();
    const preview = list.getByRole('region', { name: 'معاينة تغيير الحالة' });
    const line = (index: number) => preview.getByRole('listitem').filter({ hasText: tasks[index].title });
    await preview.getByRole('button', { name: 'تأكيد تغيير الحالة' }).click();
    await expect.poll(() => attempts.length).toBe(2);
    for (const { title } of tasks) await expect(selection(title)).toHaveCount(0);
    await expect(line(1)).toContainText('تأكّد التحديث');
    await expect(line(0)).toContainText('لم يؤكد الخادم التحديث');
    await preview.getByRole('button', { name: 'تحقّق من الحالة الحالية' }).click();
    await expect(line(0)).toContainText('الحالة الحالية مطابقة دون إقرار لهذه المحاولة');
    expect(attempts).toHaveLength(2);
    await preview.getByRole('button', { name: 'إعادة إرسال غير المؤكد' }).click();
    await preview.getByRole('button', { name: 'تأكيد إعادة الإرسال' }).click();
    await expect(line(0)).toContainText('تأكّد التحديث');
    const replays = attempts.filter(attempt => attempt.id === tasks[0].id);
    expect(replays).toHaveLength(2);
    expect(replays[0]).toEqual({ id: tasks[0].id, requestId: expect.any(String), baseV: baseline[0].v, resultV: baseline[0].v + 1 });
    expect(replays[1]).toEqual(replays[0]);
    expect(attempts.filter(attempt => attempt.id === tasks[1].id)).toHaveLength(1);
    expect(await versions()).toEqual(baseline.map(({ v, history }) => ({ v: v + 1, status: 'IN_PROGRESS', history: history + 1 })));
  } finally {
    await page.unroute('**/api/v1/data/sync');
    await close();
  }
});
