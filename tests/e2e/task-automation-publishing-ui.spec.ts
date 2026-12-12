import { randomUUID } from 'node:crypto';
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
