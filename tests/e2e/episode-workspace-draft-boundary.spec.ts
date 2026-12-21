import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('script, brief and topic drafts recover only in the verified episode database', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const read = async () => (await page.request.get('/api/v1/data')).json();
    const original = await read();
    const episode = original.collections.episodes.find((row: { id: string }) => row.id === 'ep-101');
    const actor = original.collections.users.find((row: { d: { email: string } }) => row.d.email === 'admin@akhbar.tv');
    const id = episode.id;
    const bId = 'episode-workspace-draft-fixture-B';
    const bScript = 'سكريبت الخادم في مساحة ثانية';
    const bIdea = 'فكرة الخادم في مساحة ثانية';
    const drafts = { brief: 'ملخص محلي في أ فقط', script: 'سكريبت محلي في أ فقط', topic: 'محور محلي في أ فقط' };
    let b = false;
    let changingWorkspace = false;
    const staleLeaseWrites: unknown[] = [];
    const recoveryScopes: unknown[] = [];
    await page.route('**/api/v1/data/locks/release', async route => {
      const body = route.request().postDataJSON();
      if (!b) return route.continue();
      recoveryScopes.push(body.syncScope ?? null);
      // A lease sent with the originating identity is rejected by the replacement database.
      await route.fulfill({ status: 409, json: { code: 'SYNC_SCOPE_MISMATCH' } });
    });
    const writes: string[] = [];
    await page.route('**/api/v1/data/sync', async route => {
      const body = route.request().postDataJSON();
      const ops = body.ops as { c: string }[];
      if (!ops.length || ops.some(op => op.c !== 'editLocks')) {
        writes.push(...ops.map(op => op.c));
        await route.abort();
        return;
      }
      if (changingWorkspace) staleLeaseWrites.push(body);
      if (body.syncScope?.dbId !== bId) return route.continue();
      const response = await route.fetch({ postData: { ...body, syncScope: { ...body.syncScope, dbId: original.dbId } } });
      await route.fulfill({ response, json: { ...(await response.json()), dbId: bId } });
    });
    await page.route(/\/api\/v1\/data(?:\/changes\?.*)?$/, async route => {
      if (!b) return route.continue();
      const response = await route.fetch();
      const json = await response.json();
      if (json.collections?.episodes) {
        json.collections.episodes = json.collections.episodes.map((row: typeof episode) => row.id === id
          ? { ...row, d: { ...row.d, introScript: bScript, brief: { ...(row.d.brief || {}), idea: bIdea } } } : row);
      }
      await route.fulfill({ response, json: { ...json, dbId: bId } });
    });

    const open = async () => {
      await page.goto('/episodes/' + id);
      await expect(page.getByRole('heading', { name: episode.d.title, exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'تعديل بيانات الحلقة', exact: true })).toBeEnabled();
    };
    const topic = async () => {
      await page.getByRole('button', { name: 'محور جديد', exact: true }).click();
      await expect(page.locator('#topic-title')).toBeEditable();
      return page.locator('#topic-title');
    };
    const brief = async () => {
      const field = page.locator('#brief-idea');
      if (!(await field.isVisible())) await page.getByRole('button', { name: 'ملخص الحلقة (الفكرة والزاوية والرسالة)' }).click();
      return field;
    };
    const script = async () => {
      await page.locator('#episode-tab-SCRIPT').click();
      return page.locator('#intro-script-textarea');
    };
    const closeTopic = async () => {
      await page.getByRole('region', { name: 'محور جديد' }).getByRole('button', { name: 'رجوع', exact: true }).click();
      await expect(page.locator('#topic-title')).toHaveCount(0);
    };

    await open();
    await (await brief()).fill(drafts.brief);
    await (await topic()).fill(drafts.topic);
    await closeTopic();
    await (await script()).fill(drafts.script);
    const legacy = await page.evaluate(({ actor, id }) => {
      const prefix = 'madar-form-draft:v1:';
      const keys = ['episode-script:', 'episode-brief:', 'episode-topic:'].map((kind, i) =>
        prefix + kind + actor + ':' + id + (i === 2 ? ':new' : ''));
      const values = ['قديم بلا قاعدة', { idea: 'ملخص قديم بلا قاعدة' }, { id: 'legacy-topic', title: 'محور قديم بلا قاعدة', minutes: '' }];
      return keys.map((key, i) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 1, value: values[i] }));
        return [key, localStorage.getItem(key)] as const;
      });
    }, { actor: actor.id, id });

    await expect.poll(async () => (await read()).collections.editLocks.some((row: { id: string }) => row.id === 'episodes:' + id)).toBe(true);
    b = true;
    changingWorkspace = true;
    const refreshed = page.waitForResponse(async response =>
      response.url().endsWith('/api/v1/data') && response.ok() && (await response.json()).dbId === bId);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByRole('status').filter({ hasText: 'تغيّر نطاق العمل' })).toBeVisible();
    await expect(page.locator('#intro-script-textarea')).toHaveCount(0);
    await refreshed;
    await page.getByRole('button', { name: 'العودة لقائمة الحلقات', exact: true }).click();
    await page.reload();
    await expect.poll(() => recoveryScopes).toEqual([{ userId: actor.id, dbId: original.dbId }]);
    expect(staleLeaseWrites).toEqual([]);
    changingWorkspace = false;
    await open();
    await expect(await brief()).toHaveValue(bIdea);
    await expect(await topic()).toHaveValue('');
    await closeTopic();
    await expect(await script()).toHaveValue(bScript);

    await openNav(page, 'الرئيسية');
    b = false;
    await open();
    await expect(await brief()).toHaveValue(drafts.brief);
    await expect(await topic()).toHaveValue(drafts.topic);
    await closeTopic();
    const restoredScript = await script();
    await expect(restoredScript).toHaveValue(drafts.script);
    const offlineScript = drafts.script + ' (تعديل على الجهاز دون اتصال)';
    await page.context().setOffline(true);
    try {
      await expect(restoredScript).toBeEditable();
      await restoredScript.fill(offlineScript);
      const scriptKey = 'madar-form-draft:v1:episode-workspace:' + JSON.stringify([original.dbId, actor.id, id]) + ':script';
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{}').value, scriptKey))
        .toEqual({ introScript: offlineScript, introAiAssisted: false });
    } finally {
      await page.context().setOffline(false);
    }
    expect(await page.evaluate(keys => keys.map(key => [key, localStorage.getItem(key)]), legacy.map(([key]) => key))).toEqual(legacy);
    expect((await read()).collections.episodes.find((row: { id: string }) => row.id === id)).toEqual(episode);
    expect(writes).toEqual([]);
  } finally {
    await page.context().close();
  }
});
