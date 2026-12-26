import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';
import { mp4Fixture } from '../uploadFixtures';

test('MD-05/06/07 previews the transferred clip, recovers from a bad video and keeps DOC out of the form', async ({ browser, browserName }, testInfo) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  try {
    await openNav(page, 'مكتبة الوسائط');
    await page.getByRole('button', { name: 'رفع مادة وسائط جديدة' }).click();
    const input = page.locator('#media-file-input');
    const url = page.locator('#media-url-input');
    const title = page.locator('#media-title-input');
    const preview = page.getByLabel('معاينة الفيديو قبل الحفظ');
    const transfer = page.getByRole('status').filter({ hasText: 'اكتمل نقل الملف' });
    const failure = page.getByRole('status').filter({ hasText: 'تعذّرت معاينة الفيديو' });
    await expect(page.locator('#media-type-select option[value=DOCUMENT]')).toHaveText('وثيقة صحفية / بيان (PDF)');
    await expect(page.locator('#media-file-types')).toContainText('وثائق PDF فقط');
    await input.setInputFiles({ name: 'ملف.mp4', mimeType: 'video/mp4', buffer: mp4Fixture('invalid movie') });
    await expect(transfer).toContainText('أكمل البيانات واحفظ المادة');
    await expect(failure).toBeVisible();
    await expect(preview).toHaveCount(0);
    await failure.getByRole('button', { name: 'إعادة المعاينة' }).click();
    await expect(failure).toBeVisible();
    const ext = process.platform === 'win32' && browserName === 'webkit' ? 'mp4' : 'webm';
    await input.setInputFiles('tests/fixtures/archive-timing.' + ext);
    await expect(transfer).toContainText('archive-timing.' + ext);
    await expect(failure).toHaveCount(0);
    await expect(preview).toBeVisible();
    await expect(preview).toHaveJSProperty('controls', true);
    await expect(preview).toHaveJSProperty('paused', true);
    await expect.poll(() => preview.evaluate((el: HTMLVideoElement) => el.duration)).toBeGreaterThan(0);
    await preview.evaluate(async (el: HTMLVideoElement) => { el.muted = true; await el.play(); });
    await expect.poll(() => preview.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(0);
    await preview.evaluate((el: HTMLVideoElement) => el.pause());
    await preview.screenshot({ path: testInfo.outputPath('upload-video.png') });
    const link = await url.inputValue();
    await input.setInputFiles({ name: 'بيان.doc', mimeType: 'application/msword', buffer: Buffer.from('doc') });
    await expect(page.getByText('الوثائق المدعومة بصيغة PDF فقط.')).toBeVisible();
    await expect(url).toHaveValue(link);
    await expect(title).toHaveValue('archive-timing');
    await expect(preview).toBeVisible();
    await expect(page.getByRole('button', { name: 'فتح المادة', exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});
