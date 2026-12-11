import { expect, request as requestContext, test } from '@playwright/test';
import { DEMO_PASSWORD, signIn } from './helpers';

const csrf = { 'X-NRCS-Client': 'web' };
const requestTitle = 'طلب لمراجعة الحلقة المؤرشفة';
const staleTitle = 'عنوان حلقة قديم لا يعرض في الطلب';
const foreignTitle = 'حلقة خاصة من قاعدة أخرى';
const buttonName = 'فتح الحلقة المرتبطة';

for (const width of [1440, 390]) {
  test(`request opens the exact authorized off-page episode at ${width}px`, async ({ browser }, info) => {
    const requestId = 'request-linked-old-episode-t09-' + width;
    const { page } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width, height: 844 }, serviceWorkers: 'block' });
    const admin = await requestContext.newContext({ storageState: await page.context().storageState(), baseURL: new URL(page.url()).origin });
    try {
      const add = async (ops: unknown[]) => {
        const response = await admin.post('/api/v1/data/sync', { headers: csrf, data: { ops } });
        expect(response.ok()).toBe(true);
        const { results } = await response.json();
        expect(results.filter((item: { ok: boolean }) => !item.ok)).toEqual([]);
      };
      const read = async () => (await (await admin.get('/api/v1/data')).json()).collections;
      const seed = (await read()).episodes[0].d;
      const all = Array.from({ length: 106 }, (_, i) => ({
        ...seed,
        id: 't09-old-linked-episode-' + width + '-' + i,
        title: 'الحلقة الدقيقة المحمّلة ' + i,
        episodeNumber: 200 + i,
        description: '',
        status: 'PLANNING',
        rundown: [],
        guests: [],
        questions: [],
      }));
      await add(all.map(d => ({ c: 'episodes', id: d.id, op: 'upsert', d })));
      const bootstrapped = new Set((await read()).episodes.map((row: { id: string }) => row.id));
      const target = all.find(item => !bootstrapped.has(item.id));
      expect(target).toBeDefined();
      const viewOnly = width === 1440;
      const producer = (await read()).users.find((row: { id: string }) => row.id === 'usr-4');
      await add([{ c: 'requests', id: requestId, op: 'upsert', d: { id: requestId,
        type: viewOnly ? 'GENERAL' : 'MONTAGE', ...(viewOnly ? { departmentId: 'production', addressedToId: producer.id } : {}),
        priority: 'NORMAL', title: requestTitle, link: { kind: 'episode', episodeId: target!.id, title: staleTitle },
      } }]);
      if (viewOnly) {
        // Use a real view-only account so the ordinary episode route never acquires an edit lock.
        await add([{ c: 'users', id: producer.id, op: 'upsert', baseV: producer.v, d: { ...producer.d,
          customPermissions: ['episodes.view', '!episodes.edit', '!rundown.edit', '!rundown.reorder', '!rundown.presenter_teleprompter'],
        } }]);
        const login = await page.request.post('/api/v1/auth/login', { headers: csrf, data: { email: producer.d.email, password: DEMO_PASSWORD } });
        expect(login.ok()).toBe(true);
      }
      await page.goto('/requests/' + requestId);
      const row = page.getByRole('article').filter({ has: page.getByRole('heading', { name: requestTitle }) });
      await expect(row).toBeVisible();
      const trigger = row.getByRole('button', { name: buttonName });
      await expect(trigger).toBeVisible({ timeout: 4000 });
      await expect(row.getByText(staleTitle)).toHaveCount(0);
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('request-link.png') });
      const writes: string[] = [];
      page.on('request', request => {
        if (!request.url().endsWith('/api/v1/data/sync')) return;
        const ops = (request.postDataJSON()?.ops || []) as { c: string }[];
        if (viewOnly || ops.some(op => op.c === 'requests' || op.c === 'episodes')) writes.push(request.url());
      });
      await page.route('**/api/v1/data/references', async route => {
        const body = route.request().postDataJSON();
        if (body.collection === 'episodes' && body.scope) {
          await route.fulfill({ json: { success: true, scope: { ...body.scope, dbId: 'not-this-db' },
            rows: [{ c: 'episodes', id: target!.id, d: { ...target, title: foreignTitle }, v: 1000, p: 0 }] } });
        } else await route.continue();
      });
      await trigger.click();
      await expect(row.getByText('الحلقة المرتبطة غير متاحة.', { exact: true })).toBeVisible();
      await expect(page).toHaveURL(new RegExp('/requests/' + requestId + '$'));
      await expect(page.getByText(foreignTitle, { exact: true })).toHaveCount(0);
      await page.unroute('**/api/v1/data/references');
      const background = /\/api\/v1\/data\/changes\?/;
      if (width === 1440) {
        // SSE stays connected while the background change request alone fails.
        await page.route(background, route => route.abort('failed'));
        const id = 't09-episode-offline-revision';
        await add([{ c: 'tasks', id, op: 'upsert', d: { id, title: 'مهمة مستقلة تُحدّث الخادم', status: 'TODO', priority: 'NORMAL' } }]);
        await expect(page.locator('[aria-label="غير متصل بالخادم"]')).toBeVisible();
        expect(await page.evaluate(() => navigator.onLine)).toBe(true);
      }
      const observedLock = viewOnly ? null : page.waitForResponse(async response => {
        const url = new URL(response.url());
        if (!url.pathname.endsWith('/data/changes') || !response.ok()) return false;
        const state = await response.json();
        return !state.reset && state.rev === Number(url.searchParams.get('since')) + 1 &&
          state.changes?.length === 1 && state.changes[0].c === 'editLocks' &&
          state.changes[0].id === 'episodes:' + target!.id && state.changes[0].d?.userId === 'usr-1';
      });
      await trigger.click();
      await expect(page).toHaveURL(new RegExp('/episodes/' + target!.id + '$'));
      if (observedLock) {
        await observedLock;
        // A lock hydrated into this open workspace shows the post-pull render, not
        // the transient title that can briefly appear before the lock revision.
        await expect(page.locator('main').getByRole('heading', { level: 1, name: target!.title, exact: true })).toBeVisible();
        await expect(page.getByText('هذه الحلقة لم تعد متاحة (ربما حُذفت).', { exact: true })).toHaveCount(0);
      }
      await expect(page.locator('main').getByRole('heading', { level: 1, name: target!.title, exact: true })).toBeVisible();
      expect(writes).toEqual([]);
      if (width === 1440) {
        await page.context().setOffline(true);
        await expect(page.locator('main').getByRole('heading', { level: 1, name: target!.title, exact: true })).toHaveCount(0);
        await page.goBack();
        await expect(row).toBeVisible();
        await trigger.click();
        await expect(row.getByText('الحلقة المرتبطة غير متاحة.', { exact: true })).toBeVisible();
        await expect(page).toHaveURL(new RegExp('/requests/' + requestId + '$'));
        expect(writes).toEqual([]);
        await page.unroute(background);
        await page.context().setOffline(false);
        await expect(page.locator('[aria-label="متصل بالخادم"]')).toBeVisible();
        await trigger.click();
        await expect(page).toHaveURL(new RegExp('/episodes/' + target!.id + '$'));
        await expect(page.locator('main').getByRole('heading', { level: 1, name: target!.title, exact: true })).toBeVisible();
        const producerNow = (await read()).users.find((row: { id: string }) => row.id === producer.id);
        await add([{ c: 'users', id: producer.id, op: 'upsert', baseV: producerNow.v,
          d: { ...producerNow.d, customPermissions: [
            '!programs.view', '!rundown.view', '!episodes.view', '!episodes.create', '!episodes.edit',
            '!rundown.edit', '!rundown.reorder', '!rundown.presenter_teleprompter',
          ] },
        }]);
        await expect(page.locator('main').getByRole('heading', { level: 1, name: target!.title, exact: true })).toHaveCount(0);
        await page.goto('/requests/' + requestId);
        await expect(row).toBeVisible();
        await expect(row.getByText('الحلقة المرتبطة غير متاحة.', { exact: true })).toBeVisible();
        await expect(trigger).toHaveCount(0);
        const revoked = (await read()).users.find((row: { id: string }) => row.id === producer.id);
        await add([{ c: 'users', id: producer.id, op: 'upsert', baseV: revoked.v, d: producerNow.d }]);
        await page.reload();
        await expect(trigger).toBeVisible();
        await trigger.click();
        await expect(page).toHaveURL(new RegExp('/episodes/' + target!.id + '$'));
        await expect(page.locator('main').getByRole('heading', { level: 1, name: target!.title, exact: true })).toBeVisible();
      }
      // An already opened transient target cannot remain visible after its source is deleted.
      const linked = await admin.post('/api/v1/data/references', { headers: csrf,
        data: { collection: 'episodes', ids: [target!.id] } });
      const record = (await linked.json()).rows[0];
      await add([{ c: 'episodes', id: target!.id, op: 'delete', baseV: record.v }]);
      await expect(page.locator('main').getByRole('heading', { level: 1, name: target!.title, exact: true })).toHaveCount(0);
      await page.goBack();
      await expect(row).toBeVisible();
      await trigger.click();
      await expect(row.getByText('الحلقة المرتبطة غير متاحة.', { exact: true })).toBeVisible();
      await expect(page).toHaveURL(new RegExp('/requests/' + requestId + '$'));
      await expect(page.getByText(staleTitle, { exact: true })).toHaveCount(0);
    } finally { await admin.dispose(); await page.context().close(); }
  });
}
