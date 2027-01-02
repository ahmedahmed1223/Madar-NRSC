import {expect,test} from '@playwright/test';
import {signIn} from './helpers';

test('project accent survives a mobile edit and opening the picker does not upload files',async({browser})=>{
 const admin=await signIn(browser,'admin@akhbar.tv',{viewport:{width:390,height:844}});
 const {page}=admin;
 try{
  await page.goto('/work-projects');
  const requests:string[]=[];
  page.on('request',request=>{if(request.url().includes('/media/upload'))requests.push(request.url());});
  await page.getByRole('button',{name:'مشروع جديد',exact:true}).click();
  await page.getByLabel('الاسم',{exact:true}).fill('تجربة ألوان المشروع');
  await page.getByRole('button',{name:'فيروزي',exact:true}).click();
  const picker=page.waitForResponse(r=>r.url().endsWith('/work-projects/covers'));
  await page.getByRole('button',{name:'اختيار صورة من المكتبة'}).click();
  expect((await picker).status()).toBe(200);
  await page.getByRole('button',{name:'إغلاق الصور'}).click();
  await page.getByRole('button',{name:'حفظ',exact:true}).click();
  await expect(page.locator('[data-project-accent="teal"]').first()).toBeVisible();
  await page.getByRole('button',{name:'إعدادات المشروع',exact:true}).click();
  await expect(page.getByRole('button',{name:'فيروزي',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'بنفسجي',exact:true}).click();
  await page.getByRole('button',{name:'حفظ',exact:true}).click();
  await expect(page.locator('[data-project-accent="violet"]').first()).toBeVisible();
  expect(requests).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
 }finally{await admin.close();}
});
