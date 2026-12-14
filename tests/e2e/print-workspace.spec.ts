import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('release notes preview prints the filtered Arabic sheet on mobile and recovers from a failed print', async ({ browser }, info) => {
  const { page, close, errors } = await signIn(browser, 'editor@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  try {
    await page.goto('/whats-new');
    const search = page.getByLabel('بحث في ملاحظات الإصدارات');
    const print = page.getByRole('button', { name: 'طباعة ملاحظات الإصدار' });
    await search.fill('لا توجد نتيجة بهذا الاسم 987654321');
    await expect(print).toBeDisabled();
    await search.fill('غرفة أخبار جاهزة للعمل الجماعي');
    await page.getByRole('group', { name: 'تصفية حسب نوع التغيير' }).getByRole('button', { name: 'تحسين' }).click();
    await print.click();
    const dialog = page.getByRole('dialog', { name: 'معاينة الطباعة' });
    const frame = dialog.locator('iframe');
    const sheet = frame.contentFrame();
    await expect(sheet.getByRole('heading', { name: 'ما الجديد في مدار' })).toBeVisible();
    await expect(sheet.locator('li')).toHaveCount(1);
    await expect(sheet.locator('li')).toContainText('حفظ فوري مشترك');
    await expect(sheet.locator('body')).not.toContainText('خلاصات RSS');
    await expect(sheet.locator('button, input, nav, .app-topbar')).toHaveCount(0);
    await expect(sheet.locator('html')).toHaveAttribute('dir', 'rtl');
    const proceed = dialog.getByRole('button', { name: 'متابعة إلى الطباعة' });
    await expect(proceed).toBeEnabled();
    await dialog.getByRole('button', { name: 'تكبير للقراءة' }).click();
    await dialog.getByRole('button', { name: 'ملاءمة العرض' }).click();
    await page.screenshot({ path: info.outputPath('release-print-mobile.png') });
    await frame.evaluate((iframe: HTMLIFrameElement) => {
      const target = iframe.contentWindow!;
      let calls = 0;
      target.print = () => {
        if (++calls === 1) throw new Error('unsupported');
        iframe.dataset.printed = target.document.body.innerText;
      };
    });
    await proceed.click();
    await expect(dialog.getByRole('alert')).toContainText('تعذّر فتح نافذة الطباعة');
    await page.keyboard.press('Control+p');
    await expect(frame).toHaveAttribute('data-printed', /حفظ فوري مشترك/);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(search).toHaveValue('غرفة أخبار جاهزة للعمل الجماعي');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('the shared print preview opens the help article, broadcast schedule, full roster week and audit results', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    for (const [path, button, title] of [
      ['/help/shift-handover', 'طباعة الدليل', 'تسليم الوردية ومواعيد المراجعة'],
      ['/calendar', 'طباعة الجدول', 'جدول البث'],
      ['/roster', 'طباعة الجدول', 'جدول الدوام'],
      ['/audit', 'طباعة السجل', 'سجل التدقيق'],
    ]) {
      await page.goto(path);
      await page.getByRole('button', { name: button, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'معاينة الطباعة' });
      const sheet = dialog.frameLocator('iframe');
      await expect(sheet.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'متابعة إلى الطباعة' })).toBeEnabled();
      if (path === '/roster') await expect(sheet.locator('tbody tr')).toHaveCount(7);
      if (path === '/audit') await expect(sheet.getByRole('columnheader', { name: 'المستخدم' })).toBeVisible();
      if (path === '/help/shift-handover') await expect(sheet.locator('ol').first()).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});
