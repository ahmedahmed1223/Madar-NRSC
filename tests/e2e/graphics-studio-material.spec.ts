import {expect,test} from '@playwright/test';
import {signIn} from './helpers';

test('a local video texture starts at the frozen frame, masks text and keeps undo and restore',async ({browser})=>{
  const {page,close,errors}=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block'});
  try {
    await page.goto('/media/graphics-studio');
    const stack=page.getByRole('region',{name:'طبقات التصميم'});
    const props=page.getByRole('region',{name:'خصائص الطبقة'});
    await stack.getByRole('button',{name:'إضافة نص',exact:true}).click();
    await props.getByLabel('نص الطبقة',{exact:true}).fill('النشرة');
    await stack.getByText('ألوان وخامات من ملف').click();
    await stack.getByLabel('مصدر الألوان والخامات').setInputFiles('tests/fixtures/archive-timing.webm');
    await expect(stack.getByText(/الإطار المختار عند 0\.000/)).toBeVisible();
    await stack.getByLabel('فيديو اختيار الإطار').evaluate((v:HTMLVideoElement)=>new Promise<void>(resolve=>{
      v.onseeked=()=>resolve();v.currentTime=3.5;
    }));
    await stack.getByText('التقاط الإطار الحالي').click();
    await stack.getByRole('button',{name:'معاينة خامة متحركة'}).click();
    await expect(stack.getByText(/خلال 2\.50 ث/)).toBeVisible();
    const mask=stack.getByRole('img',{name:'معاينة الخامة المتحركة'});
    await expect.poll(()=>mask.evaluate((c:HTMLCanvasElement)=>{
      const data=c.getContext('2d')!.getImageData(0,0,c.width,c.height).data;
      return data[3]===0 && data.some((v,i)=>i%4===3 && v>0);
    })).toBe(true);
    await stack.getByRole('button',{name:'إيقاف الخامة مؤقتًا'}).click();
    const apply=stack.getByRole('button',{name:'تطبيق الخامة المتحركة'});
    await expect(apply).toBeDisabled();
    await stack.getByRole('checkbox',{name:'أملك حق استخدام الصورة وتضمينها'}).check();
    await apply.click();
    const loop=page.getByRole('img',{name:'لقطة متكررة'}).first();
    await expect(loop).toBeVisible();
    await page.getByRole('button',{name:'تراجع',exact:true}).click();
    await expect(loop).toHaveCount(0);
    await page.getByRole('button',{name:'إعادة',exact:true}).click();
    await expect(loop).toBeVisible();
    await stack.getByRole('button',{name:'خامة متحركة',exact:true}).click();
    await props.getByRole('button',{name:'استعادة الأصل وإزالة الخامة'}).click();
    await props.getByRole('button',{name:'الحقول',exact:true}).click();
    await expect(props.getByLabel('نص الطبقة',{exact:true})).toHaveValue('النشرة');
    expect(errors).toEqual([]);
  } finally {await close();}
});

test('designer samples local pixels, preserves the original text and freezes a local video',async ({browser}) => {
  const {page,close,errors} = await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block'});
  try {
    await page.goto('/media/graphics-studio');
    const stack = page.getByRole('region',{name:'طبقات التصميم'});
    const props = page.getByRole('region',{name:'خصائص الطبقة'});
    const timeline = page.getByRole('region',{name:'الخط الزمني'});
    const rows = timeline.getByRole('listitem');
    await stack.getByText('ألوان وخامات من ملف').click();
    const upload = stack.getByLabel('مصدر الألوان والخامات');
    const {picture,clip} = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width=180;c.height=100;
      const ctx=c.getContext('2d')!;
      ctx.fillStyle='#f04020';ctx.fillRect(0,0,90,100);
      ctx.fillStyle='#20a0d0';ctx.fillRect(90,0,90,100);
      const picture=c.toDataURL().split(',')[1];
      const stream=c.captureStream(15);
      const recorder=new MediaRecorder(stream,{mimeType:'video/webm'});
      const parts:Blob[]=[];
      const stopped=new Promise<void>(resolve=>{recorder.onstop=()=>resolve();});
      recorder.ondataavailable=e=>parts.push(e.data);
      recorder.start();
      for (let frame=0;frame<14;frame++){
        ctx.fillStyle=frame<6?'#198551':'#6443b7';ctx.fillRect(0,0,180,100);
        await new Promise(resolve=>setTimeout(resolve,70));
      }
      recorder.stop(); await stopped;
      stream.getTracks().forEach(t=>t.stop());
      const binary=new Uint8Array(await new Blob(parts).arrayBuffer());
      return {picture,clip:btoa(String.fromCharCode(...binary))};
    });
    await upload.setInputFiles({name:'sample.png',mimeType:'image/png',buffer:Buffer.from(picture,'base64')});
    await expect(stack.getByRole('button',{name:'معاينة الخامة'})).toHaveCount(0);
    await stack.getByRole('button',{name:'اختيار #f04020'}).click();
    await stack.getByRole('button',{name:'تطبيق اللون'}).click();
    await expect(props.locator('input[type=color]')).toHaveValue('#f04020');
    await stack.getByRole('button',{name:'إضافة نص',exact:true}).click();
    await props.getByLabel('نص الطبقة',{exact:true}).fill('في الميدان');
    const count=await rows.count();
    await stack.getByRole('button',{name:'قطّارة الألوان'}).click({position:{x:12,y:15}});
    await expect(stack.locator('code')).toHaveText('#f04020');
    await stack.getByRole('button',{name:'معاينة الخامة'}).click();
    const preview=stack.getByAltText('معاينة الخامة المقصوصة');
    await expect(preview).toBeVisible();
    const mask = await preview.evaluate(async (img:HTMLImageElement)=>{
      await img.decode();
      const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;
      const ctx=c.getContext('2d')!; ctx.drawImage(img,0,0);
      const values=ctx.getImageData(0,0,c.width,c.height).data;
      return {corner:values[3],ink:values.some((v,i)=>i%4===3 && v>0)};
    });
    expect(mask).toEqual({corner:0,ink:true});
    const apply = stack.getByRole('button',{name:'تطبيق الخامة'});
    await expect(apply).toBeDisabled();
    await stack.getByRole('checkbox',{name:'أملك حق استخدام الصورة وتضمينها'}).check();
    await apply.click();
    await expect(rows).toHaveCount(count+1);
    await page.getByRole('button',{name:'تراجع',exact:true}).click();
    await expect(rows).toHaveCount(count);
    await page.getByRole('button',{name:'إعادة',exact:true}).click();
    await expect(rows).toHaveCount(count+1);
    await stack.getByRole('button',{name:'خامة ثابتة',exact:true}).click();
    await props.getByRole('button',{name:'استعادة الأصل وإزالة الخامة'}).click();
    await props.getByRole('button',{name:'الحقول',exact:true}).click();
    await expect(props.getByLabel('نص الطبقة',{exact:true})).toHaveValue('في الميدان');
    await upload.setInputFiles({name:'sample.webm',mimeType:'video/webm',buffer:Buffer.from(clip,'base64')});
    const video=stack.getByLabel('فيديو اختيار الإطار');
    await expect(stack.getByText(/الإطار المختار عند/)).toBeVisible();
    await video.evaluate(async (v:HTMLVideoElement)=>{await v.play();await new Promise<void>(resolve=>{v.onended=()=>resolve();});});
    await stack.getByRole('button',{name:'التقاط الإطار الحالي'}).click();
    await expect(stack.getByText(/الإطار المختار عند 0\.000/)).toHaveCount(0);
    await stack.getByRole('button',{name:'إضافة مستطيل'}).click();
    await stack.getByRole('button',{name:'معاينة الخامة'}).click();
    await expect(preview).toBeVisible();
    await page.setViewportSize({width:390,height:844});
    await expect.poll(()=>stack.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1);
    await stack.getByRole('button',{name:'إغلاق الملف'}).click();
    await expect(video).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {await close();}
});
