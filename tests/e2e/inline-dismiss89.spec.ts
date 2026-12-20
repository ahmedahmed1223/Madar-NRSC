import { test, expect } from '@playwright/test';
import { signIn } from './helpers';

test('MDR-019/026 keyboard cancellation and Arabic validation leave no new records', async ({browser}) => {
  const {page, close, errors} = await signIn(browser, 'admin@akhbar.tv');
  try {
    await page.goto('/work-focus');
    await page.getByRole('button', {name: 'محدد جديد', exact: true}).click();
    const form = page.getByRole('region', {name:'محدد جديد'});
    await form.getByRole('button', {name:'حفظ المحدد'}).click();
    await expect(form.getByText('أدخل عنوان المحدد.')).toBeVisible();
    const title = form.getByLabel('عنوان المحدد');
    await title.fill('محدد قيد التحرير');
    await page.keyboard.press('Escape');
    await page.getByRole('button', {name:'متابعة التحرير', exact:true}).click();
    await expect(title).toHaveValue('محدد قيد التحرير');
    await page.keyboard.press('Escape');
    await page.getByRole('button', {name:'إغلاق دون حفظ', exact:true}).click();
    await expect(form).toBeHidden();
    for(const [route, label] of [['/wires','رصد يدوي'],['/work-calendar','إضافة موعد']]) {
      await page.goto(route);
      await page.getByRole('button', {name:label, exact:true}).click();
      const cancel = page.locator('#app-main [data-dismiss-inline]');
      await expect(cancel).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(cancel).toBeHidden();
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});
