import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

function silentWave() {
  const bytes = Buffer.alloc(16044);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(16000, 40);
  return { name: 'test.wav', mimeType: 'audio/wav', buffer: bytes };
}

test('local infographic supports Arabic values, responsive preview, project reopen and real video with audio', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 1440, height: 900 },
  });
  try {
    const calls: string[] = [];
    page.on('request', request => {
      if (/api\/v1\/(ai-workspace\/threads|graphics-studio|cg\/|ograf\/)/.test(request.url())) calls.push(request.url());
    });
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    await expect(work.locator('output')).toContainText('٥٠٪');
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => work.evaluate(n => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
      if (width === 1440) await work.screenshot({ path: test.info().outputPath('auto-1440.png') });
      if (width === 390) {
        await page.screenshot({ path: test.info().outputPath('auto-390.png') });
        await work.getByRole('button', { name: 'الصوت', exact: true }).click();
        await expect(work.getByRole('button', { name: 'تسجيل التعليق' })).toBeInViewport();
        await work.getByRole('button', { name: 'البيانات', exact: true }).click();
        await expect(work.getByLabel('وصف المقارنة')).toBeInViewport();
      }
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    await work.getByLabel('استيراد بيانات').setInputFiles({
      name: 'visits.csv', mimeType: 'text/csv', buffer: Buffer.from('الاسم,القيمة\nأمس,١٥٠\nاليوم,١٢٠'),
    });
    await expect(work.locator('output')).toContainText('انخفاض ٢٠٪');
    await work.getByLabel('وصف المقارنة').fill('اعرض «الزيارات» في ٦ ثوان');
    await work.getByRole('button', { name: 'تطبيق الوصف' }).click();
    await expect(work.getByLabel('مدة الفيديو بالثواني')).toHaveValue('6');
    await work.getByText(/تحرير المشاهد ·/).click();
    await work.getByText('تحويل نص أو خبر إلى مشاهد').click();
    await work.getByLabel('النص أو مسودة المساعد').fill('افتتاح | أهلاً بكم');
    await work.getByLabel('مرجع النص').fill('مصدر تدريبي');
    const file = page.waitForEvent('download');
    await work.getByText('حفظ المشروع', { exact: true }).click();
    const json = await (await file).path();
    await work.getByLabel('عنوان الفيديو').fill('اختبار');
    await work.getByLabel('مرجع النص').fill('مصدر آخر');
    await work.getByLabel('فتح مشروع').setInputFiles(json!);
    await page.getByRole('button', { name: 'فتح المشروع', exact: true }).click();
    await expect(work.getByLabel('عنوان الفيديو')).toHaveValue('الزيارات');
    await expect(work.getByLabel('مرجع النص')).toHaveValue('مصدر تدريبي');
    await work.getByText('تحويل نص أو خبر إلى مشاهد').click();
    await work.getByLabel('أبعاد الفيديو').selectOption('9:16');
    await expect(work.locator('canvas')).toHaveAttribute('height','1280');
    await work.getByText('تصدير الصور للمونتاج').click();
    const png = page.waitForEvent('download');
    await work.getByRole('button', { name: 'الإطار الحالي PNG' }).click();
    expect((await png).suggestedFilename()).toMatch(/\.png$/);
    await work.getByLabel('نوع المشهد').selectOption('trend');
    await work.getByText('إضافة بعد الحالي').click();
    await work.getByLabel('عنوان المشهد').fill('اليوم');
    await work.getByLabel('نص المشهد').fill('مقارنة الزيارات');
    await expect(work.getByLabel('مدة الفيديو بالثواني')).toHaveValue('10');
    await work.getByRole('button', { name: 'تقديم المشهد' }).click();
    await expect(work.getByLabel('عنوان المشهد')).toHaveValue('اليوم');
    await work.getByRole('button', { name: 'حذف المشهد' }).click();
    await expect(work.getByLabel('مدة الفيديو بالثواني')).toHaveValue('6');
    await work.getByLabel('أبعاد الفيديو').selectOption('16:9');
    const srt = page.waitForEvent('download');
    await work.getByRole('button', { name: 'ترجمة SRT' }).click();
    expect((await srt).suggestedFilename()).toMatch(/\.srt$/);
    await work.getByLabel('ملف التعليق', { exact: true }).setInputFiles(silentWave());
    await expect(work.getByText('التعليق · test.wav', { exact: true })).toBeVisible();
    await work.getByRole('button', { name: 'تشغيل الفيديو' }).click();
    await work.getByRole('button', { name: 'إيقاف مؤقت' }).click();
    await work.getByRole('button', { name: /تصدير الفيديو/ }).click();
    await work.getByText('إلغاء التصدير').click();
    await expect(work.getByText('أُلغي التصدير.')).toBeVisible();
    const download = page.waitForEvent('download', { timeout: 17000 });
    await work.getByRole('button', { name: /تصدير الفيديو/ }).click();
    const video = await download;
    expect(video.suggestedFilename()).toMatch(/\.(mp4|webm)$/);
    await video.saveAs(test.info().outputPath('sample.' + video.suggestedFilename().split('.').pop()));
    await work.getByRole('button', { name: 'حفظ الفيديو في المكتبة' }).click();
    await page.getByRole('button', { name: 'رفع وحفظ', exact: true }).click();
    await expect(work.getByText('حُفظ الفيديو في المكتبة.')).toBeVisible();
    await page.getByRole('navigation', { name: 'مساحات الوسائط' }).getByRole('link', { name: 'مكتبة الوسائط' }).click();
    await page.getByRole('button', { name: 'مغادرة الفيديو', exact: true }).click();
    await expect(work).toHaveCount(0);
    expect(calls).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
