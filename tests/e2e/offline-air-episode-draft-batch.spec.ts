import { expect, test } from '@playwright/test';
import { INITIAL_USERS } from '../../src/server/seeds/mockData';
import { signIn } from './helpers';

const demoEmail = (id: string) => INITIAL_USERS.find(user => user.id === id)!.email;

for (const [scenario, title] of [
  ['apply', 'reopens and applies two offline episode drafts with one confirmation'],
  ['lost-response', 're-reads reviewed scripts after a committed reply is lost without replaying the write'],
  ['unknown-response', 'requires a fresh comparison when the connection drops before the episode is saved'],
  ['apply-single', 'applies one reviewed episode script through the same scoped lease'],
  ['same-account-lock-single', 'one offline script cannot borrow a lease held by another same-account editor'],
  ['peer', 'keeps two reopened episode drafts if a colleague edited one'],
  ['same-account-lock', 'does not renew or release an active lease belonging to another same-account editor'],
  ['logout', 'does not submit a reviewed group after local logout during a pending preflight'],
  ['other-tab', 'rejects an out-of-date local tab and preserves a newer encrypted save'],
] as const) {
  test(title, async ({ browser }) => {
    const competingEdit = scenario === 'peer';
    const single = scenario === 'apply-single' || scenario === 'same-account-lock-single';
    const applying = scenario === 'apply' || scenario === 'apply-single' || scenario === 'lost-response';
    const admin = await signIn(browser, demoEmail('usr-1'), single ? { viewport: { width: 390, height: 844 } } : undefined);
    let peer: Awaited<ReturnType<typeof signIn>> | undefined;
    const { page } = admin;
    const writeHeaders = { 'X-NRCS-Client': 'web' };
    const data = async () => (await page.request.get('/api/v1/data')).json();
    try {
      if (competingEdit) peer = await signIn(browser, demoEmail('usr-4'));
      const before = await data();
      const settings = before.collections.settings[0];
      const episode = before.collections.episodes.find((row: { id: string }) => row.id === 'ep-101');
      const settingsSave = await page.request.post('/api/v1/data/sync', { headers: writeHeaders, data: { ops: [
        { c: 'settings', id: settings.id, baseV: settings.v, op: 'upsert', d: { ...settings.d, allowOfflineScriptEdits: true } },
      ] } });
      expect((await settingsSave.json()).results[0].ok).toBe(true);
      const packetResponse = await page.request.get(`/api/v1/air-offline/packet/${episode.id}`);
      expect(packetResponse.ok()).toBe(true);
      const { packet } = await packetResponse.json();
      await page.evaluate(async packet => {
        const store = await import('/offline-store-test.js' as string);
        await store.ensureOfflineShell();
        await store.savePacket(packet, 'device-secret');
      }, packet);

      await page.goto(`/offline-air.html?packet=${packet.packetId}`);
      await page.context().setOffline(true);
      const unlock = async () => {
        await page.getByLabel('كلمة فتح النسخة', { exact: true }).fill('device-secret');
        await page.getByRole('button', { name: 'فتح النسخة', exact: true }).click();
      };
      const segmentPicker = page.getByLabel('الفقرة المعروضة', { exact: true });
      const textField = page.getByLabel('النص المحلي', { exact: true });
      const localScripts = single ? ['مسودة فقرة واحدة بدون اتصال'] : competingEdit
        ? ['مقدمة محلية بقيت في الجهاز', 'تقرير محلي بقي في الجهاز']
        : ['مسودة المقدمة بدون اتصال', 'مسودة التقرير بدون اتصال'];
      await unlock();
      for (const [index, script] of localScripts.entries()) {
        await segmentPicker.selectOption(String(index));
        await textField.fill(script);
        await page.getByRole('button', { name: 'حفظ محلي', exact: true }).click();
        await expect(page.getByRole('status').filter({ hasText: 'حُفظ النص' })).toBeVisible();
      }
      await page.reload();
      await unlock();
      for (const [index, script] of localScripts.entries()) {
        await segmentPicker.selectOption(String(index));
        await expect(textField).toHaveValue(script);
      }

      const rivalText = 'تعديل الزميل الفعلي على التقرير';
      if (peer) {
        const changed = episode.d.rundown.map((segment: { id: string }, index: number) =>
          index === 1 ? { ...segment, scriptText: rivalText } : segment);
        const res = await peer.page.request.post('/api/v1/data/sync', { headers: writeHeaders, data: { ops: [
          { c: 'episodes', id: episode.id, op: 'upsert', baseV: episode.v, d: { ...episode.d, rundown: changed } },
        ] } });
        expect((await res.json()).results[0].ok).toBe(true);
      }
      await page.context().setOffline(false);
      const compare = page.getByRole('button', { name: single ? 'مقارنة نسخة الخادم' : 'مقارنة مسودات الحلقة', exact: true });
      await expect(compare).toBeVisible({ timeout: 5_000 });
      await compare.click();
      const review = page.getByRole('region', { name: 'مقارنة مسودات الحلقة', exact: true });
      const apply = page.getByRole('button', { name: single ? 'تطبيق على الخادم' : 'تطبيق مسودات الحلقة', exact: true });
      const consent = page.getByRole('checkbox', {
        name: single ? 'أوافق على تطبيق المسودة بعد المقارنة' : 'أوافق على تطبيق مسودات الحلقة بعد المقارنة',
      });
      if (single) {
        await expect(page.getByRole('heading', { name: 'النص الحالي على الخادم' })).toBeVisible();
        await expect(textField).toHaveValue(localScripts[0]);
      } else {
        await expect(review.getByRole('article')).toHaveCount(2);
        for (const [index, text] of localScripts.entries()) {
          await expect(review.getByRole('article').nth(index).locator('pre').first()).toHaveText(text);
        }
      }
      if (competingEdit) {
        await expect(review.getByText(rivalText, { exact: true })).toBeVisible();
        await expect(apply).toHaveCount(0);
      } else if (scenario === 'same-account-lock' || scenario === 'same-account-lock-single') {
        const lockId = `episodes:${episode.id}`;
        const current = await page.request.post('/api/v1/data/sync', { headers: writeHeaders, data: { ops: [{
          c: 'editLocks', id: lockId, op: 'upsert', baseV: 0,
          d: { id: lockId, collection: 'episodes', entityId: episode.id, heartbeat: Date.now() },
        }] } });
        const held = (await current.json()).results[0];
        expect(held.ok).toBe(true);
        await consent.check();
        await apply.click();
        await expect(page.getByRole('alert').filter({ hasText: 'مفتوحة للتحرير' })).toBeVisible();
        expect((await data()).collections.editLocks.find((row: { id: string }) => row.id === lockId)).toEqual(held.row);
        const release = await page.request.post('/api/v1/data/sync', { headers: writeHeaders, data: { ops: [{
          c: 'editLocks', id: lockId, op: 'delete', baseV: held.row.v,
        }] } });
        expect((await release.json()).results[0].ok).toBe(true);
      } else if (scenario === 'logout') {
        let resume!: () => void;
        let pending!: () => void;
        const routePaused = new Promise<void>(resolve => { pending = resolve; });
        const unblock = new Promise<void>(resolve => { resume = resolve; });
        await page.route('**/api/v1/data', async route => {
          pending(); await unblock; await route.continue();
        }, { times: 1 });
        await consent.check();
        await apply.click();
        await routePaused;
        try {
          await expect(segmentPicker).toBeDisabled();
          await expect(page.getByRole('button', { name: 'قفل النسخة' })).toBeDisabled();
          await page.evaluate(userId => {
            const channel = new BroadcastChannel('madar-offline-air');
            channel.postMessage({ type: 'logout', userId });
            channel.close();
          }, packet.userId);
          await expect(page.getByRole('button', { name: 'فتح النسخة', exact: true })).toBeVisible();
        } finally { resume(); }
        await expect(page.getByRole('main')).toHaveAttribute('aria-busy', 'false');
        await expect(page.getByLabel('كلمة فتح النسخة')).toBeVisible();
        // Restoring a view after logout must not reuse the old group confirmation.
        await expect(page.getByRole('button', { name: 'فتح النسخة', exact: true })).toBeDisabled();
      } else if (scenario === 'other-tab') {
        const other = await page.context().newPage();
        await other.goto('/');
        const newer = 'نص من نافذة محلية أخرى';
        await other.evaluate(async ({ packetId, segmentId, newer }) => {
          const store = await import('/offline-store-test.js' as string);
          const opened = await store.unlockPacket(packetId, 'device-secret');
          await store.saveLocalState(packetId, opened.key, {
            ...opened.local, drafts: { ...opened.local.drafts, [segmentId]: { ...opened.local.drafts[segmentId], script: newer } },
          }, opened.localRevision);
        }, { packetId: packet.packetId, segmentId: packet.show.segments[0].id, newer });
        await other.close();
        await consent.check();
        await apply.click();
        await expect(page.getByRole('alert').filter({ hasText: 'نافذة أخرى' })).toBeVisible();
        await textField.fill('محاولة كتابة قديمة');
        await page.getByRole('button', { name: 'حفظ محلي', exact: true }).click();
        await expect(page.getByRole('alert').filter({ hasText: 'نافذة أخرى' })).toBeVisible();
        await page.reload();
        await unlock();
        await segmentPicker.selectOption('0');
        await expect(textField).toHaveValue(newer);
      } else if (scenario === 'lost-response' || scenario === 'unknown-response') {
        let attempts = 0;
        await page.route('**/api/v1/air-offline/apply-draft', async route => {
          attempts++;
          if (scenario === 'lost-response') {
            const server = await route.fetch();
            expect(server.ok()).toBe(true);
          }
          await route.abort('connectionreset');
        });
        await consent.check();
        await apply.click();
        if (scenario === 'lost-response') {
          await expect(page.getByRole('status').filter({ hasText: 'النصوص المراجعة موجودة على الخادم' })).toBeVisible();
          await compare.click();
          await expect(page.getByRole('status').filter({ hasText: 'النصوص المراجعة موجودة على الخادم' })).toBeVisible();
        } else {
          await expect(page.getByRole('alert').filter({ hasText: 'تعذر تأكيد نتيجة التطبيق' })).toBeVisible();
          await expect(apply).toHaveCount(0);
          await compare.click();
          await expect(consent).not.toBeChecked();
          await expect(apply).toBeDisabled();
        }
        expect(attempts).toBe(1);
      } else {
        await expect(apply).toBeDisabled();

        await consent.check();
        await textField.fill('تعديل لاحق غير محفوظ');
        await expect(apply).toHaveCount(0);
        await expect(compare).toBeDisabled();
        await textField.fill(localScripts.at(-1)!);
        await compare.click();
        await expect(consent).not.toBeChecked();
        await consent.check();
        const leaseRequests: Array<{ syncScope?: unknown; ops: Array<{ c: string; op: string; baseV?: number }> }> = [];
        page.on('request', request => {
          if (new URL(request.url()).pathname !== '/api/v1/data/sync' || request.method() !== 'POST') return;
          const payload = request.postDataJSON();
          if (payload.ops?.[0]?.c === 'editLocks') leaseRequests.push(payload);
        });
        await apply.click();
        await expect(page.getByRole('status').filter({ hasText: single ? 'طُبقت المسودة على الخادم' : 'طُبقت مسودات الحلقة' })).toBeVisible();
        await expect.poll(() => leaseRequests.length).toBe(2);
        const scope = { userId: packet.userId, dbId: packet.dbId };
        expect(leaseRequests).toEqual([
          expect.objectContaining({ syncScope: scope, ops: [expect.objectContaining({ op: 'upsert', baseV: 0 })] }),
          expect.objectContaining({ syncScope: scope, ops: [expect.objectContaining({ op: 'delete', baseV: expect.any(Number) })] }),
        ]);
      }
      const after = await data();
      const saved = after.collections.episodes.find((row: { id: string }) => row.id === episode.id);
      expect(saved.v).toBe(episode.v + (applying || competingEdit ? 1 : 0));
      const scripts = (row: typeof episode) => row.d.rundown.slice(0, 2).map((segment: { scriptText: string }) => segment.scriptText);
      const expected = scripts(episode);
      if (applying) localScripts.forEach((script, index) => { expected[index] = script; });
      if (competingEdit) expected[1] = rivalText;
      expect(scripts(saved)).toEqual(expected);
      expect(saved.d.status).toBe(episode.d.status);
      expect(after.collections.onAir).toEqual(before.collections.onAir);
    } finally {
      await page.context().setOffline(false);
      await page.goto('/');
      await admin.close();
      await peer?.close();
    }
  });
}
