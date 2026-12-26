import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('inserts a local photo, animates a crop and reopens the Arabic overlay and attribution', async ({browser})=>{
  const {page,errors,close} = await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block'});
  try {
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    const png = await page.evaluate(()=>{
      const canvas = document.createElement('canvas');
      canvas.width=320; canvas.height=180;
      const ctx = canvas.getContext('2d')!;
      for (let i=0;i<320;i++) { ctx.fillStyle='hsl('+i+' 90% 50%)'; ctx.fillRect(i,0,1,180); }
      return canvas.toDataURL().split(',')[1];
    });
    await work.getByText(/تحرير المشاهد ·/).click();
    await work.getByRole('button',{name:'إدراج صورة بعد الحالي'}).click();
    const picker = work.getByLabel('ملف صورة المشهد');
    await expect(picker).toBeDisabled();
    await work.getByLabel('مصدر الصورة').fill('أرشيف التدريب');
    await work.getByLabel('لدي حق استخدام الصورة').check();
    await picker.setInputFiles({name:'test.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
    await work.getByLabel('حركة الصورة').selectOption('left');
    await work.getByLabel('عنوان المشهد',{exact:true}).fill('مشهد تدريبي');
    await work.getByLabel('موضع العنوان').selectOption('top');
    await work.getByLabel('تركيز أفقي').fill('40');
    const preview=work.locator('canvas[aria-label="معاينة الإنفوجرافيك"]');
    const frame=()=>preview.evaluate(c=>(c as HTMLCanvasElement).toDataURL('image/png'));
    const original=await frame();
    await work.getByLabel('موضع التشغيل').fill('14');
    await expect.poll(frame).not.toBe(original);
    const download=page.waitForEvent('download');
    await work.getByText('حفظ المشروع',{exact:true}).click();
    await work.getByLabel('فتح مشروع').setInputFiles(await (await download).path());
    await expect(work.getByText(/فُتح المشروع/)).toBeVisible();
    await work.locator('.ag-cuts button').nth(2).click();
    await expect(work.getByLabel('حركة الصورة')).toHaveValue('left');
    await expect(work.getByLabel('تركيز أفقي')).toHaveValue('40');
    await expect(work.getByLabel('عنوان المشهد',{exact:true})).toHaveValue('مشهد تدريبي');
    await expect(work.getByAltText('نقطة التركيز على صورة أرشيف التدريب')).toBeVisible();
    await expect.poll(frame).toBe(original);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
