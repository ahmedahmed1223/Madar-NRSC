import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

function textPdf() {
  const text = 'BT /F 16 Tf 20 200 Td (Madar local text) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length '+text.length+' >>\nstream\n'+text+'endstream',
  ];
  let output = '%PDF-1.4\n';
  const offsets = objects.map((object,i) => {
    const offset = output.length;
    output += (i+1)+' 0 obj\n'+object+'\nendobj\n';
    return String(offset).padStart(10,'0')+' 00000 n \n';
  });
  const end = output.length;
  output += 'xref\n0 6\n0000000000 65535 f \n'+offsets.join('')+'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n'+end+'\n%%EOF\n';
  return Buffer.from(output,'ascii');
}

test('reads PDF and RSS locally, stages the chosen text and requests Mashhad only on explicit search', async ({browser}) => {
  const {page,errors,close} = await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block'});
  try {
    const requests:string[] = [];
    const binding = 'e'.repeat(64);
    await page.route('**/api/v1/media-archive/capabilities', route => route.fulfill({json:{enabled:true,transcript:true,play:false,binding}}));
    await page.route('**/api/v1/media-archive/transcripts?*',route => {
      requests.push(route.request().url());
      return route.fulfill({json:{items:[{materialId:'mock',title:'زيارة المكتبة',canPlay:false,
        matches:[{text:'افتتاح القاعة',startMs:54000}]}],nextCursor:null}});
    });
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    await work.getByText(/تحرير المشاهد ·/).click();
    await work.getByText('تحويل نص أو خبر إلى مشاهد').click();
    const upload = work.getByLabel('استيراد مصدر النص');
    await upload.setInputFiles({name:'test.pdf',mimeType:'application/pdf',buffer:textPdf()});
    await expect(work.getByText('Madar local text',{exact:true})).toBeVisible();
    const copy = work.getByLabel('النص أو مسودة المساعد');
    await expect(copy).toHaveValue('');
    await upload.setInputFiles({name:'feed.rss',mimeType:'application/rss+xml',
      buffer:Buffer.from('<rss><channel><item><title>تقرير</title><description><![CDATA[<b>بيان</b> اليوم]]></description></item></channel></rss>')});
    await expect(work.getByText('بيان اليوم',{exact:true})).toBeVisible();
    await work.getByRole('button',{name:'نسخ المقتطف إلى المسودة'}).click();
    await expect(copy).toHaveValue('بيان اليوم');
    await copy.clear();
    await expect(work.getByText('اقتباس من مَشهد')).toBeVisible();
    await work.getByText('اقتباس من مَشهد').click();
    await work.getByPlaceholder('عبارة من التفريغ').fill('افتتاح');
    expect(requests).toHaveLength(0);
    await work.getByRole('button',{name:'بحث في التفريغ'}).click();
    await work.getByRole('button',{name:'إرفاق المقطع مع توقيته'}).click();
    await page.getByRole('button',{name:'نقل المقتطف',exact:true}).click();
    await expect(copy).toHaveValue('افتتاح القاعة');
    expect(new URL(requests[0]).searchParams.get('binding')).toBe(binding);
    await expect(work.getByLabel('مرجع النص')).toHaveValue(/00:54/);
    await work.getByText('قاموس النطق وتجربة صوت الجهاز').click();
    await work.getByLabel('قاموس المشروع').fill('المكتبة = المَكْتَبَة');
    await work.getByRole('textbox',{name:'نص التعليق',exact:true}).fill('زيارة المكتبة');
    await expect(work.getByText('زيارة المَكْتَبَة',{exact:true})).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('a mobile starter accepts a licensed local map and reopens its editable pins', async ({browser}) => {
  const {page,errors,close} = await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',viewport:{width:390,height:844}});
  try {
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    await work.getByText('البدء بقالب مشروع').click();
    await work.getByLabel('نوع المشروع').selectOption('2');
    await work.getByRole('button',{name:'معاينة القالب'}).click();
    await work.getByRole('button',{name:'اعتماد الخطة'}).click();
    await expect(work.getByLabel('أبعاد الفيديو')).toHaveValue('4:5');
    await work.getByText(/تحرير المشاهد ·/).click();
    await work.getByLabel('نوع المشهد').selectOption('map');
    const upload = work.getByLabel('إرفاق خريطة محلية');
    await expect(upload).toBeDisabled();
    await work.getByLabel('مصدر صورة الخريطة').fill('خريطة تجريبية');
    await work.getByRole('checkbox',{name:/راجعت دقة/}).check();
    const image = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 320; canvas.height = 200;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#12BFAA'; ctx.fillRect(0,0,250,170);
      return canvas.toDataURL().split(',')[1];
    });
    await upload.setInputFiles({name:'sample.png',mimeType:'image/png',buffer:Buffer.from(image,'base64')});
    await work.getByLabel('اسم النقطة').fill('المكتبة');
    await work.getByRole('button',{name:'إضافة نقطة إلى الخريطة'}).click();
    const marker = work.getByLabel('النقطة 1',{exact:true});
    await expect(marker).toHaveValue('المكتبة');
    await work.getByText('إضافة بالإحداثيات الجغرافية').click();
    await work.getByLabel('الحد الشمالي').fill('٤٠');
    await work.getByLabel('الحد الجنوبي').fill('٢٠');
    await work.getByLabel('الحد الشرقي').fill('٤٠');
    await work.getByLabel('الحد الغربي').fill('٣٠');
    await work.getByRole('button',{name:'اعتماد حدود الصورة'}).click();
    await work.getByLabel('اسم النقطة').fill('المدرسة');
    await work.getByLabel('خط العرض').fill('٢٥');
    await work.getByLabel('خط الطول').fill('٣٥');
    await work.getByRole('button',{name:'تثبيت النقطة بالإحداثيات'}).click();
    await expect(work.getByLabel('رأسي ٪').last()).toHaveValue('75');
    const save = page.waitForEvent('download');
    await work.getByRole('button',{name:'حفظ المشروع',exact:true}).click();
    const path = await (await save).path();
    await marker.fill('تعديل');
    await work.getByLabel('فتح مشروع',{exact:true}).setInputFiles(path!);
    await page.getByRole('button',{name:'فتح المشروع',exact:true}).click();
    await expect(marker).toHaveValue('المكتبة');
    await expect(work.getByLabel('النقطة 2',{exact:true})).toHaveValue('المدرسة');
    await work.getByLabel('مدة المشهد بالثواني').fill('3');
    await work.getByText('تصدير الصور للمونتاج').click();
    const movie = page.waitForEvent('download');
    await work.getByRole('button',{name:'المشهد الشفاف MOV'}).click();
    expect((await movie).suggestedFilename()).toMatch(/-alpha\.mov$/);
    await (await movie).saveAs(test.info().outputPath('sample-alpha.mov'));
    expect(await work.evaluate(n => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('a structured Arabic reply preserves the requested duration and supports editing after confirmation', async ({browser}) => {
  const {page,errors,close} = await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block', viewport: {width:390,height:844}});
  try {
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    await work.getByLabel('مدة الفيديو بالثواني').fill('23');
    const review = work.getByRole('region',{name:'مراجعة خطة الفيديو'});
    await work.getByText(/تحرير المشاهد ·/).click();
    await work.getByText('تحويل نص أو خبر إلى مشاهد').click();
    await work.getByLabel('النص أو مسودة المساعد').fill('افتتاح | المقدمة | أهلاً | ٤\nاقتباس | ليلى | كتابي | ١٩');
    await work.getByLabel('مرجع النص').fill('تقرير المكتبة');
    await work.getByRole('button',{name:'مراجعة المشاهد قبل الاستبدال'}).click();
    await expect(review.getByRole('listitem')).toHaveCount(2);
    await expect(work.locator('.ag-cuts button')).toHaveCount(3);
    await review.getByRole('button',{name:'اعتماد الخطة'}).click();
    await expect(work.getByLabel('مدة الفيديو بالثواني')).toHaveValue('23');
    await work.locator('.ag-cuts button').last().click();
    await expect(work.getByLabel('مدة المشهد بالثواني')).toHaveValue('19');
    await expect(work.getByLabel('نوع المشهد')).toHaveValue('quote');
    const copy = work.getByRole('textbox', { name: 'نص المشهد', exact: true });
    await expect(copy).toHaveValue('كتابي');
    await copy.fill('كتاب جديد');
    await expect(copy).toHaveValue('كتاب جديد');
    expect(await work.evaluate(n => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
