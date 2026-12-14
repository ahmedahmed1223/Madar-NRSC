import { randomUUID } from 'node:crypto';
import express from 'express';
import { createTestServer, DEMO_PASSWORD, listen } from '../helpers';
import { runScheduledWrites } from '../../src/server/scheduledBusinessWrites';
import { browserBuildDir } from './buildDir';
import { expect, test } from '@playwright/test';
import { enterWorkspace, openSettingsSection, signIn } from './helpers';

const draftEndpoint = '/api/v1/task-rule-drafts';
const runtimeEndpoint = '/api/v1/task-automation';
const headers = { 'X-NRCS-Client': 'web' };
const panelName = 'معاينة مسودات قواعد المهام';

for (const width of [390, 1440]) {
  test(`publishes and disables a synthetic task rule through the real API (${width}px)`, async ({ browser }) => {
    const userSession = await signIn(browser, 'admin@akhbar.tv', { viewport: { width, height: 900 }, serviceWorkers: 'block' });
    const { page } = userSession;
    const draftId = randomUUID();
    const rule = {
      event: 'task.deadline_passed',
      conditions: [{ kind: 'overdue_minutes_at_least', value: 43_200 }],
      actions: ['assignee_reminder'],
    };
    let scope: string | undefined;
    let published = false;
    let publicationId: string | undefined;
    try {
      const data = await page.request.get('/api/v1/data');
      expect(data.ok()).toBe(true);
      const current = (await data.json()).collections.users.find((row: { d: { email: string } }) => row.d.email === 'admin@akhbar.tv');
      expect(current).toBeTruthy();
      const profile = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [{
        c: 'users', op: 'upsert', id: current.id, baseV: current.v,
        d: { ...current.d, stationId: 'gaza', departmentId: 'newsroom' },
      }] } });
      expect(profile.ok(), await profile.text()).toBe(true);
      await page.goto(width === 390 ? '/tasks' : '/settings');
      await enterWorkspace(page);
      const me = await page.request.get('/api/v1/auth/me');
      expect(me.ok()).toBe(true);
      const { user } = await me.json();
      expect(user.stationId).toBe('gaza');
      expect(user.departmentId).toBe('newsroom');

      const created = await page.request.post(`${draftEndpoint}/${draftId}/versions`, {
        headers, data: { requestId: randomUUID(), expectedRevision: 0, rule },
      });
      expect(created.ok()).toBe(true);

      const rehearsal = randomUUID();
      const saved = await page.request.post(`${draftEndpoint}/${rehearsal}/versions`, {
        headers, data: { requestId: randomUUID(), expectedRevision: 0,
          rule: { ...rule, otherwiseActions: ['request_approval'] } },
      });
      expect(saved.ok()).toBe(true);
      const initial = await page.request.get(runtimeEndpoint, { headers });
      expect(initial.ok()).toBe(true);
      const snapshot = (await initial.json()).data;
      scope = snapshot.scope;
      expect(snapshot.publications).toEqual(expect.any(Array));
      expect(snapshot.pending).toEqual(expect.any(Array));
      expect(snapshot.recent).toEqual(expect.any(Array));

      if (width === 390) {
        await page.getByRole('button', { name: 'أتمتة المهام', exact: true }).click();
      } else {
        await openSettingsSection(page, 'قوائم الإنتاج');
      }
      await page.getByText(panelName, { exact: true }).click();
      const panel = page.getByRole('region', { name: panelName });
      const runtime = panel.getByRole('region', { name: 'نشر قواعد الأتمتة ومراجعة الطابور' });
      await expect(runtime.getByRole('heading', { name: 'نشر القواعد ومراجعة الطابور' })).toBeVisible();
      await expect(runtime.getByRole('button', { name: 'تحديث حالة القواعد والطابور' })).toBeVisible();

      await panel.getByRole('combobox', { name: 'المسودة', exact: true }).selectOption(draftId);
      await expect(panel.getByRole('combobox', { name: 'الإصدار المحفوظ' })).toHaveValue('1');
      await runtime.getByRole('button', { name: 'مراجعة نشر الإصدار 1' }).click();
      const publishReview = runtime.getByRole('region', { name: 'مراجعة إجراء أتمتة المهام' });
      await expect(publishReview).toContainText('ضمن حسابك ومحطتك وقسمك الحاليين');
      await expect(publishReview).toContainText('الإصدار 1');
      await panel.getByRole('combobox', { name: 'المسودة', exact: true }).selectOption(rehearsal);
      await expect(runtime.getByText(/هذا الإصدار للمحاكاة فقط/)).toBeVisible();
      await expect(runtime.getByRole('button', { name: 'مراجعة نشر الإصدار 1' })).toHaveCount(0);
      await expect(publishReview).toHaveCount(0);
      await panel.getByRole('combobox', { name: 'المسودة', exact: true }).selectOption(draftId);
      await runtime.getByRole('button', { name: 'مراجعة نشر الإصدار 1' }).click();
      const publishRequestPromise = page.waitForRequest(request => request.url().includes(runtimeEndpoint) && request.method() === 'PUT' && request.postDataJSON()?.action === 'publish');
      await publishReview.getByRole('button', { name: 'تأكيد نشر الإصدار' }).click();
      const publishRequest = await publishRequestPromise;
      publicationId = publishRequest.postDataJSON().requestId;
      published = true;
      await expect(runtime).toContainText('نُشر الإصدار ضمن نطاق حسابك');

      const active = runtime.locator(`[data-publication-id="${publicationId}"]`);
      await expect(active).toContainText('نشطة');
      await active.getByRole('button', { name: 'مراجعة إيقاف هذا الإصدار' }).click();
      const disableReview = runtime.getByRole('region', { name: 'مراجعة إجراء أتمتة المهام' });
      await expect(disableReview).toContainText('الإصدار 1');
      await disableReview.getByRole('button', { name: 'تأكيد إيقاف الإصدار' }).click();
      await expect(runtime).toContainText('أُوقف الإصدار المحدد.');
      const stopped = runtime.locator(`[data-publication-id="${publicationId}"]`);
      await expect(stopped).toContainText('موقوفة');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(userSession.errors).toEqual([]);

      const finalState = await page.request.get(runtimeEndpoint, { headers });
      expect(finalState.ok()).toBe(true);
      const finalSnapshot = (await finalState.json()).data;
      const publication = finalSnapshot.publications.find((item: { id: string }) => item.id === publicationId);
      expect(publication?.disabledAt).toBeTruthy();

      // Supply a full history page plus a final failed attempt without executing a task.
      const recent = Array.from({ length: 21 }, (_, index) => ({
        id: (index + 1).toString(16).padStart(64, '0'), publicationId, draftId, ruleRevision: 1,
        taskId: 'history-' + index, stationId: 'gaza', event: rule.event,
        occurredAt: publication.publishedAt, completedAt: publication.disabledAt, nextAttemptAt: publication.publishedAt,
        attempts: index === 20 ? 3 : 1, result: index === 20 ? 'retry-limit' : 'already-delivered', notifications: 0,
      }));
      await page.route('**/api/v1/task-automation', route => route.request().method() === 'GET'
        ? route.fulfill({ json: { data: { ...finalSnapshot, recent } } }) : route.abort());
      await runtime.getByRole('button', { name: 'تحديث حالة القواعد والطابور' }).click();
      const history = runtime.getByRole('region', { name: 'نتائج تنفيذ قواعد الأتمتة' });
      await expect(history.getByRole('listitem')).toHaveCount(20);
      await history.getByRole('button', { name: 'عرض نتائج أقدم' }).click();
      await expect(history.getByRole('listitem')).toHaveCount(21);
      await expect(history.getByText(/انتهت محاولات إعادة الإرسال/)).toBeVisible();
      expect(userSession.errors).toEqual([]);
    } finally {
      if (published && scope && publicationId) {
        const read = await page.request.get(runtimeEndpoint, { headers });
        if (read.ok()) {
          const current = (await read.json()).data;
          const publication = current.publications.find((item: { id: string }) => item.id === publicationId);
          if (publication && !publication.disabledAt) {
            await page.request.put(runtimeEndpoint, { headers, data: {
              action: 'disable', scope: current.scope, expectedVersion: current.version,
              publicationId, confirmed: true,
            } });
          }
        }
      }
      await userSession.close();
    }
  });
}

test('queues the simulated branch only after independent review and final approval', async ({ browser }) => {
  test.setTimeout(120_000);
  // Give only this isolated app a test environment. The production server is never opted in.
  const instance = await createTestServer();
  const { db, app } = instance;
  app.use(express.static(browserBuildDir));
  app.get('/{*path}', (_req, res) => res.sendFile('index.html', { root: browserBuildDir }));
  const server = await listen(app);
  const context = await browser.newContext({ baseURL: server.baseUrl, viewport: { width: 390, height: 900 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const flag = 'EXPERIMENTAL_TASK_REVIEWED_RUNS';
  const originalFlag = process.env[flag];
  const originalEnv = process.env.NODE_ENV;
  const draftId = randomUUID();
  const taskId = 'reviewed-run-' + randomUUID();
  const title = 'عرض فرع التدريب لمهمة واحدة';
  const rule = { event: 'task.deadline_passed', conditions: [{ kind: 'status_is', value: 'TODO' }],
    actions: ['assignee_reminder'], otherwiseActions: ['department_escalation', 'assignee_reminder'] };
  try {
    process.env.NODE_ENV = 'test';
    delete process.env[flag];
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d,
      departments: [{ id: 'newsroom', name: 'قسم الاختبار', headUserId: 'usr-2' }],
    }, settings.p, null);
    for (const id of ['usr-1', 'usr-2', 'usr-3']) {
      const user = db.getRow('users', id)!;
      db.writeRow('users', id, { ...user.d, role: 'SUPER_ADMIN', stationId: 'gaza', departmentId: 'newsroom' }, user.p, null);
    }
    db.writeRow('tasks', taskId, { id: taskId, title, status: 'IN_PROGRESS', priority: 'NORMAL',
      creatorId: 'usr-1', assigneeId: 'usr-1', stationId: 'gaza', departmentId: 'newsroom',
      dueDate: new Date(Date.now() - 60_000).toISOString() }, 0, 'usr-1');
    const login = await page.request.post('/api/v1/auth/login', { headers, data: { email: 'admin@akhbar.tv', password: DEMO_PASSWORD } });
    expect(login.ok()).toBe(true);
    const created = await page.request.post(draftEndpoint + '/' + draftId + '/versions', {
      headers, data: { requestId: randomUUID(), expectedRevision: 0, rule },
    });
    expect(created.ok()).toBe(true);
    const snapshot = (await (await page.request.get(runtimeEndpoint)).json()).data;
    expect(snapshot.reviewedRunsEnabled).not.toBe(true);
    process.env[flag] = '1';
    const requests: unknown[] = [];
    page.on('request', request => {
      if (request.url().endsWith(runtimeEndpoint) && request.method() === 'PUT') requests.push(request.postDataJSON());
    });
    const notices = () => db.listCollection('notifications').filter(row => row.id.startsWith('task-rule-'));
    await page.goto('/settings');
    await enterWorkspace(page);
    await openSettingsSection(page, 'قوائم الإنتاج');
    await page.getByText(panelName, { exact: true }).click();
    const panel = page.getByRole('region', { name: panelName });
    await panel.getByRole('combobox', { name: 'المسودة', exact: true }).selectOption(draftId);
    await panel.getByRole('combobox', { name: 'مهمة للمحاكاة', exact: true }).selectOption(taskId);
    await panel.getByRole('button', { name: 'معاينة هذا الإصدار' }).click();
    const next = panel.getByRole('button', { name: 'محاكاة الخطوة التالية' });
    const review = panel.getByRole('button', { name: 'مراجعة التنفيذ لمرة واحدة' });
    await next.click();
    await expect(panel.getByText('الخطوة 2 من 2')).toBeVisible();
    await expect(review).toHaveCount(0);
    await next.click();
    await review.click();
    const confirmation = panel.getByRole('region', { name: 'مراجعة إجراء أتمتة المهام' });
    await expect(confirmation).toContainText(title);
    await expect(confirmation).toContainText('المسار البديل');
    await expect(confirmation).toContainText('تذكير المكلّف');
    await expect(confirmation).toContainText('رفع تنبيه إلى القسم');
    expect(requests).toHaveLength(0);
    expect(notices()).toHaveLength(0);
    await confirmation.getByRole('button', { name: 'إرسال طلب المراجعة' }).click();
    await expect(panel.getByText('بانتظار المراجع', { exact: true })).toBeVisible();
    expect(requests).toEqual([expect.objectContaining({ action: 'run-once', draftId, revision: 1, taskId,
      confirmed: true, cursor: expect.stringMatching(/^[a-f0-9]{64}$/), branch: 'otherwise' })]);
    await expect(review).toHaveCount(0);
    const state = async () => (await (await page.request.get(runtimeEndpoint)).json()).data;
    const submitted = await state();
    const publicationId = submitted.publications[0].id;
    expect(submitted.pending).toEqual([]);
    expect(submitted.inbox ?? []).toEqual([]);
    expect(submitted.publications[0].reviewed.stage).toBe('review');
    await runScheduledWrites(db, { job: 'workReminders' });
    expect(notices()).toHaveLength(0);
    for (const [id, stage] of [['usr-2', 'review'], ['usr-3', 'final']] as const) {
      const session = await browser.newContext({ baseURL: server.baseUrl, viewport: { width: stage === 'review' ? 390 : 1440, height: 900 }, serviceWorkers: 'block' });
      try {
        const actor = await session.newPage();
        actor.on('pageerror', error => errors.push(error.message));
        const email = db.getRow('users', id)!.d.email;
        const loginAs = await actor.request.post('/api/v1/auth/login', { headers, data: { email, password: DEMO_PASSWORD } });
        expect(loginAs.ok()).toBe(true);
        await actor.goto('/settings');
        await enterWorkspace(actor);
        await openSettingsSection(actor, 'قوائم الإنتاج');
        await actor.getByText(panelName, { exact: true }).click();
        await expect(actor.getByText('لا توجد مسودات محفوظة لهذا الحساب والمحطة.')).toBeVisible();
        const inbox = actor.getByRole('region', { name: 'طلبات بانتظار قرارك' });
        await expect(inbox).toContainText(title);
        await expect(inbox).toContainText('المسار البديل');
        await expect(inbox).toContainText('رفع تنبيه إلى القسم');
        await expect(inbox).toContainText('تذكير المكلّف');
        await inbox.getByRole('button', { name: 'رفض الطلب' }).click();
        const decision = actor.getByRole('region', { name: 'مراجعة إجراء أتمتة المهام' });
        await expect(decision.getByRole('button', { name: 'تأكيد الرفض' })).toBeVisible();
        await decision.getByRole('button', { name: 'إلغاء المراجعة' }).click();
        await inbox.getByRole('button', { name: stage === 'review' ? 'إحالة للاعتماد النهائي' : 'اعتماد التنفيذ' }).click();
        await expect(decision).toContainText(title);
        const request = actor.waitForRequest(req => req.url().endsWith(runtimeEndpoint) && req.method() === 'PUT');
        await decision.getByRole('button', { name: stage === 'review' ? 'تأكيد الإحالة' : 'تأكيد الاعتماد النهائي' }).click();
        expect((await request).postDataJSON()).toMatchObject({ action: 'decide', decision: 'approve', stage, publicationId, confirmed: true });
        await expect(decision).toHaveCount(0);
        await expect(inbox.getByText(title, { exact: true })).toHaveCount(0);
        expect(await actor.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        const current = await state();
        expect(current.publications[0].reviewed.reviewer.userId).toBe('usr-2');
        await panel.getByRole('button', { name: 'تحديث حالة القواعد والطابور' }).click();
        if (stage === 'review') {
          await expect(panel.getByText('بانتظار الاعتماد النهائي', { exact: true })).toBeVisible();
          expect(current.pending).toEqual([]);
          await runScheduledWrites(db, { job: 'workReminders' });
          expect(notices()).toHaveLength(0);
        } else {
          expect(current.publications[0].reviewed.finalApprover.userId).toBe('usr-3');
          expect(current.pending).toHaveLength(1);
        }
      } finally { await session.close(); }
    }
    await expect(panel.getByText('بانتظار التنفيذ لمرة واحدة', { exact: true })).toBeVisible();
    expect(notices()).toHaveLength(0);
    await runScheduledWrites(db, { job: 'workReminders' });
    expect((await state()).pending[0]).toMatchObject({ completedSteps: 1, delivered: 1 });
    await runScheduledWrites(db, { job: 'workReminders' });
    expect(notices().map(row => row.d.userId).sort()).toEqual(['usr-1', 'usr-2']);
    expect(notices().every(row => row.d.inAppOnly)).toBe(true);
    await panel.getByRole('button', { name: 'تحديث حالة القواعد والطابور' }).click();
    const history = panel.getByRole('region', { name: 'نتائج تنفيذ قواعد الأتمتة' });
    await expect(history.getByRole('listitem')).toHaveCount(1);
    await expect(history).toContainText(title);
    await expect(history).toContainText('المسار البديل · اكتمل التنفيذ');
    await expect(history).toContainText('إشعارات 2');
    expect(errors).toEqual([]);
  } finally {
    if (originalFlag === undefined) delete process.env[flag]; else process.env[flag] = originalFlag;
    if (originalEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = originalEnv;
    await context.close();
    await server.close();
    instance.close();
  }
});
