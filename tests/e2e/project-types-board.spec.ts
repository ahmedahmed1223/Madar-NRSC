import {expect,test} from '@playwright/test';
import {signIn} from './helpers';

test('custom project type, stage creation and persistent order without changing task state',async({browser})=>{
 const admin=await signIn(browser,'admin@akhbar.tv');
 const {page}=admin;
 try{
  await page.goto('/settings/project-types');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('إضافة نوع').click();
  await page.getByLabel('اسم النوع 6').fill('تغطية خاصة');
  await page.getByRole('combobox',{name:'قالب المراحل'}).last().selectOption('EDITORIAL');
  await button('حفظ أنواع المشاريع').click();
  await expect(page.getByText('حُفظت أنواع المشاريع.')).toBeVisible();
  await page.goto('/work-projects');
  await button('مشروع جديد').click();
  await page.getByLabel('الاسم',{exact:true}).fill('تغطية محلية');
  await page.getByRole('combobox',{name:'نوع المشروع',exact:true}).selectOption({label:'تغطية خاصة'});
  await button('حفظ').click();
  await button('اللوحة').click();
  const todo=page.locator('[data-sortable-list="col:TODO"]');
  const cards=todo.locator('[data-sortable-item]');
  for(const name of ['قائمة المصادر','زيارة الموقع']){
   await button('إضافة مهمة إلى أفكار وتكليف').click();
   const modal=page.getByRole('dialog');
   await modal.getByLabel('عنوان المهمة').fill(name);
   await modal.getByRole('button',{name:'إنشاء المهمة'}).click();
   await expect(todo.getByText(name,{exact:true})).toBeVisible();
  }
  await expect(cards).toHaveCount(2);
  await cards.last().getByRole('button',{name:/اسحب لإعادة ترتيب/}).press('ArrowUp');
  await expect(cards.first()).toContainText('زيارة الموقع');
  await page.reload();
  await button('اللوحة').click();
  await expect(cards.first()).toContainText('زيارة الموقع');
  await page.setViewportSize({width:390,height:844});
  await expect(cards).toHaveCount(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 }finally{await admin.close();}
});
