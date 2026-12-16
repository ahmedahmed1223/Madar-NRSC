import { test, expect } from '@playwright/test';
import { signIn, openNav } from './helpers';

test('E10 reporter adds an update on mobile and the desk finds it outside the decision queue', async ({ browser }, info) => {
  test.setTimeout(90_000);
  const reporter = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  const { page } = reporter;
  page.setDefaultTimeout(8_000);
  const title = 'افتتاح مركز الخدمات ' + Date.now();
  const line = 'أعلن المصدر بدء استقبال المراجعين';
  const update = 'تصحيح رسمي من المصدر بشأن موعد الافتتاح';
  const start = async () => {
    await page.getByRole('button', { name: 'إنشاء جديد', exact: true }).click();
    await page.getByRole('group', { name: 'خيارات الإنشاء' }).getByRole('button', { name: 'خبر عاجل', exact: true }).click();
  };
  const form = page.getByRole('form', { name: 'خبر عاجل' });
  try {
    await start();
    await form.getByLabel('العنوان', { exact: true }).fill(title);
    await form.getByLabel('المكان', { exact: true }).fill('غزة');
    await form.getByLabel('سطر واحد', { exact: true }).fill(line);
    await form.locator('button[type=submit]').click();
    await expect(form).toHaveCount(0);
    await page.getByRole('navigation', { name: 'التنقل السفلي السريع' }).getByRole('button', { name: 'بلاغ ميداني' }).click();
    await form.getByRole('button', { name: /تحديث آخر بلاغ/ }).click();
    await expect(form.getByText('وجهة التحديث والمرفقات · ' + title)).toBeVisible();
    await form.getByRole('combobox', { name: 'نوع الإرسال' }).selectOption({ label: 'خبر مستقل' });
    await form.getByRole('combobox', { name: 'نوع الإرسال' }).selectOption({ label: 'تحديث · ' + title + ' · غزة' });
    await form.getByLabel('سطر واحد', { exact: true }).fill(update);
    const save = form.getByRole('button', { name: 'إرسال التحديث للديسك' });
    await expect(save).toBeInViewport({ratio: 0.95});
    await expect(save).toBeEnabled();
    expect(await save.evaluate(button => {
      const box = button.getBoundingClientRect();
      return ![...document.querySelectorAll('.app-toast-stack [role="status"]')].some(toast => {
        const r = toast.getBoundingClientRect();
        return box.bottom > r.top && box.top < r.bottom && box.right > r.left && box.left < r.right;
      });
    })).toBe(true);
    await page.screenshot({ path: info.outputPath('field-mobile.png') });
    await save.click();
    await page.getByRole('button', { name: 'تأكيد التحديث' }).click();
    await expect(form).toHaveCount(0);
    const desk = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 1366, height: 768 } });
    try {
      desk.page.setDefaultTimeout(8_000);
      await openNav(desk.page, 'الأخبار');
      const filters = desk.page.getByRole('group', { name: 'فرز المسؤوليات' });
      const incoming = filters.getByRole('button', { name: /وارد الميدان/ });
      await expect(incoming).toBeInViewport();
      await incoming.click();
      const row = desk.page.locator('[data-news-id]').filter({ hasText: title }).first();
      await expect(row).toBeVisible();
      await expect(row.getByRole('button', { name: 'اعتماد الخبر' })).toHaveCount(0);
      await desk.page.screenshot({ path: info.outputPath('desk-laptop.png') });
      await filters.getByRole('button', { name: /بانتظار القرار/ }).click();
      await expect(desk.page.getByText(title, { exact: true })).toHaveCount(0);
      await incoming.click();
      await row.getByRole('button', { name: /تحرير الخبر|فتح الخبر للقراءة/ }).click();
      await desk.page.getByText(/تحديثات المراسل/).first().click();
      await expect(desk.page.getByRole('list', { name: 'تحديثات المراسل' })).toContainText(update);
      expect(desk.errors).toEqual([]);
    } finally { await desk.close(); }
    expect(reporter.errors).toEqual([]);
  } finally { await reporter.close(); }
});
