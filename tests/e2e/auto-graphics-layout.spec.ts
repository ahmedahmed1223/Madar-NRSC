import {test,expect} from '@playwright/test';
import {signIn} from './helpers';

test('editor and advanced cutting preserve state on desktop, tablet and small screens',async({browser})=>{
  const {page,close,errors}=await signIn(browser,'admin@akhbar.tv',{viewport:{width:1366,height:768},serviceWorkers:'block'});
  try {
    await page.goto('/media/auto-graphics');
    const w=page.locator('.ag-work');
    const title=w.getByLabel('عنوان الفيديو');
    await title.fill('اختبار العمل المشترك');
    const time=w.getByLabel('موضع التشغيل',{exact:true});
    const initial=await time.inputValue();
    await w.getByRole('button',{name:'متقدّم',exact:true}).click();
    await expect(time).toHaveValue(initial);
    await expect(title).toHaveValue('اختبار العمل المشترك');
    await w.getByLabel('تكبير الشريط').selectOption('2');
    await w.getByRole('button',{name:'تأخير القطع ثانية'}).click();
    await expect(w.locator('.ag-cuts button').nth(1)).toContainText('8 ث');
    await expect(w.getByLabel('مدة الفيديو بالثواني')).toHaveValue('15');
    await w.getByRole('button',{name:'تراجع',exact:true}).click();
    await expect(w.locator('.ag-cuts button').nth(1)).toContainText('7 ث');
    for(const width of [1366,768,390,320]){
      await page.setViewportSize({width,height:768});
      await expect.poll(()=>w.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
      if (await page.evaluate(() => document.fullscreenEnabled)) await expect.poll(async () => {
        const guides = await w.getByRole('button', { name: 'حدود الأمان' }).boundingBox();
        const expand = await w.getByRole('button', { name: 'تكبير المعاينة' }).boundingBox();
        return guides && expand ? Math.abs(guides.y - expand.y) : Infinity;
      }).toBeLessThanOrEqual(2);
      if(width===1366||width===390) await page.screenshot({path:test.info().outputPath('advanced-'+width+'.png')});
    }
    await w.getByRole('button',{name:'بسيط',exact:true}).click();
    await expect(title).toHaveValue('اختبار العمل المشترك');
    await expect(w.getByLabel('تكبير الشريط')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
