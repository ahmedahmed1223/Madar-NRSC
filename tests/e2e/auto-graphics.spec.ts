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

test('Arabic production brief previews a timed vertical plan before replacing the current project', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 390, height: 844 },
  });
  try {
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    const title = work.getByLabel('عنوان الفيديو');
    const before = await title.inputValue();
    await work.getByLabel('وصف المقارنة').fill([
      'أنشئ فيديو عمودي عن زيارات المركز لمدة ٢٣ ثانية، اعرض الاتجاه ثم رتّب القيم ثم اختم بنسبة التغيير',
      'الأحد: ١٠', 'الإثنين: ٢٠', 'الثلاثاء: ٣٠',
    ].join('\n'));
    const propose = work.getByRole('button', { name: 'تطبيق الوصف' });
    await propose.click();
    const review = work.getByRole('region', { name: 'مراجعة خطة الفيديو' });
    await expect(review.getByRole('listitem')).toHaveCount(4);
    await expect(review.getByRole('button', { name: 'اعتماد الخطة' })).toBeDisabled();
    await expect(title).toHaveValue(before);
    await review.getByRole('button', { name: 'إلغاء الخطة' }).click();
    await expect(title).toHaveValue(before);
    await propose.click();
    await review.getByLabel('مصدر الخطة').fill('تقرير تجريبي');
    await review.getByRole('button', { name: /الترتيب/ }).click();
    await expect(review.getByLabel('معاينة المشهد 3')).toBeVisible();
    expect(await work.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await review.getByRole('button', { name: 'اعتماد الخطة' }).click();
    await expect(title).toHaveValue('زيارات المركز');
    await expect(work.getByLabel('مدة الفيديو بالثواني')).toHaveValue('23');
    await expect(work.getByLabel('أبعاد الفيديو')).toHaveValue('9:16');
    await expect(work.locator('.ag-cuts button')).toHaveCount(4);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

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
    await work.getByLabel('ملف الموسيقى', { exact: true }).setInputFiles({ ...silentWave(), name: 'background.wav' });
    await expect(work.getByText('الموسيقى · background.wav', { exact: true })).toBeVisible();
    await work.getByLabel('بدء التعليق عند الثانية').selectOption('2');
    const audioFile = page.waitForEvent('download');
    await work.getByRole('button', { name: 'حفظ مع الصوت' }).click();
    const bundle = await audioFile;
    expect(bundle.suggestedFilename()).toMatch(/\.madarav$/);
    await work.getByRole('button', { name: 'إزالة ملف التعليق' }).click();
    await work.getByRole('button', { name: 'إزالة ملف الموسيقى' }).click();
    await work.getByLabel('فتح مشروع').setInputFiles(await bundle.path());
    await page.getByRole('button', { name: 'فتح المشروع', exact: true }).click();
    await expect(work.getByText('فُتح المشروع مع الصوت.')).toBeVisible();
    await expect(work.getByLabel('بدء التعليق عند الثانية')).toHaveValue('2');
    await expect(work.getByText('التعليق · test.wav', { exact: true })).toBeVisible();
    await expect(work.getByText('الموسيقى · background.wav', { exact: true })).toBeVisible();
    await work.getByLabel('خفض الموسيقى أثناء التعليق').uncheck();
    await work.getByText('إنشاء خلفية موسيقية محلية',{exact:true}).click();
    await work.getByLabel('طابع الخلفية').selectOption('soft');
    await work.getByLabel('رقم التنويع').fill('57');
    await work.getByRole('button',{name:'تحضير مقطع للمراجعة'}).click();
    const preview = work.getByLabel('معاينة المقطع المحلي');
    await expect(preview).toBeVisible();
    expect(await preview.evaluate(async (node:HTMLAudioElement) => {
      await node.play();
      const length = node.duration;
      node.pause();
      return length;
    })).toBeCloseTo(9.6,1);
    const include = work.getByRole('button',{name:'استخدام المقطع المراجع'});
    await expect(include).toBeDisabled();
    await work.getByRole('checkbox',{name:/راجعت المقطع/}).check();
    await include.click();
    await page.getByRole('alertdialog').getByRole('button',{name:'العودة',exact:true}).click();
    await expect(work.getByText('الموسيقى · background.wav',{exact:true})).toBeVisible();
    await include.click();
    await page.getByRole('button',{name:'استبدال الموسيقى',exact:true}).click();
    await expect(work.getByText('الموسيقى · madar-local-soft-100-57.wav',{exact:true})).toBeVisible();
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
    const archive = page.waitForEvent('download');
    await work.getByRole('button',{name:'حزمة أرشفة محلية ZIP'}).click();
    await page.getByRole('button',{name:'تنزيل الحزمة',exact:true}).click();
    expect((await archive).suggestedFilename()).toBe('madar-delivery.zip');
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
