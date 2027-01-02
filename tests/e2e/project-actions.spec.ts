import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('project actions preserve originals across card and detail, trash and restore on a narrow screen', async ({browser})=>{
  const {page,close,errors} = await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',viewport:{width:390,height:844}});
  const button = (name:string)=>page.getByRole('button',{name,exact:true});
  const title = (name:string)=>page.getByRole('heading',{level:1,name,exact:true});
  const menu = (name:string)=>button('إجراءات المشروع — '+name);
  const act = async (name:string, action:string, nextName?:string)=>{
    await menu(name).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button',{name:action,exact:true}).click();
    if(nextName)await dialog.getByRole('textbox',{name:'اسم المشروع'}).fill(nextName);
    const response = page.waitForResponse(r=>r.url().endsWith('/actions')&&r.request().method()==='POST');
    await dialog.getByRole('button',{name:'تأكيد',exact:true}).click();
    expect((await response).ok()).toBeTruthy();
    await expect(dialog).toHaveCount(0);
  };
  try {
    await page.goto('/work-projects');
    await button('مشروع جديد').click();
    await page.getByLabel('الاسم',{exact:true}).fill('مشروع إجراءات الاختبار');
    await button('حفظ').click();
    await expect(title('مشروع إجراءات الاختبار')).toBeVisible();
    const original = page.url();
    const renamed = 'مشروع التحرير التجريبي', copy = 'نسخة تجريبية مستقلة';
    await act('مشروع إجراءات الاختبار','إعادة تسمية',renamed);
    await expect(title(renamed)).toBeVisible();
    await act(renamed,'نسخ المشروع',copy);
    await expect(title(copy)).toBeVisible();
    expect(page.url()).not.toBe(original);
    await button('كل المشاريع').click();
    await page.setViewportSize({width:320,height:610});
    await act(renamed,'أرشفة المشروع');
    await expect(page).toHaveURL(original);
    await act(renamed,'إعادة فتح المشروع');
    await menu(renamed).click();
    await expect(button('أرشفة المشروع')).toBeVisible();
    await button('نقل إلى السلة').click();
    await button('إلغاء').click();
    await expect(title(renamed)).toBeVisible();
    await act(renamed,'نقل إلى السلة');
    await expect(menu(copy)).toBeVisible();
    await expect(menu(renamed)).toHaveCount(0);
    await button('سلة المشاريع').click();
    await expect(title('سلة المشاريع')).toBeVisible();
    await expect(menu(renamed)).toBeVisible();
    await expect(menu(copy)).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBeTruthy();
    await act(renamed,'استعادة المشروع');
    await expect(page).toHaveURL(original);
    await expect(title(renamed)).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});
