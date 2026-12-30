import { test, expect, type Locator } from '@playwright/test';
import { signIn } from './helpers';

test('free and editing previews fit the actual portrait frame and keep playback reachable', async ({browser}) => {
  const {page, close, errors} = await signIn(browser, 'admin@akhbar.tv', {serviceWorkers:'block'});
  try {
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    await work.getByRole('button',{name:'الوضع الحر',exact:true}).click();
    const free = work.getByRole('region',{name:'الوضع الحر'});
    await free.getByLabel('نص الفيديو').fill('أسبوع القراءة في المدينة\nمحطات للكتب في الحدائق\nورش مجانية للأطفال');
    await free.getByLabel('مصدر النص أو الصور').fill('نشرة تجريبية');
    await free.getByLabel('المقاس').selectOption('9:16');
    await free.getByRole('button',{name:'إنشاء معاينة محلية'}).click();
    const sizes = [[1440,900],[1366,768],[768,1024],[390,844],[320,680]];
    async function checkPreview(canvas: Locator, stage: string, play: Locator) {
      await expect(canvas).toBeVisible();
      for (const [width,height] of sizes) {
        await page.setViewportSize({width,height});
        if (stage === 'editor') {
          const rate = work.getByLabel('معدل إطارات التصدير');
          const download = work.getByRole('button',{name:/^تصدير الفيديو/});
          await expect(rate).toBeVisible();
          await expect(download).toBeVisible();
          const fps = await rate.boundingBox();
          const action = await download.boundingBox();
          expect(action!.x+action!.width <= fps!.x || action!.y >= fps!.y+fps!.height).toBe(true);
          if (width===320 || width===1366) await rate.locator('..').screenshot({path:test.info().outputPath('rate-'+width+'.png')});
        }
        await canvas.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
        await expect.poll(()=>work.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(2);
        const box = await canvas.boundingBox();
        expect.soft(Math.abs(box!.width - box!.height * 9/16)).toBeLessThanOrEqual(1);
        expect.soft(box!.height).toBeGreaterThanOrEqual(Math.min(height*.49, (width-72)*16/9));
        await expect.soft(play).toBeInViewport({ratio:.95, timeout:500});
        await page.screenshot({path:test.info().outputPath(stage+'-'+width+'.png')});
      }
    }
    await checkPreview(free.getByLabel('معاينة الشرائح المختارة'), 'free', free.getByRole('button',{name:'تشغيل المعاينة'}));
    if (await page.evaluate(()=>document.fullscreenEnabled)) {
      await free.getByRole('button',{name:'تكبير معاينة الفيديو الحر'}).click();
      const shrink = free.getByRole('button',{name:'تصغير معاينة الفيديو الحر'});
      await expect(shrink).toBeInViewport();
      await free.getByRole('button',{name:'تشغيل المعاينة'}).click();
      await free.getByRole('button',{name:'إيقاف المعاينة'}).click();
      await shrink.click();
      await expect(shrink).toBeHidden();
    }
    await free.getByRole('button',{name:'تحرير الفيديو وتصديره'}).click();
    const video = work.getByLabel('معاينة الإنفوجرافيك');
    await work.getByRole('button',{name:'حدود الأمان'}).click();
    await checkPreview(video, 'editor', work.getByRole('button',{name:'تشغيل الفيديو'}));
    await page.setViewportSize({width:1366,height:768});
    for (const aspect of ['4:5','1:1','16:9']) {
      await work.getByLabel('أبعاد الفيديو').selectOption(aspect);
      const [w,h] = aspect.split(':').map(Number);
      const box = await video.boundingBox();
      expect.soft(Math.abs(box!.width - box!.height * w/h)).toBeLessThanOrEqual(1);
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});
