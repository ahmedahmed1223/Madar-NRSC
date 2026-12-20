import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

test('a producer previews timing without writing and a reviewer distinguishes planned, missing and recorded time', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  let producer: Awaited<ReturnType<typeof signIn>> | undefined;
  let reviewer: Awaited<ReturnType<typeof signIn>> | undefined;
  const headers = { 'X-NRCS-Client': 'web' };
  const episodeId = 'ep-101';
  const data = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
  const watchedWrites: string[] = [];
  try {
    const collections = await data();
    const previous = collections.episodes.find((row: { id: string }) => row.id === episodeId);
    const viewer = collections.users.find((row: { d: { email: string } }) => row.d.email === 'editor@akhbar.tv');
    const rundown = [
      { title: 'فقرة محسوبة في الخطة', durationSeconds: 1800 },
      { title: 'فقرة بانتظار تحديد المدة', durationSeconds: 0 },
      { title: 'فقرة بعد مدة مفقودة', durationSeconds: 900 },
    ].map((segment, index) => ({
      ...previous.d.rundown[0], ...segment, id: 'timed-fixture-' + index,
      orderIndex: index + 1, segmentType: 'INTRO', scriptText: 'هذه مقدمة الحلقة التجريبية.',
    }));
    const setup = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'episodes', op: 'upsert', id: episodeId, baseV: previous.v,
        d: { ...previous.d, status: 'PLANNING', durationMinutes: 45, rundown } },
      { c: 'users', op: 'upsert', id: viewer.id, baseV: viewer.v, d: {
        ...viewer.d, customPermissions: ['episodes.view', '!episodes.edit', '!rundown.edit', '!rundown.reorder', '!rundown.presenter_teleprompter'],
      } },
    ] } });
    expect((await setup.json()).results).toMatchObject([{ ok: true }, { ok: true }]);
    const saved = (await data()).episodes.find((row: { id: string }) => row.id === episodeId);
    const airBefore = (await data()).onAir;

    producer = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    reviewer = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    const open = async (page: Page) => {
      page.on('request', request => {
        const url = new URL(request.url());
        if (request.method() !== 'POST') return;
        if (/\/api\/.*\/(?:on-air|playout|air-command)/.test(url.pathname)) watchedWrites.push(url.pathname);
        if (url.pathname === '/api/v1/data/sync') {
          const ops = request.postDataJSON()?.ops ?? [];
          for (const op of ops) if (op.c === 'episodes' || op.c === 'onAir') watchedWrites.push(op.c);
        }
      });
      // A returned closed log interval is display evidence. The browser sends no broadcast command.
      await page.route('**/api/v1/data', async route => {
        const response = await route.fetch();
        const wire = await response.json();
        const startedAt = '2026-11-01T10:00:00.000Z';
        const endedAt = '2026-11-01T10:00:37.000Z';
        wire.collections.onAir = [
          ...(wire.collections.onAir ?? []).filter((row: { id: string }) => row.id !== episodeId),
          { c: 'onAir', id: episodeId, v: 1, p: 0, d: {
            id: episodeId, episodeId, episodeTitle: saved.d.title, status: 'ENDED', startedAt, endedAt,
            currentSegmentId: rundown[0].id, segmentStartedAt: startedAt,
            log: [{ segmentId: rundown[0].id, title: rundown[0].title, startedAt, endedAt }],
          } },
        ];
        await route.fulfill({ response, json: wire });
      });
      await page.goto('/episodes/' + episodeId);
      await page.getByRole('button', { name: 'مراجعة الرانداون', exact: true }).click();
    };
    await open(producer.page);
    const plan = producer.page.getByRole('group', { name: 'خطة توقيت الرانداون' });
    await expect(plan).toContainText('الفقرات بلا مدة: 1');
    await expect(plan).not.toContainText('مطابق');
    await expect(producer.page.getByRole('row').filter({ hasText: rundown[1].title })).toContainText('غير محددة');
    await expect(producer.page.getByRole('row').filter({ hasText: rundown[2].title })).toContainText('—');
    await producer.page.getByRole('button', { name: 'تعديل الفقرة: ' + rundown[1].title }).click();
    const duration = producer.page.locator('#segment-duration-input');
    await expect(duration).toHaveValue('');
    await expect(producer.page.locator('#segment-timing-preview')).toContainText('الفقرات بلا مدة: 1');
    await expect(producer.page.getByText('تقدير قراءة النص', { exact: false })).toBeVisible();
    await producer.page.getByRole('button', { name: 'استخدام التقدير في المدة المخططة' }).click();
    await expect(duration).not.toHaveValue('');
    await duration.fill('00:75');
    await expect(producer.page.locator('#segment-timing-preview')).toContainText('أدخل مدة صحيحة');
    await duration.fill('00:20');
    await expect(producer.page.locator('#segment-timing-preview')).toContainText('يزيد 20 ث');
    await producer.page.locator('#segment-timing-preview').scrollIntoViewIfNeeded();
    await producer.page.screenshot({ path: test.info().outputPath('episode-timing-compose-mobile.png') });
    await producer.page.getByRole('button', { name: 'إلغاء', exact: true }).click();
    const status = producer.page.getByRole('combobox', { name: 'حالة الحلقة' });
    await status.selectOption('READY_FOR_BROADCAST');
    const approval = producer.page.getByRole('alertdialog').filter({ hasText: 'خطة الوقت غير مكتملة' });
    await expect(approval).toContainText('الفقرات بلا مدة: 1');
    await approval.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(status).toHaveValue('PLANNING');

    await open(reviewer.page);
    const reviewerPlan = reviewer.page.getByRole('group', { name: 'خطة توقيت الرانداون' });
    await expect(reviewerPlan).toContainText('الفقرات بلا مدة: 1');
    await expect(reviewer.page.getByRole('row').filter({ hasText: rundown[0].title })).toContainText('البث المسجّل 00:37');
    await expect(reviewer.page.getByRole('row').filter({ hasText: rundown[1].title })).not.toContainText('البث المسجّل');
    await expect(reviewer.page.getByRole('button', { name: 'إضافة فقرة', exact: true })).toHaveCount(0);
    await reviewerPlan.scrollIntoViewIfNeeded();
    await reviewer.page.screenshot({ path: test.info().outputPath('episode-timing-review-desktop.png') });

    const after = await data();
    expect(after.episodes.find((row: { id: string }) => row.id === episodeId)).toEqual(saved);
    expect(after.onAir).toEqual(airBefore);
    expect(watchedWrites).toEqual([]);
  } finally {
    await reviewer?.close();
    await producer?.close();
    await admin.close();
  }
});

test('episode approval, air desk and dashboards use the station time for a media rights deadline', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { timezoneId: 'UTC', serviceWorkers: 'block' });
  let viewer: Awaited<ReturnType<typeof signIn>> | undefined;
  const { page } = admin;
  try {
    const data = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const { episodes, users, settings: [settings] } = await data();
    const producer = users.find((row: { d: { email: string } }) => row.d.email === 'producer@akhbar.tv');
    const sample = episodes.find((row: { id: string }) => row.id === 'ep-101').d;
    const episodeId = 'episode-station-rights-fixture';
    const mediaId = 'episode-station-rights-media';
    const title = 'حلقة فحص توقيت الحقوق';
    const segmentTitle = 'فقرة بتصريح محدد المدة';
    const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const expiresAt = day + 'T22:00:00.000Z';
    const result = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
        { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v,
          d: { ...settings.d, defaultTimezone: 'America/New_York', dateTime: { ...settings.d.dateTime, timeBasis: 'device' } } },
        { c: 'media', id: mediaId, op: 'upsert', d: {
          id: mediaId, title: 'مادة بترخيص مؤقت', fileName: 'timed-license.mp4', url: '/timed-license.mp4',
          mediaType: 'VIDEO', videoStatus: 'READY', rights: { status: 'CLEARED', origin: 'STATION' }, tags: [],
        } },
        { c: 'episodes', id: episodeId, op: 'upsert', d: {
          ...sample, id: episodeId, title, status: 'PLANNING', broadcastDate: day, startTime: '20:00', endTime: '20:30',
          guests: [], questions: [], rundown: [{
            ...sample.rundown[0], id: 'timed-license-intro', episodeId, title: segmentTitle, segmentType: 'INTRO',
            startTimeOffset: '00:00:00', scriptText: 'النص جاهز للبث.', mediaIds: [mediaId], guestId: undefined, guests: [],
          }],
        } },
        { c: 'users', id: producer.id, op: 'upsert', baseV: producer.v, d: {
          ...producer.d, customPermissions: ['episodes.view', '!episodes.edit', '!rundown.edit',
            '!rundown.reorder', '!rundown.presenter_teleprompter', '!onair.control'],
        } },
      ] },
    });
    expect(result.ok()).toBe(true);
    const created = (await result.json()).results;
    expect(created).toMatchObject([{ ok: true }, { ok: true }, { ok: true }, { ok: true }]);
    const savedMedia = created[1].row;
    const shorter = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{
        c: 'media', id: mediaId, op: 'upsert', baseV: savedMedia.v,
        d: { ...savedMedia.d, rights: { ...savedMedia.d.rights, expiresAt } },
      }] },
    });
    expect(shorter.ok()).toBe(true);
    expect((await shorter.json()).results).toMatchObject([{ ok: true }]);
    const before = await data();
    const episodeRow = before.episodes.find((row: { id: string }) => row.id === episodeId);
    const reason = 'تنتهي صلاحية حقوق البث قبل موعد الاستخدام';
    const approval = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{
        c: 'episodes', id: episodeId, op: 'upsert', baseV: episodeRow.v,
        d: { ...episodeRow.d, status: 'READY_FOR_BROADCAST' },
      }] },
    });
    const [decision] = (await approval.json()).results;
    expect(decision).toMatchObject({ ok: false });
    expect(JSON.stringify(decision)).toContain(reason);

    viewer = await signIn(browser, 'producer@akhbar.tv', { timezoneId: 'UTC', serviceWorkers: 'block' });
    const reader = viewer.page;
    const reference = new Date(day + 'T12:00:00.000Z');
    await reader.clock.setFixedTime(reference);
    await reader.goto('/episodes/' + episodeId + '?stage=rundown');
    const prep = reader.getByRole('region', { name: 'قائمة تحضير الحلقة' });
    await prep.getByRole('button', { name: 'عرض النواقص' }).click();
    await expect(prep.getByText(reason, { exact: false })).toBeVisible();

    await reader.goto('/on-air/' + episodeId);
    await expect(reader.getByRole('region', { name: 'جاهزية الحلقة' })).toContainText(reason);

    await page.clock.setFixedTime(reference);
    await page.goto('/');
    await page.getByRole('tab', { name: 'مؤشرات الإدارة', exact: true }).click();
    await expect(page.getByTestId('today-status').getByRole('button', { name: new RegExp(title) })).toContainText('مانع واحد');
    await page.getByRole('tab', { name: 'عملي الآن', exact: true }).click();
    const myEpisode = page.getByTestId('my-episodes').getByRole('button', { name: new RegExp(title) });
    await expect(myEpisode).not.toContainText(' · جاهزة');
    await expect(myEpisode).toContainText(/0\/1 جاهزة|نواقص على قسمك/);
    const after = await data();
    expect(after.episodes).toEqual(before.episodes);
    expect(after.onAir).toEqual(before.onAir);
  } finally {
    await viewer?.page.context().close();
    await admin.close();
  }
});
