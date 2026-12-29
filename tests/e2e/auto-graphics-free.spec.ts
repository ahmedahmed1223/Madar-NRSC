import {stat} from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { signIn } from './helpers';

test('free studio keeps pictures local, edits and exports a video and reviews a direct image prompt', async ({browser,browserName})=>{
  const {page,close,errors}=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block'});
  try {
    const png=await page.evaluate(()=>{
      const c=document.createElement('canvas');c.width=320;c.height=180;
      const ctx=c.getContext('2d')!;
      ctx.fillStyle='#33596f';ctx.fillRect(0,0,320,180);
      ctx.fillStyle='#efdbbb';ctx.fillRect(20,20,160,95);
      return c.toDataURL();
    });
    const sent:Record<string,unknown>[]=[];
    await page.route('**/api/v1/ai-workspace/**',route=>{
      const req=route.request();
      if(req.method()==='GET')return route.fulfill({json:{data:{models:[{provider:'openai',model:'gpt-image-2.6-flare',reference:true}]}}});
      const data=req.postDataJSON();sent.push(data);
      if(!req.url().endsWith('/images'))return route.abort();
      return route.fulfill({json:{data:data.action==='review'?
        {requestKey:'review-test',confirmation:'confirmed-test',maximum:'0.01'}:{image:png}}});
    });
    await page.goto('/media/auto-graphics');
    const work=page.locator('.ag-work'),free=work.getByRole('region',{name:'الوضع الحر'});
    const button=(name:string)=>free.getByRole('button',{name,exact:true});
    const open=work.getByRole('button',{name:'الوضع الحر',exact:true});
    await open.click();
    const content='افتتاح مركز التدريب\nبدء الجولة الميدانية';
    await free.getByLabel('نص الفيديو').fill(content);
    await free.getByLabel('مصدر النص أو الصور').fill('وكالة الاختبار');
    await free.getByText('إضافة صور',{exact:false}).click();
    const input=free.getByLabel('صور الفيديو',{exact:true});
    await expect(input).toBeDisabled();
    await free.getByLabel('أملك حق استخدام هذه الصور').check();
    await input.setInputFiles(['a','b'].map(n=>({name:n+'.png',mimeType:'image/png',buffer:Buffer.from(png.split(',')[1],'base64')})));
    await expect(free.getByLabel('إزالة الصورة 2')).toBeVisible();
    await free.getByLabel('مدة المشاهد بالثواني').fill('6');
    await button('إنشاء معاينة محلية').click();
    await expect(free.getByLabel('معاينة الشرائح المختارة')).toBeVisible();
    await button('تشغيل المعاينة').click();
    await expect(button('إيقاف المعاينة')).toBeVisible();
    for(const width of [1366,768,390,320]){
      await page.setViewportSize({width,height:800});
      await expect.poll(()=>work.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
      if(width===1366 || width===390)await page.screenshot({path:test.info().outputPath('free-'+width+'.png')});
    }
    await page.setViewportSize({width:1366,height:800});
    await button('تحرير الفيديو وتصديره').click();
    await expect(work.getByLabel('عنوان الفيديو')).toHaveValue('افتتاح مركز التدريب');
    await expect(work.locator('.ag-cuts button')).toHaveCount(2);
    const exportBtn=work.getByRole('button',{name:/^تصدير الفيديو (MP4|WebM)/});
    if(browserName==='chromium'){
      await expect(exportBtn).toBeEnabled();
      const result=page.waitForEvent('download');
      await exportBtn.click();
      const download=await result;
      expect((await stat(await download.path())).size).toBeGreaterThan(1024);
      expect(download.suggestedFilename()).toMatch(/\.(mp4|webm)$/);
    }
    await open.click();
    await expect(free.getByLabel('نص الفيديو')).toHaveValue(content);
    await button('صورة من وصف').click();
    const description='شاطئ هادئ عند الغروب';
    await free.getByLabel('صِف الصورة التي تريدها').fill(description);
    expect(sent).toHaveLength(0);
    await button('مراجعة طلب الصورة').click();
    const confirm=page.getByRole('alertdialog').getByRole('button',{name:'توليد الصورة'});
    await expect(confirm).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(sent[0].prompt).toBe(description);
    expect(sent[0]).not.toHaveProperty('reference');
    await confirm.click();
    const save=button('تنزيل PNG');
    await expect(button('اعتماد الصورة')).toBeEnabled();
    await expect(save).toBeDisabled();
    await button('اعتماد الصورة').click();
    await expect(save).toBeEnabled();
    const pngResult=page.waitForEvent('download');
    await save.click();
    expect((await pngResult).suggestedFilename()).toMatch(/\.png$/);
    expect(sent[1]).toMatchObject({prompt:description,action:'generate',consent:true,requestKey:'review-test',confirmation:'confirmed-test'});
    expect(JSON.stringify(sent)).not.toContain('وكالة الاختبار');
    expect(errors).toEqual([]);
  }finally{await close();}
});
