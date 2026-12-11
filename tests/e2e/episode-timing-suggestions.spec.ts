import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('a producer reviews and saves selected durations while a reader and a stale proposal cannot write', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  let producer: Awaited<ReturnType<typeof signIn>> | undefined;
  let reviewer: Awaited<ReturnType<typeof signIn>> | undefined;
  const headers = { 'X-NRCS-Client': 'web' };
  const id = 'ep-101';
  const mediaId = 'rundown-report-clip';
  const mediaTitle = 'الفيديو المحرر للتقرير';
  const record = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
  const reviewUrl = '/api/v1/episodes/' + id + '/rundown-timing';
  try {
    const seed = await record();
    const old = seed.episodes.find((row: { id: string }) => row.id === id);
    const editor = seed.users.find((row: { d: { email: string } }) => row.d.email === 'editor@akhbar.tv');
    const [first] = old.d.rundown;
    const setup = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'media', op: 'upsert', id: mediaId, d: {
        id: mediaId, title: mediaTitle, fileName: 'report-fixture.mp4', url: '/report-fixture.mp4',
        mediaType: 'VIDEO', durationSeconds: 81.6, rights: { status: 'CLEARED', origin: 'STATION' }, tags: [],
      } },
      { c: 'episodes', op: 'upsert', id, baseV: old.v, d: { ...old.d, status: 'PLANNING', durationMinutes: 45, rundown: [
        { ...first, id: 'r-fixed', title: 'فقرة مدتها محفوظة', segmentType: 'INTRO', durationSeconds: 2650 },
        { ...first, id: 'r-script', title: 'مقدمة للقراءة', segmentType: 'INTRO', durationSeconds: 0, scriptText: 'كلمة '.repeat(26) },
        { ...first, id: 'r-report', title: 'تقرير من الإعداد', segmentType: 'REPORT', durationSeconds: 0, scriptText: '', mediaIds: [mediaId], report: { source: 'IN_HOUSE', targetSeconds: 73 } },
      ] } },
      { c: 'users', op: 'upsert', id: editor.id, baseV: editor.v, d: { ...editor.d,
        customPermissions: ['episodes.view', '!episodes.edit', '!rundown.edit', '!rundown.reorder', '!rundown.presenter_teleprompter'] } },
    ] } });
    const setupResult = (await setup.json()).results;
    expect(setupResult).toMatchObject([{ ok: true }, { ok: true }, { ok: true }]);
    const mediaVersion = setupResult[0].row.v;
    const before = (await record()).episodes.find((row: { id: string }) => row.id === id);
    producer = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    reviewer = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    const page = producer.page;
    const writes: string[] = [];
    const mediaRequests: string[] = [];
    const selectedMedia: unknown[] = [];
    page.on('request', request => {
      const pathname = new URL(request.url()).pathname;
      if (pathname === '/report-fixture.mp4') mediaRequests.push(pathname);
      if (request.method() !== 'POST') return;
      if (pathname === reviewUrl) selectedMedia.push(request.postDataJSON().reviewedMedia);
      if (pathname === reviewUrl || /\/api\/.*\/(?:on-air|playout|air-command)/.test(pathname)) writes.push(pathname);
    });

    await page.goto('/episodes/' + id);
    await page.getByRole('button', { name: 'مراجعة الرانداون', exact: true }).click();
    const launch = page.getByRole('button', { name: 'مراجعة المدد المقترحة' });
    await launch.click();
    const dialog = page.getByRole('dialog', { name: 'مراجعة المدد المقترحة' });
    const save = dialog.getByRole('button', { name: 'حفظ المدد المحددة' });
    await expect(save).toBeDisabled();
    await expect(dialog.getByRole('group', { name: 'الخطة المحفوظة' })).toContainText('الفقرات بلا مدة: 2');
    await dialog.getByRole('checkbox', { name: 'اختيار مدة مقدمة للقراءة' }).check();
    await dialog.getByRole('checkbox', { name: 'اختيار مدة تقرير من الإعداد' }).check();
    const projected = dialog.getByRole('group', { name: 'بعد الاختيار' });
    await expect(projected).toContainText('يزيد 44 ث');
    await expect(dialog.getByText('المدة المسجّلة للمادة · 01:22', { exact: false })).toContainText(mediaTitle);
    await page.screenshot({ path: test.info().outputPath('episode-timing-suggestions-mobile.png') });
    expect(writes).toEqual([]);
    expect((await record()).episodes.find((row: { id: string }) => row.id === id)).toEqual(before);

    await reviewer.page.goto('/episodes/' + id);
    await reviewer.page.getByRole('button', { name: 'مراجعة الرانداون', exact: true }).click();
    await expect(reviewer.page.getByRole('button', { name: 'مراجعة المدد المقترحة' })).toHaveCount(0);
    expect((await reviewer.page.request.get(reviewUrl)).status()).toBe(403);

    await dialog.getByRole('checkbox', { name: 'اختيار مدة مقدمة للقراءة' }).uncheck();
    await expect(projected).toContainText('الفقرات بلا مدة: 1');
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('row').filter({ hasText: 'تقرير من الإعداد' })).toContainText('01:22');
    const firstSave = (await record()).episodes.find((row: { id: string }) => row.id === id);
    expect(firstSave.d.rundown.map((entry: { durationSeconds: number }) => entry.durationSeconds)).toEqual([2650, 0, 82]);

    await launch.click();
    await dialog.getByRole('checkbox', { name: 'اختيار مدة مقدمة للقراءة' }).check();
    await page.route('**' + reviewUrl, async route => {
      if (route.request().method() === 'POST') {
        // Commit a separate synced edit before letting the reviewed operation reach the server.
        const newer = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [
          { c: 'episodes', op: 'upsert', id, baseV: firstSave.v, d: { ...firstSave.d, title: 'آخر تعديل في الرانداون' } },
        ] } });
        expect((await newer.json()).results).toMatchObject([{ ok: true }]);
      }
      await route.continue();
    });
    await save.click();
    await expect(dialog.getByRole('alert')).toContainText('تغيّرت نسخة الحلقة أو قفل التحرير');
    await expect(save).toHaveCount(0);
    const final = await record();
    const saved = final.episodes.find((row: { id: string }) => row.id === id);
    expect(saved.v).toBe(firstSave.v + 1);
    expect(saved.d).toMatchObject({ title: 'آخر تعديل في الرانداون', status: 'PLANNING', rundown: firstSave.d.rundown });
    expect(final.onAir).toEqual(seed.onAir);
    expect(writes).toEqual([reviewUrl, reviewUrl]);
    expect(selectedMedia).toEqual([[{ segmentId: 'r-report', assetId: mediaId, assetV: mediaVersion }], []]);
    expect(mediaRequests).toEqual([]);
  } finally {
    await reviewer?.close();
    await producer?.close();
    await admin.close();
  }
});
