import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('two accounts rehearse two handoffs, recover the report on reload and record the source correction', async ({ browser }) => {
  const reporter = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const desk = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const practice = async (page: typeof desk.page) => {
      await page.goto('/help/academy');
      await page.getByText('بروفة مشتركة بحسابين').click();
      return page.locator('details').filter({ has: page.getByText('بروفة مشتركة بحسابين') }).first();
    };
    const first = await practice(reporter.page);
    const second = await practice(desk.page);
    await first.getByText('بدء البروفة كمراسل').click();
    await second.getByLabel('رمز البروفة').fill(await first.locator('code').innerText());
    await second.getByText('انضمام الديسك').click();
    await first.getByRole('button', { name: 'التسليم الأول' }).click();
    await second.getByRole('button', { name: 'اعتماد دون مصدر' }).click();
    await second.getByText(/تعذّر التحقق من المصدر/).click();
    await expect(second.getByText('اختر القسم والمصدر والأولوية، وأضف الوسوم.')).toBeVisible();
    await second.getByRole('button', { name: /استلام وإعادة/ }).click();
    const back = await practice(reporter.page);
    await back.getByLabel(/أعد إدخال المصدر/).fill('بلدية المدينة');
    await back.getByRole('button', { name: /استعادة البلاغ/ }).click();
    await second.getByRole('button', { name: 'استلام البلاغ المصحح' }).click();
    const report = back.getByLabel('تقرير التسليم المشترك');
    await expect(report.getByRole('listitem')).toHaveCount(5);
    await expect(report).toContainText(/المراسل .*تصحيح المصدر/);
    await expect(report).toContainText(/الديسك .*استلام البلاغ المصحح/);
    await back.getByRole('button', { name: /إنهاء البروفة/ }).click();
    await expect(second.getByText('انضمام الديسك')).toBeVisible();
  } finally { await reporter.close(); await desk.close(); }
});
