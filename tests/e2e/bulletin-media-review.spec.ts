import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { signIn } from './helpers';

// A generated 16x16 VP8 clip with one-second container duration, independent of network and ffmpeg at test time.
const video = Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJDEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggIt7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAj0AAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIDpFP8eqsS2OcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QL68IA4JCwgRC6gRCagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYxLjcuMTAzc3PWY8CLY8WIDpFP8eqsS2NnyKFFo4dFTkNPREVSRIeUTGF2YzYxLjE5LjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjAwMDAwMDAwMAAfQ7Z1QITngQCjo4EAAIAQAgCdASoQABAAAEcIhYWIhYSIAgIADA1gAP7/q1CAo5WBAMgAsQEABRCsABgAGFgv9AAIAACjlYEBkACxAQAFEKwAGAAYWC/0AAgAAKOVgQJYALEBAAUQrAAYABhYL/QACAAAo5WBAyAAsQEABRCsABgAGFgv9AAIAAAcU7trkbuPs4EAt4r3gQHxggGj8IED', 'base64');
const headers = { 'X-NRCS-Client': 'web' };

async function withReview(browser: Browser, playback: 'native' | 'simulated', exercise: (args: {
  page: Page; form: Locator; review: Locator; openStory: () => Promise<void>; bulletinId: string; storyId: string; alternativeId: string;
}) => Promise<void>) {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  let editor: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    if (playback === 'native') {
      test.skip(!await admin.page.evaluate(() => Boolean(document.createElement('video').canPlayType('video/webm; codecs="vp8"'))), 'This browser cannot preview the VP8 fixture');
    }
    const id = `media-preview-${Date.now()}`;
    const initial = await (await admin.page.request.get('/api/v1/data')).json();
    const upload = async (label: string, suffix: string) => {
      const file = await admin.page.request.post('/api/v1/media/upload', {
        headers: { ...headers, 'Content-Type': 'video/webm', 'X-File-Name': `clip-${suffix}.webm` }, data: video,
      });
      expect(file.ok()).toBe(true);
      const { data } = await file.json();
      return { c: 'media', op: 'upsert', id: `${id}-${suffix}`, d: { ...data, id: `${id}-${suffix}`, title: label,
        fileName: `clip-${suffix}.webm`, mediaType: 'VIDEO', durationSeconds: 1, tags: [] } };
    };
    const first = await upload('لقطة أولى للمعاينة', 'first');
    const alternative = await upload('لقطة بديلة للمعاينة', 'replacement');
    const storyId = `${id}-story`;
    const slug = 'قصة معاينة اللقطات';
    const setup = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [first, alternative,
      { c: 'bulletins', op: 'upsert', id, d: { ...initial.collections.bulletins[0].d, id, title: 'نشرة معاينة الفيديو', editorId: 'usr-2', status: 'PLANNING', approvalSteps: [] } },
      { c: 'bulletinStories', op: 'upsert', id: storyId, d: { id: storyId, bulletinId: id, slug, script: 'مقدمة التقرير',
        type: 'PKG', status: 'DRAFT', rank: 1500, floated: true, clipMediaId: first.id, clipSeconds: 1 } },
    ] } });
    expect((await setup.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);

    editor = await signIn(browser, 'editor@akhbar.tv');
    const { page } = editor;
    await page.goto(`/bulletins/${id}`);
    const openStory = () => page.getByRole('button', { name: `فتح ${slug}`, exact: true }).click();
    await openStory();
    const form = page.getByTestId('story-editor');
    const review = form.getByRole('region', { name: 'معاينة مادة القصة' });
    // Ignore native decoder events for this player only in the simulated cases.
    // The file, review and decision still use the real server.
    if (playback === 'simulated') await page.evaluate(() => {
      for (const type of ['loadeddata', 'playing', 'error']) {
        window.addEventListener(type, event => {
          if (event.isTrusted && event.target instanceof HTMLVideoElement &&
              event.target.getAttribute('aria-label') === 'فيديو مادة النشرة') event.stopImmediatePropagation();
        }, true);
      }
    });
    await exercise({ page, form, review, openStory, bulletinId: id, storyId, alternativeId: alternative.id });
  } finally {
    await editor?.close();
    await admin.close();
  }
}

test('the bulletin editor can stop the initial preview and manually review a replacement', async ({ browser }) => {
  await withReview(browser, 'native', async ({ page, form, review, openStory, bulletinId, storyId, alternativeId }) => {
    await expect(review.getByLabel('الوقت المتبقي للمعاينة')).toBeVisible();
    await expect(review.getByRole('button', { name: 'اعتماد المادة', exact: true })).toBeDisabled();
    await review.getByRole('button', { name: 'إيقاف المعاينة وطلب بديل', exact: true }).click();
    await expect(review.getByRole('status')).toContainText('أُوقفت المادة وطُلب بديل');

    await form.getByRole('button', { name: 'تغيير', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'إرفاق من مكتبة الوسائط' });
    await picker.getByRole('searchbox').fill('لقطة بديلة للمعاينة');
    await picker.getByRole('button', { name: /لقطة بديلة للمعاينة/ }).click();
    await picker.getByRole('button', { name: 'اعتماد المرفقات' }).click();
    await expect(form.getByLabel('مدة اللقطة (ثوانٍ أو دقائق:ثوانٍ)')).toHaveValue('1');
    await form.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(form).toBeHidden();
    await openStory();
    await expect(review.getByRole('status')).toContainText('معاينة واعتماد يدوي');
    await expect(review.getByLabel('الوقت المتبقي للمعاينة')).toHaveCount(0);
    await review.getByRole('button', { name: 'معاينة الفيديو', exact: true }).click();
    await review.locator('video').evaluate(async (player: HTMLVideoElement) => { player.muted = true; await player.play(); });
    await review.getByRole('button', { name: 'اعتماد المادة', exact: true }).click();
    await expect(review.getByRole('status')).toContainText('اعتُمدت المادة يدويًا');
    // The initial data snapshot is paginated and can omit this bulletin's stories.
    const context = await page.request.post('/api/v1/data/context', { headers, data: { collection: 'bulletins', id: bulletinId } });
    expect(context.ok()).toBe(true);
    const { rows } = await context.json();
    expect(rows.find((row: { id: string }) => row.id === storyId)?.d)
      .toMatchObject({ rank: 1500, floated: true, status: 'DRAFT', mediaReview: { mediaId: alternativeId, decision: 'MANUAL' } });
  });
});

test('a simulated decoder failure blocks manual approval and keeps replacement available', async ({ browser }) => {
  await withReview(browser, 'simulated', async ({ review }) => {
    await review.getByRole('button', { name: 'معاينة الفيديو' }).click();
    const player = review.locator('video');
    const approve = review.getByRole('button', { name: 'اعتماد المادة' });
    await player.dispatchEvent('loadeddata');
    await expect(approve).toBeDisabled();
    await player.evaluate(video => {
      Object.defineProperty(video, 'error', { value: { code: 4 } });
      video.dispatchEvent(new Event('error'));
    });
    await expect(review.getByRole('alert')).toContainText('صيغة');
    await expect(review.getByRole('alert')).toContainText('الاعتماد التلقائي');
    await expect(review.getByLabel('الوقت المتبقي للمعاينة')).toBeVisible();
    await expect(approve).toBeDisabled();
    await review.getByRole('button', { name: 'إيقاف المعاينة وطلب بديل' }).click();
    await expect(review.getByRole('status')).toContainText('أُوقفت المادة وطُلب بديل');
    await expect(review.getByLabel('الوقت المتبقي للمعاينة')).toHaveCount(0);
  });
});

test('a simulated successful retry requires fresh playback before manual approval', async ({ browser }) => {
  await withReview(browser, 'simulated', async ({ review }) => {
    await review.getByRole('button', { name: 'معاينة الفيديو' }).click();
    const player = review.locator('video');
    const approve = review.getByRole('button', { name: 'اعتماد المادة' });
    await player.dispatchEvent('playing');
    await expect(approve).toBeEnabled();
    await player.dispatchEvent('error');
    await expect(approve).toBeDisabled();
    await review.getByRole('button', { name: 'إعادة محاولة التشغيل' }).click();
    await expect(review.getByRole('alert')).toHaveCount(0);
    await player.dispatchEvent('loadeddata');
    await expect(approve).toBeDisabled();
    await player.dispatchEvent('playing');
    await approve.click();
    await expect(review.getByRole('status')).toContainText('اعتُمدت المادة يدويًا');
  });
});


test('detects direct external clip metadata and keeps a manual mm:ss duration', async ({ browser }) => {
  await withReview(browser, 'native', async ({ page, form, openStory, bulletinId, storyId }) => {
    const url = 'https://video.example.test/fixture.webm';
    await page.route(url, route => route.fulfill({ contentType: 'video/webm', body: video }));
    await form.getByRole('button', { name: 'إزالة اللقطة' }).click();
    await form.getByLabel('رابط فيديو خارجي').fill(url);
    const duration = form.getByLabel('مدة اللقطة (ثوانٍ أو دقائق:ثوانٍ)');
    await form.getByRole('button', { name: 'كشف المدة تلقائيًا' }).click();
    await expect(duration).toHaveValue('1');
    await duration.fill('04:30');
    await expect(form.getByLabel('توقيت القصة')).toContainText('CLIP 04:30');
    await form.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(form).toBeHidden();
    await openStory();
    await expect(duration).toHaveValue('270');
    const context = await page.request.post('/api/v1/data/context', { headers, data: { collection: 'bulletins', id: bulletinId } });
    const { rows } = await context.json();
    expect(rows.find((row: { id: string }) => row.id === storyId)?.d).toMatchObject({ clipSeconds: 270, clipUrl: url });
  });
});
