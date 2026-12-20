import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('UX-03: bulletin drawer suspends an open intercom, nested Escape closes one layer at a time', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  try {
    await page.goto('/bulletins');
    const launch = page.getByRole('button', { name: 'نشرة جديدة', exact: true });
    await expect(launch).toBeVisible();
    await page.getByRole('button', { name: /^المحادثة الداخلية/ }).click();
    const chat = page.locator('[data-intercom-drawer]');
    const message = chat.getByRole('textbox', { name: 'نص الرسالة' });
    await message.fill('مسودة محادثة دون إرسال');
    await launch.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'نشرة جديدة', exact: true });
    const title = drawer.locator('#bulletin-title');
    await expect(title).toBeFocused();
    await expect(chat).toHaveJSProperty('inert', true);
    await expect(chat).toBeHidden();
    const back = drawer.getByRole('button', { name: 'رجوع', exact: true });
    await back.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(drawer.getByRole('button', { name: 'إنشاء وفتح الرانداون', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(back).toBeFocused();
    await title.fill('مسودة النشرة');
    await drawer.getByRole('button', { name: 'تجاهل المسودة المحلية' }).click();
    const prompt = page.getByRole('alertdialog', { name: 'تجاهل المسودة المحلية' });
    await expect(prompt).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
    await expect(title).toHaveValue('مسودة النشرة');
    await expect(chat).toHaveJSProperty('inert', true);
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(launch).toBeFocused();
    await expect(message).toHaveValue('مسودة محادثة دون إرسال');
    await page.keyboard.press('Escape');
    await expect(chat).toHaveCount(0);
  } finally { await close(); }
});

test('UX-03: the new bulletin drawer contains focus and recovers only an unsubmitted local draft', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    await page.goto('/bulletins');
    const launch = page.getByRole('button', { name: 'نشرة جديدة', exact: true });
    const dialog = page.getByRole('dialog', { name: 'نشرة جديدة', exact: true });
    const title = dialog.locator('#bulletin-title');
    const back = dialog.getByRole('button', { name: 'رجوع', exact: true });
    const submit = dialog.getByRole('button', { name: 'إنشاء وفتح الرانداون', exact: true });
    const open = async () => {
      await launch.focus();
      await page.keyboard.press('Enter');
      await expect(title).toBeFocused();
    };
    await open();
    await back.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(submit).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(back).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(launch).toBeFocused();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await open();
    const marker = 'مسودة نشرة ' + Date.now();
    await title.fill(marker);
    const minutes = dialog.getByRole('spinbutton');
    await minutes.fill('361');
    await submit.click();
    await expect(minutes).toBeFocused();
    await expect(minutes).toHaveAttribute('aria-invalid', 'true');
    await expect(minutes).toHaveAccessibleDescription('أدخل عددًا صحيحًا من 1 إلى 360 دقيقة.');
    await minutes.fill('21');
    await expect(minutes).not.toHaveAttribute('aria-invalid', 'true');
    await page.keyboard.press('Escape');
    await expect(launch).toBeFocused();
    await page.reload();
    await open();
    await expect(title).toHaveValue(marker);
    await expect(minutes).toHaveValue('21');
    await dialog.getByRole('button', { name: 'تجاهل المسودة المحلية' }).click();
    const discard = page.getByRole('alertdialog', { name: 'تجاهل المسودة المحلية' });
    await expect(discard).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(discard).toHaveCount(0);
    await expect(title).toHaveValue(marker);
    await dialog.getByRole('button', { name: 'تجاهل المسودة المحلية' }).click();
    await discard.getByRole('button', { name: 'تجاهل التغييرات', exact: true }).click();
    await expect(title).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(launch).toBeFocused();
    await open();
    await expect(title).toHaveValue('');
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    expect(collections.bulletins.some((row: { d: { title: string } }) => row.d.title === marker)).toBe(false);
  } finally {
    await close();
  }
});

test('MDR-004: a blank bulletin title shows an Arabic error and stores no bulletin', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    const ids = async () => (await (await page.request.get('/api/v1/data')).json()).collections.bulletins
      .map((row: { id: string }) => row.id).sort();
    await page.goto('/bulletins');
    await page.getByRole('button', { name: 'نشرة جديدة', exact: true }).click();
    const before = await ids();
    const form = page.locator('#form-page-root');
    const title = form.getByLabel('عنوان النشرة', { exact: true });
    await title.fill('  ');
    await form.getByRole('button', { name: 'إنشاء وفتح الرانداون', exact: true }).click();
    await expect(title).toHaveAttribute('aria-invalid', 'true');
    await expect(form.getByText('أدخل عنوان النشرة.', { exact: true })).toBeVisible();
    await expect(title).toBeFocused();
    expect(await ids()).toEqual(before);
    await title.fill('نشرة اختبار عنوانها معتمد');
    await form.getByRole('button', { name: 'إنشاء وفتح الرانداون', exact: true }).click();
    await expect(page.getByTestId('bulletin-rundown')).toBeVisible();
    expect(await ids()).toHaveLength(before.length + 1);
  } finally {
    await close();
  }
});

test('MDR-023: direct bulletin entry loads active studio choices without first visiting programmes', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const stamp = Date.now();
  const active = 'استوديو النشرة التجريبي ' + stamp;
  const inactive = 'استوديو مؤرشف ' + stamp;
  try {
    const resources = [
      { id: 'qa-active-' + stamp, name: active, kind: 'STUDIO', isActive: true },
      { id: 'qa-inactive-' + stamp, name: inactive, kind: 'STUDIO', isActive: false },
    ];
    const update = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: resources.map(d => ({ c: 'resources', op: 'upsert', id: d.id, d })) },
    });
    expect((await update.json()).results).toMatchObject([{ ok: true }, { ok: true }]);
    await page.goto('/bulletins');
    await page.getByRole('button', { name: 'نشرة جديدة', exact: true }).click();
    const studio = page.locator('#form-page-root').getByLabel('الاستوديو', { exact: true });
    const options = page.locator('datalist[id="' + await studio.getAttribute('list') + '"] option');
    await expect.poll(() => options.allTextContents()).toContain(active);
    expect(await options.allTextContents()).not.toContain(inactive);
  } finally {
    await close();
  }
});
