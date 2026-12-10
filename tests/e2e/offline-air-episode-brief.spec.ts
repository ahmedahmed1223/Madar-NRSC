import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const [scenario, description] of [
  ['brief', 'an offline brief is encrypted and applies only after review'],
  ['conflict', 'an offline brief preserves both drafts after a colleague edit'],
  ['combined', 'an episode brief and script share one explicit review and one server revision'],
  ['combined-lost-reply', 'verifies both parts of a combined episode draft after the reply is lost'],
] as const) {
  test(description, async ({ browser }) => {
    const conflict = scenario === 'conflict';
    const combined = scenario === 'combined' || scenario === 'combined-lost-reply';
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: conflict || scenario === 'combined-lost-reply' ? 1440 : 390, height: 900 },
    });
    const headers = { 'X-NRCS-Client': 'web' };
    const rows = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const id = 'ep-101';
    const idea = ({
      brief: 'فكرة محلية لهذه الحلقة',
      conflict: 'فكرة محلية يجب ألا تستبدل تعديل الزميل',
      combined: 'فكرة محلية مرتبطة بالنص المراجع',
      'combined-lost-reply': 'فكرة محفوظة عند فقد الرد',
    })[scenario];
    const sources = idea + ' ومصدرها محفوظ للمراجعة';
    const script = idea + '، وهذه مقدمة الحلقة.';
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
      if (combined) {
        const localScript = page.getByRole('region', { name: 'مسودة النص المحلية' });
        await localScript.getByRole('textbox', { name: 'النص المحلي', exact: true }).fill(script);
        await localScript.getByRole('button', { name: 'حفظ محلي', exact: true }).click();
        await expect(localScript.getByRole('status')).toContainText('حُفظ النص');
      }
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
      if (combined) {
        await page.getByRole('combobox', { name: 'الفقرة المعروضة' }).selectOption('0');
        const localScript = page.getByRole('region', { name: 'مسودة النص المحلية' });
        await expect(localScript.getByRole('textbox', { name: 'النص المحلي', exact: true })).toHaveValue(script);
        await expect(localScript.getByRole('button', { name: 'مقارنة نسخة الخادم', exact: true })).toHaveCount(0);
        await localScript.getByRole('button', { name: 'مراجعة الموجز والنصوص معًا', exact: true }).click();
      }
      await brief.getByRole('button', { name: combined ? 'مقارنة الموجز والنصوص مع الخادم' : 'مقارنة موجز الخادم', exact: true }).click();
      const review = brief.getByRole('region', { name: 'مقارنة موجز إعداد الحلقة', exact: true });
      const apply = review.getByRole('button', { name: combined ? 'تطبيق الموجز والنصوص على الخادم' : 'تطبيق موجز الإعداد على الخادم', exact: true });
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
        if (combined) {
          await expect(review.getByText(script, { exact: true })).toBeVisible();
          await expect(review.getByText(episode.d.rundown[0].scriptText, { exact: true })).toBeVisible();
        }
        await review.getByRole('checkbox', {
          name: combined ? 'راجعت الموجز والنصوص وأوافق على حفظها معًا' : 'راجعت الحقول المعدّلة وأوافق على حفظها',
        }).check();
        await page.screenshot({ path: test.info().outputPath('offline-episode-brief-' + scenario + '.png') });
        if (scenario === 'combined-lost-reply') await page.route('**/api/v1/air-offline/apply-draft', async route => {
          const response = await route.fetch();
          expect(response.ok()).toBe(true);
          await route.abort('connectionreset');
        });
        await apply.click();
        const notice = scenario === 'combined-lost-reply' ? 'الموجز والنصوص المراجعة موجودة على الخادم.'
          : combined ? 'حُفظ الموجز والنصوص معًا على الخادم.' : 'حُفظ موجز الإعداد على الخادم.';
        await expect(brief.getByRole('status')).toHaveText(notice);
        expect(expectedWrites).toEqual([{
          collection: 'episodes', id, baseV: episode.v, lockV: expect.any(Number), userId: packet.userId,
          dbId: packet.dbId, brief: { idea, sources },
          ...(combined ? { segments: [{ segmentId: packet.show.segments[0].id, script }] } : {}),
        }]);
      }
      const after = await rows();
      const saved = after.episodes.find((row: { id: string }) => row.id === id);
      expect(saved.v).toBe(episode.v + 1);
      const rundown = episode.d.rundown.map((segment: { id: string }) =>
        combined && segment.id === packet.show.segments[0].id ? { ...segment, scriptText: script } : segment);
      expect(saved.d).toMatchObject({
        status: episode.d.status, rundown, guests: episode.d.guests,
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
