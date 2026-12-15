import { expect, test, type Locator, type Page } from '@playwright/test';
import { openNav, signIn } from './helpers';

async function review(page: Page, field: Locator, label: string) {
  const original = 'اعلن الوزير الى الصحفيين';
  await field.fill(original);
  const button = page.getByRole('button', { name: new RegExp('^تدقيق ' + label) });
  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeInViewport();
  await expect.poll(() => button.evaluate(el => Math.min(el.getBoundingClientRect().width, el.getBoundingClientRect().height))).toBeGreaterThanOrEqual(44);
  await button.click();
  const panel = page.getByRole('dialog', { name: 'التدقيق اللغوي' });
  await expect(panel).toBeVisible();
  await expect(field).toHaveValue(original);
  await panel.getByRole('button', { name: /إصلاح الكل/ }).click();
  await expect(field).toHaveValue('أعلن الوزير إلى الصحفيين');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  const undo = page.getByRole('button', { name: 'تراجع عن تدقيق ' + label });
  await undo.click();
  await expect(field).toHaveValue(original);
  await expect(undo).toHaveCount(0);
}

test('task proofreading reviews just the current field at phone, tablet and laptop widths', async ({ browser }) => {
  const { page } = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await openNav(page, 'المهام');
    await page.getByRole('button', { name: 'إسناد مهمة جديدة', exact: true }).click();
    const title = page.locator('#task-title-input');
    await title.fill('متابعة المؤتمر');
    for (const width of [390, 820, 1366]) {
      await page.setViewportSize({ width, height: width === 1366 ? 768 : 900 });
      await review(page, page.locator('#task-desc-textarea'), 'التفاصيل');
      await expect(title).toHaveValue('متابعة المؤتمر');
    }
  } finally { await page.context().close(); }
});

test('assignment wizard and work log expose local review without submitting the draft', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await openNav(admin.page, 'التكليفات');
    await admin.page.getByRole('button', { name: 'معالج التكليف', exact: true }).click();
    await admin.page.getByRole('dialog', { name: 'معالج التكليف' }).getByRole('button', { name: /الوضع الحر/ }).click();
    await review(admin.page, admin.page.locator('#card-title'), 'العنوان');
  } finally { await admin.page.context().close(); }
  const { page } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 820, height: 1180 } });
  try {
    await page.goto('/work-log');
    await page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    await review(page, page.getByLabel('ملخص الإنجاز *', { exact: true }), 'ملخص الإنجاز');
  } finally { await page.context().close(); }
});
