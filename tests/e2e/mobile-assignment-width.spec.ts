import { expect, type Locator, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

async function expectFormFits(form: Locator, label: string) {
  await expect(form).toBeVisible();
  const layout = await form.evaluate(node => {
    const card = node.querySelector('form')?.parentElement ?? node;
    const frame = card.getBoundingClientRect();
    const viewport = document.documentElement.clientWidth;
    const overflow = [...node.querySelectorAll('input, select, textarea, button, fieldset')]
      .filter(el => el.getClientRects().length && getComputedStyle(el).position !== 'absolute')
      .flatMap(el => {
        const r = el.getBoundingClientRect();
        return r.width > 2 && (r.left < frame.left - 1 || r.right > frame.right + 1)
          ? [el.id || el.getAttribute('aria-label') || el.tagName] : [];
      });
    return { viewport, formOutsideViewport: frame.left < -1 || frame.right > viewport + 1, overflow,
      documentOverflow: document.documentElement.scrollWidth - viewport };
  });
  expect.soft(layout, label).toMatchObject({ formOutsideViewport: false, overflow: [], documentOverflow: 0 });
}

for (const width of [320, 390, 844]) {
  test(`assignment paths stay inside the form at ${width}px`, async ({ browser }) => {
    const { page } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width, height: width === 844 ? 390 : 844 } });
    try {
      const form = page.locator('#form-page-root .form-page');
      const wizard = page.getByRole('button', { name: 'معالج التكليف', exact: true });
      await openNav(page, 'المهام');
      await wizard.click();
      await expectFormFits(form, 'task wizard details');
      await form.getByLabel(/عنوان المهمة/).fill('مراجعة عرض معالج التكليف');
      await form.getByRole('button', { name: 'التالي', exact: true }).click();
      await expect(form.getByRole('heading', { name: 'الإسناد والموعد' })).toBeVisible();
      await expectFormFits(form, 'task wizard assignee and deadline');

      await form.getByRole('button', { name: 'رجوع', exact: true }).click();
      await expect(form).toBeHidden();
      await expect.poll(() => page.evaluate(() => history.state?.nrcsFormPage)).toBeUndefined();

      for (const mode of ['free', 'template'] as const) {
        await openNav(page, 'التكليفات');
        await wizard.click();
        await page.getByRole('dialog', { name: 'معالج التكليف' }).getByRole('button', { name: mode === 'free' ? /الوضع الحر/ : /استخدام قالب/ }).click();
        await form.getByLabel(mode === 'free' ? 'عنوان المادة *' : 'عنوان التكليف *', { exact: true }).fill('مراجعة عرض بطاقة التكليف');
        await expectFormFits(form, `card ${mode}: details`);
        await form.getByRole('button', { name: 'التالي', exact: true }).click();
        await expect(form.getByRole('heading', { name: 'الإسناد والموعد' })).toBeVisible();
        await expectFormFits(form, `card ${mode}: assignee and deadline`);
        await form.getByRole('button', { name: 'مراجعة التكليف', exact: true }).click();
        await expectFormFits(form, `card ${mode}: review`);
        await form.getByRole('button', { name: 'إلغاء الإنشاء', exact: true }).click();
        await page.getByRole('alertdialog').getByRole('button', { name: 'تجاهل التغييرات' }).click();
        await expect(form).toBeHidden();
        await expect.poll(() => page.evaluate(() => history.state?.nrcsFormPage)).toBeUndefined();
      }
    } finally { await page.context().close(); }
  });
}

test('adjacent department request, booking and workflow template forms fit at 320px', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 320, height: 740 } });
  try {
    const form = page.locator('#form-page-root .form-page');
    await page.goto('/requests');
    await page.getByRole('button', { name: 'طلب جديد', exact: true }).click();
    await expectFormFits(form, 'department request');
    await form.getByRole('button', { name: 'رجوع', exact: true }).click();
    await expect.poll(() => page.evaluate(() => history.state?.nrcsFormPage)).toBeUndefined();
    await page.goto('/bookings');
    await page.getByRole('button', { name: 'حجز جديد', exact: true }).filter({ visible: true }).first().click();
    await expectFormFits(form, 'booking');
    await form.getByRole('button', { name: 'رجوع', exact: true }).click();
    await expect.poll(() => page.evaluate(() => history.state?.nrcsFormPage)).toBeUndefined();
    await page.goto('/cards');
    await page.getByRole('combobox', { name: 'التكليفات', exact: true }).selectOption('TEMPLATES');
    await page.getByRole('region', { name: 'قوالب سير العمل' }).getByRole('button', { name: 'قالب جديد' }).click();
    await expectFormFits(form, 'workflow template');
  } finally { await page.context().close(); }
});
