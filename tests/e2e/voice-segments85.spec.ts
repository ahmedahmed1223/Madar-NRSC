import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('M086 mobile records 60 + 15 seconds with a manual restart and no real microphone', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv');
  try {
    page.setDefaultTimeout(8000);
    await page.setViewportSize({width:390,height:844});
    await page.route('**/api/v1/ai-workspace/generation*', route => route.fulfill({json:{data:{enabled:true,allowedModels:['qwen3:8b'],defaultModel:'qwen3:8b',requestKey:Date.now()+'.synthetic'}}}));
    await page.route('**/api/v1/ai/voice/status*', route => route.fulfill({json:{success:true,data:{available:true,provider:'openai',maxBytes:500000,consentRequired:false}}}));
    let calls = 0;
    await page.route('**/api/v1/ai/voice/transcribe*', route => route.fulfill({json:{success:true,data:{text:++calls === 1 ? 'المقطع الأول' : 'المقطع الثاني'}}}));
    await page.clock.install();
    await page.evaluate(() => {
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>({getTracks:()=>[{stop(){}}]})});
      Object.defineProperty(window,'MediaRecorder',{configurable:true,value:class {
        static isTypeSupported(){return true;}
        state = 'inactive';
        mimeType = 'audio/webm';
        ondataavailable = (_event:{data:Blob})=>{};
        onstop = ()=>{};
        start(){this.state='recording';}
        stop(){this.state='inactive';this.ondataavailable({data:new Blob(['synthetic'])});this.onstop();}
      }});
    });
    await page.getByRole('button',{name:/^فتح مساحة الذكاء الاصطناعي/}).click();
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await dock.getByRole('button',{name:'بدء محادثة',exact:true}).click();
    const tools = dock.getByRole('button', { name: 'أدوات ومقترحات المحادثة', exact: true });
    if (await tools.getAttribute('aria-expanded') === 'false') await tools.click();
    await dock.getByText('الصوت على الجهاز',{exact:true}).click();
    const record = dock.locator('button[aria-label="إملاء سحابي"]');
    await expect(record).toBeVisible();
    await record.click();
    const stop = dock.getByRole('button',{name:'إيقاف التسجيل السحابي'});
    await expect(stop).toBeVisible();
    await page.clock.fastForward(52000);
    await expect(dock.getByText(/سيتوقف التسجيل قريبًا/)).toBeVisible();
    await page.clock.fastForward(8000);
    await expect(dock.getByText('المقطع الأول',{exact:true})).toBeVisible();
    await expect(stop).toHaveCount(0);
    await dock.getByRole('button',{name:'متابعة الإملاء السحابي بمقطع جديد'}).click();
    await expect(stop).toBeVisible();
    await page.clock.fastForward(15000);
    await stop.click();
    await expect(dock.locator('bdi').filter({hasText:/المقطع الأول\s+المقطع الثاني/})).toBeVisible();
    expect(calls).toBe(2);
  } finally {await page.context().close();}
});
