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
