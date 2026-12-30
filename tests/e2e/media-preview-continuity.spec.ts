import { readFileSync } from 'node:fs';
import { expect, test, type Locator } from '@playwright/test';
import { localPlaybackServer } from './archivePlaybackFixture';
import { signIn } from './helpers';

test('media layouts keep the same player and details return its read position', async ({ browser, browserName, baseURL }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const native = process.platform === 'win32' && browserName === 'webkit';
  const ext = native ? 'mp4' : 'webm';
  const url = '/qa/library-preview.' + ext;
  const bytes = readFileSync('tests/fixtures/archive-timing.' + ext);
  const proxy = native ? await localPlaybackServer(baseURL!, bytes, path => path === url) : undefined;
  try {
    if (!native) await page.route('**' + url, route => {
      const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
      const start = Number(range?.[1] ?? 0);
      const end = Math.min(Number(range?.[2] || bytes.length - 1), bytes.length - 1);
      if (start > end) return route.fulfill({ status: 416 });
      return route.fulfill({
        contentType: 'video/webm', status: range ? 206 : 200, body: bytes.subarray(start, end + 1),
        headers: { 'Accept-Ranges': 'bytes', ...(range && { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` }) },
      });
    });
    const id = 'media-preview-continuity';
    const title = 'اختبار موضع المعاينة';
    const result = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'media', id, op: 'upsert', d: {
        id, title, fileName: 'preview.' + ext, mediaType: 'VIDEO', url, durationSeconds: 4, tags: [],
      } }] },
    });
    expect((await result.json()).results[0]).toMatchObject({ ok: true });
    await page.goto((proxy?.url ?? '') + '/media');
    const modes = page.getByRole('group', { name: 'طريقة عرض المواد' });
    const inspector = page.getByRole('complementary', { name: 'المعاينة السريعة' });
    const quick = inspector.locator('video');
    const at = (player: Locator, time: number) =>
      expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.seeking ? -1 : video.currentTime)).toBeCloseTo(time, 1);
    await page.getByRole('button', { name: 'معاينة سريعة · ' + title, exact: true }).click();
    await expect.poll(() => quick.evaluate((video: HTMLVideoElement) => video.duration)).toBeGreaterThan(2);
    await quick.evaluate((video: HTMLVideoElement) => {
      video.dataset.continuity = 'original';
      video.currentTime = 1.25;
    });
    // First validate the real media seek, then compare each transfer with the actual
    // paused frame. Native decoders can settle on a nearby timestamp.
    await at(quick,1.25);
    const start = await quick.evaluate((video: HTMLVideoElement) => video.currentTime);
    for (const label of ['عرض القائمة', 'معرض المعاينة', 'جدول التفاصيل', 'عرض الصور المصغّرة']) {
      await modes.getByRole('button', { name: label }).click();
      await expect(quick).toHaveAttribute('data-continuity', 'original');
      await at(quick, start);
    }
    await inspector.getByRole('button', { name: 'فتح التفاصيل والتحرير' }).click();
    const dialog = page.getByRole('dialog', { name: 'معاينة المادة: ' + title });
    const full = dialog.locator('video').first();
    await at(full, start);
    await expect(full).toHaveJSProperty('paused', true);
    await full.evaluate((video: HTMLVideoElement) => { video.currentTime = 2; });
    await at(full,2);
    const returned = await full.evaluate((video: HTMLVideoElement) => video.currentTime);
    await dialog.getByRole('button', { name: 'إغلاق', exact: true }).first().click();
    await at(quick, returned);
    await expect(quick).toHaveJSProperty('paused', true);
    for (const preference of ['reduce', 'off']) {
      await inspector.getByRole('button', { name: 'إغلاق المعاينة السريعة' }).click();
      if (preference === 'reduce') await page.emulateMedia({ reducedMotion: 'reduce' });
      else {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.evaluate(() => { document.documentElement.dataset.motion = 'off'; });
      }
      await page.getByRole('button', { name: 'معاينة سريعة · ' + title, exact: true }).click();
      await expect(inspector).toHaveCSS('animation-name', 'none');
    }
    expect(errors).toEqual([]);
  } finally {
    try { await close(); } finally { proxy?.close(); }
  }
});
