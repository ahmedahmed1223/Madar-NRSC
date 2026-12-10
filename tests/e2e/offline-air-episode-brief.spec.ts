import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const conflict of [false, true]) {
  test(conflict ? 'an offline brief preserves both drafts after a colleague edit' : 'an offline brief is encrypted and applies only after review', async ({ browser }) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: conflict ? 1440 : 390, height: 900 },
    });
    const headers = { 'X-NRCS-Client': 'web' };
    const rows = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const id = 'ep-101';
    const idea = conflict ? 'فكرة محلية يجب ألا تستبدل تعديل الزميل' : 'فكرة محلية لهذه الحلقة';
    const sources = conflict ? 'مادة بحثية بقيت في المسودة المتعارضة' : 'مادة بحثية قيد مراجعة المنتج';
    const serverIdea = 'نص عدّله زميل بعد التنزيل';
    const expectedWrites: unknown[] = [];
    let colleague: Awaited<ReturnType<typeof signIn>> | undefined;
    try {
      if (conflict) colleague = await signIn(browser, 'producer@akhbar.tv');
      const originals = await rows();
      const episode = originals.episodes.find((row: { id: string }) => row.id === id);
      const settings = originals.settings[0];
      const enabled = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [{
        c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v,
        d: { ...settings.d, allowOfflineScriptEdits: true },
      }] } });
      expect((await enabled.json()).results[0].ok).toBe(true);

      const packetResponse = await page.request.get('/api/v1/air-offline/packet/' + id);
      expect(packetResponse.ok()).toBe(true);
      const { packet } = await packetResponse.json();
      expect(packet.episodeBrief).toEqual(episode.d.brief);
      await page.evaluate(async packet => {
        const store = await import('/offline-store-test.js' as string);
        await store.ensureOfflineShell();
        await store.savePacket(packet, 'device-secret');
      }, packet);
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/v1/air-offline/apply-draft') expectedWrites.push(request.postDataJSON());
      });

      await page.goto('/offline-air.html?packet=' + packet.packetId);
      await page.context().setOffline(true);
      const open = async () => {
        await page.getByLabel('كلمة فتح النسخة').fill('device-secret');
        await page.getByRole('button', { name: 'فتح النسخة', exact: true }).click();
        await page.locator('summary').filter({ hasText: 'موجز إعداد الحلقة' }).click();
      };
      const brief = page.getByRole('region', { name: 'موجز إعداد الحلقة', exact: true });
      await open();
      await expect(brief.getByRole('textbox', { name: 'فكرة الحلقة', exact: true })).toHaveValue(episode.d.brief.idea);
      await brief.getByRole('textbox', { name: 'فكرة الحلقة', exact: true }).fill(idea);
      await brief.getByRole('textbox', { name: 'مصادر البحث', exact: true }).fill(sources);
      const save = brief.getByRole('button', { name: 'حفظ الموجز على الجهاز', exact: true });
      await expect(save).toBeEnabled();
      await save.click();
      await expect(brief.getByRole('status')).toHaveText('حُفظ موجز الإعداد على هذا الجهاز.');
      const segments = page.getByRole('combobox', { name: 'الفقرة المعروضة' });
      await segments.selectOption('1');
      await expect(segments).toHaveValue('1');
      await page.reload();
      await open();
      await expect(brief.getByRole('textbox', { name: 'فكرة الحلقة', exact: true })).toHaveValue(idea);
      await expect(brief.getByRole('textbox', { name: 'مصادر البحث', exact: true })).toHaveValue(sources);
      expect(expectedWrites).toEqual([]);

      if (colleague) {
        const edited = await colleague.page.request.post('/api/v1/data/sync', { headers, data: { ops: [{
          c: 'episodes', id, op: 'upsert', baseV: episode.v, d: { ...episode.d, brief: { ...episode.d.brief, idea: serverIdea } },
        }] } });
        expect((await edited.json()).results[0].ok).toBe(true);
      }

      await page.context().setOffline(false);
      await brief.getByRole('button', { name: 'مقارنة موجز الخادم', exact: true }).click();
      const review = brief.getByRole('region', { name: 'مقارنة موجز إعداد الحلقة', exact: true });
      const apply = review.getByRole('button', { name: 'تطبيق موجز الإعداد على الخادم', exact: true });
      await expect(review).toBeVisible();
      await expect(review.getByText(idea, { exact: true })).toBeVisible();
      await expect(review.getByText(sources, { exact: true })).toBeVisible();
      await expect(review.getByText(episode.d.brief.angle, { exact: true })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (conflict) {
        await expect(review.getByText(serverIdea, { exact: true })).toBeVisible();
        await expect(review.getByRole('alert')).toContainText('تغيّرت نسخة الحلقة');
        await page.screenshot({ path: test.info().outputPath('offline-episode-brief-desktop.png') });
        await expect(apply).toHaveCount(0);
        expect(expectedWrites).toEqual([]);
      } else {
        await expect(review.getByText(episode.d.brief.idea, { exact: true })).toBeVisible();
        await expect(apply).toBeDisabled();
        await review.getByRole('checkbox', { name: 'راجعت الحقول المعدّلة وأوافق على حفظها' }).check();
        await page.screenshot({ path: test.info().outputPath('offline-episode-brief-mobile.png') });
        await apply.click();
        await expect(brief.getByRole('status')).toHaveText('حُفظ موجز الإعداد على الخادم.');
        expect(expectedWrites).toEqual([{
          collection: 'episodes', id, baseV: episode.v, lockV: expect.any(Number), userId: packet.userId,
          dbId: packet.dbId, brief: { idea, sources },
        }]);
      }
      const after = await rows();
      const saved = after.episodes.find((row: { id: string }) => row.id === id);
      expect(saved.v).toBe(episode.v + 1);
      expect(saved.d).toMatchObject({
        status: episode.d.status, rundown: episode.d.rundown, guests: episode.d.guests,
        brief: conflict ? { ...episode.d.brief, idea: serverIdea } : { ...episode.d.brief, idea, sources },
      });
      expect(after.onAir).toEqual(originals.onAir);
    } finally {
      await page.context().setOffline(false);
      await page.goto('/');
      await close();
      await colleague?.close();
    }
  });
}
