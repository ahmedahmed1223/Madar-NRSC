import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { loadCachedPackage } from '../../scripts/graphics-lab/package.mjs';
import { importMadarZip } from '../../scripts/graphics-lab/import-madar-zip.mjs';

for (const ext of ['webm', 'mp4'] as const) test('a rundown story approves and reopens an OGraf ' + ext + ' package offline', async ({ browser }) => {
  const videoFilename = 'video.' + ext;
  const uniqueSlug = 'تقرير ميداني للجرافيك ' + ext;
  test.setTimeout(90_000);
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 390, height: 844 },
  });
  try {
    await page.goto('/bulletins');
    await page.getByRole('tab', { name: 'نشرات اليوم' }).click();
    await page.getByRole('button', { name: 'نشرة جديدة', exact: true }).click();
    const form = page.locator('#form-page-root');
    await form.getByRole('radio', { name: /نشرة فارغة/ }).click();
    await form.getByLabel('عنوان النشرة', { exact: true }).fill('بروفة OGraf');
    await form.getByRole('button', { name: 'إنشاء وفتح الرانداون' }).click();
    await page.getByRole('button', { name: 'قصة جديدة', exact: true }).click();
    await page.getByRole('menuitem', { name: /تقرير/ }).first().click();
    const editor = page.getByTestId('story-editor');
    if (process.env.E2E_OGRAF_STUDIO_URL) {
      const href = process.env.E2E_OGRAF_STUDIO_URL;
      let designerRequest: { url: string; referer?: string } | undefined;
      await page.context().route(href, async route => {
        designerRequest = { url: route.request().url(), referer: route.request().headers().referer };
        await route.fulfill({ contentType: 'text/html', body: '<title>Studio entry test</title><main>Studio entry test</main>' });
      });
      const designerLink = editor.getByRole('link', { name: 'فتح مصمّم قوالب OGraf' });
      await expect(designerLink).toHaveAttribute('href', href);
      await expect(designerLink).toHaveAttribute('rel', 'noopener noreferrer');
      const [designer] = await Promise.all([page.waitForEvent('popup'), designerLink.click()]);
      await expect(designer.getByRole('main')).toHaveText('Studio entry test');
      expect(designerRequest).toEqual({ url: href, referer: undefined });
      expect(await designer.evaluate(() => window.opener)).toBeNull();
      await designer.close();
    }

    const slug = editor.locator('#story-slug');
    await slug.fill(uniqueSlug);
    await editor.locator('#story-script').fill('مقدمة خبرية تجريبية لرحلة اعتماد حزمة الجرافيك.');
    await editor.getByRole('button', { name: 'اختيار من مكتبة الوسائط' }).click();
    const fixture = await readFile('scripts/graphics-lab/fixture/' + videoFilename);
    const media = page.getByRole('dialog', { name: 'إرفاق من مكتبة الوسائط' });
    await media.locator('input[type=file]').setInputFiles({ name: 'b-roll-ograf.' + ext, mimeType: 'video/' + ext, buffer: fixture });
    await media.getByRole('button', { name: 'اعتماد المرفقات' }).last().click();
    await editor.locator('#story-clip-seconds').fill('5');

    const ograf = editor.getByRole('group', { name: 'جرافيك OGraf للقصة' });
    await ograf.getByRole('button', { name: 'إضافة قالب OGraf' }).click();
    await ograf.getByRole('combobox', { name: 'قالب OGraf' }).selectOption('madar.notice.v1');
    await ograf.getByRole('textbox', { name: 'عنوان التنويه' }).fill('تابعوا التغطية');
    await ograf.getByRole('textbox', { name: 'معلومة إضافية' }).fill('بعد قليل');
    await ograf.getByRole('textbox', { name: 'بداية الظهور (ثوانٍ)' }).fill('00:01');
    await ograf.getByRole('textbox', { name: 'نهاية الظهور (ثوانٍ)' }).fill('٠٠:٠٣');
    await ograf.getByRole('button', { name: 'معاينة فوق الفيديو' }).click();
    const video = ograf.locator('video');
    await expect(video).toBeVisible();
    await expect(video).not.toHaveAttribute('controls', '');
    await expect(ograf.getByRole('slider', { name: 'موضع معاينة القصة' })).toBeEnabled();
    await ograf.getByRole('button', { name: 'اذهب إلى بداية الشارة' }).click();
    await expect(ograf.getByText('تابعوا التغطية', { exact: true })).toBeVisible();
    await expect(ograf.getByText('تنويه', { exact: true }).last()).toBeVisible();
    await ograf.screenshot({ path: test.info().outputPath('story-ograf-390.png') });
    await expect(ograf.getByRole('button', { name: 'تنزيل حزمة OGraf المعتمدة' })).toHaveCount(0);
    await video.evaluate(el => { (el as HTMLVideoElement).currentTime = 4; });
    await expect(ograf.getByText('تابعوا التغطية', { exact: true })).toBeHidden();
    expect(await ograf.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);

    await slug.press('Control+s');
    await expect(editor).toBeHidden();
    const data = (await (await page.request.get('/api/v1/data')).json()).collections;
    const story = data.bulletinStories.find((row: { d: { slug: string } }) => row.d.slug === uniqueSlug).d;
    expect(story.ografCue).toEqual({ templateId: 'madar.notice.v1', title: 'تابعوا التغطية', subtitle: 'بعد قليل', inMs: 1000, outMs: 3000 });
    await page.goto('/bulletins/' + story.bulletinId + '?story=' + story.id);
    await expect(ograf.getByRole('combobox', { name: 'قالب OGraf' })).toHaveValue('madar.notice.v1');
    const ografTitle = ograf.getByRole('textbox', { name: 'عنوان التنويه' });
    await expect(ografTitle).toHaveValue('تابعوا التغطية');
    await ografTitle.fill('تنويه غير محفوظ');
    await expect.poll(() => page.evaluate(id =>
      Object.entries(localStorage).find(([key]) => key.startsWith('madar-form-draft:v1:bulletin-story:') && key.endsWith(':' + id))?.[1],
    story.id)).toContain('تنويه غير محفوظ');
    await page.reload();
    await expect(ografTitle).toHaveValue('تنويه غير محفوظ');
    const original = (await (await page.request.get('/api/v1/data')).json()).collections.bulletinStories
      .find((row: { d: { id: string } }) => row.d.id === story.id).d;
    expect(original.ografCue.title).toBe('تابعوا التغطية');
    await ografTitle.fill('تابعوا التغطية');
    await editor.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(editor).toBeHidden();

    const storyUrl = '/bulletins/' + story.bulletinId + '?story=' + story.id;
    await page.goto(storyUrl);
    const review = editor.getByRole('region', { name: 'معاينة مادة القصة' });
    await review.getByRole('button', { name: 'معاينة الفيديو', exact: true }).click();
    await review.locator('video').evaluate(async player => { const video = player as HTMLVideoElement; video.muted = true; await video.play(); });
    await review.getByRole('button', { name: 'اعتماد المادة', exact: true }).click();
    await expect(review.getByRole('status')).toContainText('اعتُمدت المادة يدويًا');
    const exportButton = ograf.getByRole('button', { name: 'تنزيل حزمة OGraf المعتمدة' });
    await expect(exportButton).toHaveCount(0);
    await page.reload();
    await editor.getByRole('button', { name: 'حفظ واعتماد للهواء', exact: true }).click();
    await expect(editor).toBeHidden();
    await page.goto(storyUrl);
    await expect(exportButton).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
    const downloadPath = await download.path();
    if (!downloadPath) throw new Error('Missing downloaded OGraf archive');
    const zip = await JSZip.loadAsync(await readFile(downloadPath));
    const manifest = JSON.parse(await zip.file('package.json')!.async('text'));
    expect(manifest).toMatchObject({
      schemaVersion: 1, templateId: 'madar.notice.v1',
      cues: [{ title: 'تابعوا التغطية', subtitle: 'بعد قليل', inMs: 1000, outMs: 3000 }],
      video: { bytes: fixture.length, ...(ext === 'mp4' ? { mimeType: 'video/mp4' } : {}) },
    });
    expect(download.suggestedFilename()).toBe(`madar-ograf-${story.id}-v${manifest.revision}.zip`);
    expect(await zip.file(videoFilename)!.async('nodebuffer')).toEqual(fixture);
    expect(JSON.parse(await zip.file('approval.json')!.async('text')).purpose).toBe('LOCAL_PREVIEW_ONLY');
    const root = await mkdtemp(join(tmpdir(), 'madar-downloaded-story-'));
    const archive = join(root, 'Madar approved.zip');
    const cache = join(root, 'cache');
    try {
      await writeFile(archive, await readFile(downloadPath));
      expect(await importMadarZip(archive, cache)).toMatchObject(manifest);
      await rm(archive);
      expect(await loadCachedPackage(cache)).toMatchObject(manifest);
      expect(await readFile(join(cache, String(manifest.revision), videoFilename))).toEqual(fixture);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    await ografTitle.fill('تصحيح بعد الاعتماد');
    await expect(exportButton).toHaveCount(0);
  } finally {
    await close();
  }
});
