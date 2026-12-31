import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
// Use the native select's accessible role/name; option text is part of a wrapping label's text.
test.use({actionTimeout:10_000});

test('designer edits the canonical scoped HR policy, previews approval and guards unpublished changes', async ({browser})=>{
  const {page,close,errors}=await signIn(browser,'admin@akhbar.tv',{viewport:{width:390,height:844},serviceWorkers:'block'});
  try {
    await page.goto('/settings');
    await page.getByLabel('قسم الإعدادات',{exact:true}).selectOption('production');
    const designer=page.getByRole('region',{name:'مصمم مسارات العمل'});
    await expect(designer).toBeVisible();
    await designer.getByRole('tab',{name:'الإجازات والاعتمادات'}).click();
    const panel=designer.getByRole('region',{name:'سياسة الإجازات'});
    await expect(panel).toBeVisible();
    const scope=designer.getByRole('group',{name:'نطاق الموارد البشرية'}).or(designer.locator('[aria-label="نطاق الموارد البشرية"]'));
    const stationId=await scope.getByRole('combobox',{name:'المحطة',exact:true}).inputValue();
    const departmentId=await scope.getByRole('combobox',{name:'القسم',exact:true}).inputValue();
    const policyUrl='/api/v1/hr/policy?'+new URLSearchParams({stationId,departmentId});
    const before=await (await page.request.get(policyUrl)).json();
    expect(before.policy).toBeNull();
    await panel.getByRole('button',{name:'تهيئة السياسة'}).click();
    await panel.getByLabel('بداية الفترة').fill('2037-01-01');
    await panel.getByLabel('نهاية الفترة').fill('2037-12-31');
    await panel.getByRole('combobox',{name:'مسار الاعتماد',exact:true}).selectOption('BOTH');
    const stages=panel.getByRole('list',{name:'معاينة ترتيب الاعتماد'}).getByRole('listitem');
    await expect(stages).toHaveText(['تقديم الطلب','←مدير القسم','←الموارد البشرية','←اعتماد نهائي']);
    expect((await (await page.request.get(policyUrl)).json()).policy).toBeNull();
    await panel.getByRole('button',{name:'حفظ سياسة الإجازات'}).click();
    await page.getByRole('button',{name:'حفظ السياسة',exact:true}).click();
    await expect(panel.getByText('حُفظت السياسة بإصدار جديد.')).toBeVisible();
    const saved=(await (await page.request.get(policyUrl)).json()).policy;
    expect(saved).toMatchObject({version:1,types:[{approval:'BOTH'}]});
    await panel.getByRole('button',{name:'تعديل السياسة'}).click();
    await panel.getByRole('combobox',{name:'مسار الاعتماد',exact:true}).selectOption('HR');
    await designer.getByRole('tab',{name:'المهام والتكليفات والمشاريع'}).click();
    await page.getByRole('button',{name:'تجاهل التغييرات',exact:true}).click();
    await expect(designer.getByRole('region',{name:'سير عمل المهام والتكليفات'})).toBeVisible();
    expect((await (await page.request.get(policyUrl)).json()).policy).toEqual(saved);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {await close();}
});

test('designer configures a real administrative request category and opens the canonical project settings domain',async({browser})=>{
  const {page,close}=await signIn(browser,'admin@akhbar.tv',{viewport:{width:390,height:844},serviceWorkers:'block'});
  try {
    const data=(await(await page.request.get('/api/v1/data')).json()).collections;
    const row=data.users.find((r:any)=>r.id==='usr-2');
    const result=await page.request.post('/api/v1/data/sync',{headers:{'X-NRCS-Client':'web'},data:{ops:[{
      c:'users',id:row.id,baseV:row.v,op:'upsert',d:{...row.d,stationId:'gaza',departmentId:'administration',customPermissions:['requests.manage','requests.view']}
    }]}});
    expect(result.ok()).toBe(true);
    expect((await result.json()).results[0].ok).toBe(true);
    await page.goto('/settings');
    await page.getByLabel('قسم الإعدادات',{exact:true}).selectOption('production');
    const designer=page.getByRole('region',{name:'مصمم مسارات العمل'});
    await designer.getByRole('tab',{name:'الطلبات الإدارية',exact:true}).click();
    await designer.getByText('إعداد الفئات والمراجعين',{exact:true}).click();
    await designer.getByLabel('اسم الفئة').fill('زيارة اجتماعية تجريبية');
    await designer.getByRole('combobox',{name:'المحطة',exact:true}).selectOption('gaza');
    await designer.getByRole('combobox',{name:'قسم الإدارة الفعلي',exact:true}).selectOption('administration');
    await designer.getByRole('combobox',{name:'المراجع المخوّل',exact:true}).selectOption('usr-2');
    await designer.getByRole('button',{name:'حفظ الفئة',exact:true}).click();
    await expect.poll(async()=>{
      const response=await page.request.get('/api/v1/administrative-requests/categories');
      return (await response.json()).categories?.some((c:any)=>c.name==='زيارة اجتماعية تجريبية'&&c.reviewerId==='usr-2');
    }).toBe(true);
    await expect(designer.getByText('إعداد الفئات والمراجعين',{exact:true})).toBeVisible();
    await designer.getByRole('tab',{name:'المهام والتكليفات والمشاريع'}).click();
    await designer.getByRole('button',{name:'فتح المشاريع وإعداداتها'}).click();
    await expect(page).toHaveURL(/\/work-projects$/);
  }finally{await close();}
});
