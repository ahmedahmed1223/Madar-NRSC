import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('a supervisor creates free and templated production cards through the mobile wizard', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await openNav(page, 'التكليفات');
    for (const mode of ['free', 'template'] as const) {
      const title = mode === 'free' ? 'تكليف ميداني عبر المعالج' : 'تكليف نشرة من قالب عبر المعالج';
      await page.getByRole('button', { name: 'معالج التكليف', exact: true }).click();
      const picker = page.getByRole('dialog', { name: 'معالج التكليف', exact: true });
      await picker.getByRole('button', { name: mode === 'free' ? /الوضع الحر/ : /استخدام قالب/ }).click();
      const next = page.getByRole('button', { name: 'التالي', exact: true });
      await expect(next).toBeDisabled();
      const input = page.getByLabel(mode === 'free' ? 'عنوان المادة *' : 'عنوان التكليف *', { exact: true });
      await input.fill(title);
      await next.click();
      await expect(page.getByRole('heading', { name: 'الإسناد والموعد' })).toBeFocused();
      await expect(page.getByLabel('موعد التسليم', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'السابق', exact: true }).click();
      await expect(input).toHaveValue(title);
      await next.click();
      await page.getByRole('button', { name: 'مراجعة التكليف', exact: true }).click();
      await expect(page.getByRole('region', { name: 'معاينة التكليف' })).toContainText(title);
      await page.getByRole('button', { name: 'إنشاء التكليف', exact: true }).click();
      await expect.poll(async () => {
        const { collections } = await (await page.request.get('/api/v1/data')).json();
        const rows: { d: { title: string; templateId?: string } }[] = collections.productionCards;
        return rows.some(({ d }) => d.title === title && Boolean(d.templateId) === (mode === 'template'));
      }).toBe(true);
      await expect(page.getByRole('button', { name: 'إنشاء التكليف', exact: true })).toBeHidden();
    }
    expect(errors).toEqual([]);
  } finally { await page.context().close(); }
});

test('mobile assignment cancellation is visible and protects unsaved work in both creation paths', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 360, height: 740 } });
  const cancelLabel = 'إلغاء الإنشاء';
  const form = page.locator('#form-page-root');
  const cancel = form.getByRole('button', { name: cancelLabel, exact: true });
  const warning = page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' });
  const wizard = page.getByRole('button', { name: 'معالج التكليف', exact: true });
  const picker = page.getByRole('dialog', { name: 'معالج التكليف', exact: true });
  const freeTitle = 'تكليف حر أُلغي قبل الحفظ';
  const guidedTitle = 'تكليف من قالب أُلغي قبل الحفظ';
  try {
    await openNav(page, 'التكليفات');
    await wizard.click();
    const cancelPicker = picker.getByRole('button', { name: cancelLabel, exact: true });
    await expect(cancelPicker).toBeVisible();
    await cancelPicker.click();
    await expect(picker).toBeHidden();

    await page.getByRole('button', { name: 'تكليف حر', exact: true }).click();
    await expect(cancel).toBeInViewport();
    await cancel.click();
    await expect(form.getByRole('heading', { name: 'تكليف حر جديد' })).toBeHidden();
    await expect(warning).toHaveCount(0);

    await page.getByRole('button', { name: 'تكليف حر', exact: true }).click();
    const title = form.getByLabel('عنوان المادة *', { exact: true });
    await title.fill(freeTitle);
    const mobileScroll = page.locator('.app-scroll');
    await mobileScroll.evaluate(column => { column.scrollTop = column.scrollHeight; });
    expect(await mobileScroll.evaluate(column => column.scrollTop)).toBeGreaterThan(0);
    await expect(cancel).toBeInViewport();
    await cancel.click();
    await warning.getByRole('button', { name: 'البقاء', exact: true }).click();
    await expect(title).toHaveValue(freeTitle);
    await cancel.click();
    await warning.getByRole('button', { name: 'تجاهل التغييرات', exact: true }).click();
    await expect(title).toBeHidden();

    await page.getByRole('button', { name: 'تكليف من قالب', exact: true }).click();
    await expect(cancel).toBeInViewport();
    await cancel.click();
    await expect(form.getByRole('heading', { name: 'تكليف من قالب', exact: true })).toBeHidden();
    await expect(warning).toHaveCount(0);

    await wizard.click();
    await picker.getByRole('button', { name: /استخدام قالب/ }).click();
    await expect(cancel).toBeInViewport();
    await form.getByLabel('عنوان التكليف *', { exact: true }).fill(guidedTitle);
    await form.getByRole('button', { name: 'التالي', exact: true }).click();
    await expect(cancel).toBeInViewport();
    await form.getByRole('button', { name: 'مراجعة التكليف', exact: true }).click();
    await expect(cancel).toBeInViewport();
    await expect(form.getByRole('region', { name: 'معاينة التكليف' })).toContainText(guidedTitle);
    await page.keyboard.press('Escape');
    await warning.getByRole('button', { name: 'البقاء', exact: true }).click();
    await expect(form.getByRole('region', { name: 'معاينة التكليف' })).toContainText(guidedTitle);
    await cancel.click();
    await warning.getByRole('button', { name: 'تجاهل التغييرات', exact: true }).click();
    await expect(cancel).toBeHidden();

    const { collections } = await (await page.request.get('/api/v1/data')).json();
    expect(collections.productionCards.filter((row: { d: { title: string } }) =>
      row.d.title === freeTitle || row.d.title === guidedTitle)).toHaveLength(0);
    expect(errors).toEqual([]);
  } finally { await page.context().close(); }
});

test('cancellation is disabled while creating a card, then save finishes normally', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv');
  let allowResponse: () => void = () => {};
  const waiting = new Promise<void>(resolve => { allowResponse = resolve; });
  const title = 'تكليف يستكمل الحفظ قبل الإغلاق';
  try {
    await openNav(page, 'التكليفات');
    await page.getByRole('button', { name: 'تكليف حر', exact: true }).click();
    const form = page.locator('#form-page-root');
    await form.getByLabel('عنوان المادة *', { exact: true }).fill(title);
    await page.route('**/api/v1/data/sync', async route => {
      if (route.request().postDataJSON()?.ops?.some((op: { c: string }) => op.c === 'productionCards')) await waiting;
      await route.continue();
    });
    await form.getByRole('button', { name: 'إنشاء التكليف', exact: true }).click();
    const cancel = form.getByRole('button', { name: 'إلغاء الإنشاء', exact: true });
    await expect(cancel).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(cancel).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    allowResponse();
    await expect(cancel).toBeHidden();
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    expect(collections.productionCards.filter((row: { d: { title: string } }) => row.d.title === title)).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    allowResponse();
    await page.context().close();
  }
});
