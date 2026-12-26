import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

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
    const save = page.waitForEvent('download');
    await work.getByRole('button',{name:'حفظ المشروع',exact:true}).click();
    const path = await (await save).path();
    await marker.fill('تعديل');
    await work.getByLabel('فتح مشروع',{exact:true}).setInputFiles(path!);
    await page.getByRole('button',{name:'فتح المشروع',exact:true}).click();
    await expect(marker).toHaveValue('المكتبة');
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
