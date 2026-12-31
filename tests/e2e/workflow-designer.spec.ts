import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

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
    const stationId=await scope.getByLabel('المحطة',{exact:true}).inputValue();
    const departmentId=await scope.getByLabel('القسم',{exact:true}).inputValue();
    const policyUrl='/api/v1/hr/policy?'+new URLSearchParams({stationId,departmentId});
    const before=await (await page.request.get(policyUrl)).json();
    expect(before.policy).toBeNull();
    await panel.getByRole('button',{name:'تهيئة السياسة'}).click();
    await panel.getByLabel('بداية الفترة').fill('2037-01-01');
    await panel.getByLabel('نهاية الفترة').fill('2037-12-31');
    await panel.getByLabel('مسار الاعتماد').selectOption('BOTH');
    const stages=panel.getByRole('list',{name:'معاينة ترتيب الاعتماد'}).getByRole('listitem');
    await expect(stages).toHaveText(['تقديم الطلب','←مدير القسم','←الموارد البشرية','←اعتماد نهائي']);
    expect((await (await page.request.get(policyUrl)).json()).policy).toBeNull();
    await panel.getByRole('button',{name:'حفظ سياسة الإجازات'}).click();
    await page.getByRole('button',{name:'حفظ السياسة',exact:true}).click();
    await expect(panel.getByText('حُفظت السياسة بإصدار جديد.')).toBeVisible();
    const saved=(await (await page.request.get(policyUrl)).json()).policy;
    expect(saved).toMatchObject({version:1,types:[{approval:'BOTH'}]});
    await panel.getByRole('button',{name:'تعديل السياسة'}).click();
    await panel.getByLabel('مسار الاعتماد').selectOption('HR');
    await designer.getByRole('tab',{name:'المهام والتكليفات والمشاريع'}).click();
    await page.getByRole('button',{name:'تجاهل التغييرات',exact:true}).click();
    await expect(designer.getByRole('region',{name:'سير عمل المهام والتكليفات'})).toBeVisible();
    expect((await (await page.request.get(policyUrl)).json()).policy).toEqual(saved);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {await close();}
});
