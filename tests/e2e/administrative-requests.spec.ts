import { expect,test } from '@playwright/test';
import { signIn } from './helpers';
import { headers,sync,revealWorkControls } from './work-controls-helpers';

test('administrative request review and minimal dispatch stay distinct on desktop and mobile',async({browser})=>{
 const admin=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block'});
 let owner:Awaited<ReturnType<typeof signIn>>|undefined,reviewer:Awaited<ReturnType<typeof signIn>>|undefined;
 try{
  const data=(await(await admin.page.request.get('/api/v1/data')).json()).collections;
  await sync(admin.page,['usr-2','usr-3','usr-7'].map(id=>{const row=data.users.find((r:any)=>r.id===id);return {c:'users',id,op:'upsert',baseV:row.v,d:{...row.d,stationId:'gaza',...(id==='usr-2'?{departmentId:'administration',customPermissions:['requests.manage','tasks.create_assign','tasks.view','requests.view']}:{})}};}));
  const id='social-'+Date.now();
  const config=await admin.page.request.post('/api/v1/administrative-requests/categories',{headers,data:{id,name:'زيارة اجتماعية تجريبية',stationId:'gaza',departmentId:'administration',reviewerId:'usr-2',enabled:true}});expect(config.ok()).toBeTruthy();
  owner=await signIn(browser,'journalist@akhbar.tv',{viewport:{width:390,height:844},serviceWorkers:'block'});
  await owner.page.goto('/requests');await revealWorkControls(owner.page);await owner.page.getByRole('button',{name:'طلبات إدارية',exact:true}).click();
  const modal=owner.page.getByRole('dialog',{name:'الطلبات الإدارية'});await expect(modal).toBeVisible();await modal.getByText('طلب إداري جديد',{exact:true}).click();
  await modal.getByLabel('الفئة والمحطة').selectOption(id);await modal.getByLabel('التفاصيل',{exact:true}).fill('طلب تجريبي خاص لا ينتقل إلى المهمة');
  await modal.getByRole('button',{name:'إرسال للمراجعة',exact:true}).click();await expect(modal.getByText('بانتظار المراجعة',{exact:true})).toBeVisible();
  expect(await owner.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await owner.page.screenshot({path:test.info().outputPath('admin-request-mobile.png')});
  reviewer=await signIn(browser,'editor@akhbar.tv',{viewport:{width:1440,height:900},serviceWorkers:'block'});
  await reviewer.page.goto('/requests');await revealWorkControls(reviewer.page);await reviewer.page.getByRole('button',{name:'طلبات إدارية',exact:true}).click();
  const dialog=reviewer.page.getByRole('dialog',{name:'الطلبات الإدارية'});await expect(dialog).toBeVisible();
  const article=dialog.locator('article').filter({hasText:'زيارة اجتماعية تجريبية'});await article.getByRole('button',{name:'مراجعة الطلب',exact:true}).click();
  await article.getByLabel('سبب القرار').fill('تمت مراجعة الطلب');await article.getByRole('button',{name:'تأكيد الإجراء',exact:true}).click();
  await expect(article.getByText('موافقة إدارية',{exact:true})).toBeVisible();await article.getByRole('button',{name:'إحالة إلى مهمة'}).click();
  await article.getByLabel('المنفذ').selectOption('usr-7');await article.getByLabel('موجز التنفيذ').fill('متابعة التنسيق المطلوب');await article.getByRole('button',{name:'تأكيد إنشاء التكليف'}).click();
  await expect(article.getByRole('button',{name:'فتح المهمة الأصلية'})).toBeVisible();await reviewer.page.screenshot({path:test.info().outputPath('admin-request-desktop.png')});
  const bootstrap=(await(await reviewer.page.request.get('/api/v1/data')).json()).collections;
  expect(bootstrap.tasks.some((row:any)=>row.d.title==='تكليف إداري'&&row.d.description==='متابعة التنسيق المطلوب')).toBe(true);
  expect(JSON.stringify(bootstrap.requests)).not.toContain('طلب تجريبي خاص لا ينتقل إلى المهمة');
 }finally{await owner?.close();await reviewer?.close();await admin.close();}
});
