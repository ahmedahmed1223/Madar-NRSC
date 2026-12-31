import {expect,test} from '@playwright/test';
import {signIn} from './helpers';
// Native selects nested in labels contain option text; target their accessible combobox name.
test.use({actionTimeout:10_000});
test('create project template, canonical link, guarded board move and mobile layout',async({browser})=>{
 const admin=await signIn(browser,'admin@akhbar.tv');
 const {page}=admin;
 try{
  const {collections}=await (await page.request.get('/api/v1/data')).json();
  const [settings]=collections.settings;
  const seed=await page.request.post('/api/v1/data/sync',{headers:{'X-NRCS-Client':'web'},data:{ops:[
   {c:'settings',id:settings.id,op:'upsert',baseV:settings.v,d:{...settings.d,taskWorkflow:{...settings.d.taskWorkflow,requireReview:true,requireChecklistComplete:true}}},
   {c:'tasks',id:'project-e2e-task',op:'upsert',d:{id:'project-e2e-task',title:'تغطية المشروع الاختبارية',creatorId:'usr-1',assigneeId:'usr-1',status:'TODO',priority:'NORMAL',checklist:[{id:'required',text:'فحص التسليم',done:false}]}}
  ]}});
  expect((await seed.json()).results.every((r:{ok:boolean})=>r.ok)).toBe(true);
  await page.goto('/work-projects');
  await page.getByRole('button',{name:'مشروع جديد',exact:true}).click();
  await page.getByLabel('الاسم',{exact:true}).fill('مشروع التغطية الآلي');
  await page.getByRole('combobox',{name:'نوع المشروع',exact:true}).selectOption('EDITORIAL');
  await page.getByRole('button',{name:'حفظ',exact:true}).click();
  await expect(page.getByRole('heading',{name:'مشروع التغطية الآلي',exact:true})).toBeVisible();
  await page.getByLabel('بحث السجل',{exact:true}).fill('تغطية المشروع الاختبارية');
  await page.getByRole('button',{name:'بحث',exact:true}).click();
  await page.getByLabel('السجل المتاح',{exact:true}).selectOption('project-e2e-task');
  await page.getByRole('button',{name:'ربط',exact:true}).click();
  await expect(page.getByText('المهام المتاحة',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'اللوحة',exact:true}).click();
  const card=page.locator('[data-sortable-item="project-e2e-task"]');
  await expect(card).toBeVisible();
  const handle=card.getByRole('button',{name:/اسحب لإعادة ترتيب/});
  const from=await handle.boundingBox(),to=await page.locator('[data-sortable-list="col:IN_PROGRESS"]').boundingBox();
  expect(from&&to).toBeTruthy();
  await page.mouse.move(from!.x+from!.width/2,from!.y+from!.height/2);
  await page.mouse.down();await page.mouse.move(to!.x+to!.width/2,to!.y+50,{steps:12});await page.mouse.up();
  await expect(page.locator('[data-sortable-list="col:IN_PROGRESS"] [data-sortable-item="project-e2e-task"]')).toBeVisible();
  const status=card.getByRole('combobox',{name:/حالة المهمة/});
  // A project template never makes COMPLETED available before the canonical review.
  await expect(status.locator('option[value="COMPLETED"]')).toHaveCount(0);
  await page.setViewportSize({width:390,height:844});
  await expect(page.locator('[data-sortable-item="project-e2e-task"]')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBeTruthy();
  await page.getByRole('button',{name:'إعدادات المشروع',exact:true}).click();
  await page.getByRole('combobox',{name:'الحالة',exact:true}).selectOption('ARCHIVED');
  await page.getByRole('button',{name:'حفظ',exact:true}).click();
  await page.getByRole('button',{name:'اللوحة',exact:true}).click();
  await expect(page.locator('[data-sortable-item="project-e2e-task"]')).toBeVisible();
  await expect(page.locator('[data-sortable-item="project-e2e-task"] input[type=checkbox]').first()).toBeDisabled();
  // The archived project itself is not a second task system; the canonical task remains in place.
  expect(admin.errors).toEqual([]);
 }finally{await admin.close();}
});
