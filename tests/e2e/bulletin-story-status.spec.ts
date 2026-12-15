import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('editor and rundown separate approval from editorial flags and retain edits on cancellation', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const title = 'مراسلنا من مقر القمة';
    const read = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const saved = async () => (await read()).bulletinStories.find((item: { id: string }) => item.id === 'bst-demo-3').d;
    const air = (await read()).onAir;
    await page.goto('/bulletins/bul-demo-main');
    const flag = page.getByRole('combobox', { name: `الحالة التحريرية «${title}»`, exact: true });
    await flag.selectOption('bflag-proofread');
    await expect.poll(saved).toMatchObject({ status: 'DRAFT', editorialFlagId: 'bflag-proofread' });
    await page.getByRole('button', { name: 'فتح ' + title, exact: true }).click();
    const editor = page.getByTestId('story-editor');
    await expect(editor.getByRole('link', { name: /إدارة الحالات التحريرية/ })).toHaveAttribute('href', '/settings/bulletins');
    const status = editor.getByRole('combobox', { name: 'حالة القصة', exact: true });
    const editorFlag = editor.getByRole('combobox', { name: 'الحالة التحريرية', exact: true });
    await expect(editorFlag).toHaveValue('bflag-proofread');
    await editorFlag.selectOption('bflag-postponed');
    const script = 'تعديل المحرر قبل طلب الاعتماد';
    await editor.locator('#story-script').fill(script);
    await status.selectOption('READY');
    const dialog = page.getByRole('alertdialog', { name: /تغيير الحالة/ });
    await dialog.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(status).toHaveValue('DRAFT');
    await expect(editor.locator('#story-script')).toHaveValue(script);
    await expect(editorFlag).toHaveValue('bflag-postponed');
    await status.selectOption('READY');
    await dialog.getByRole('button', { name: 'حفظ وتأكيد' }).click();
    await expect(editor).toBeHidden();
    await expect.poll(saved).toMatchObject({ status: 'READY', editorialFlagId: 'bflag-postponed', script });
    await page.getByRole('combobox', { name: `حالة «${title}»`, exact: true }).selectOption('APPROVED');
    await expect.poll(saved).toMatchObject({ status: 'APPROVED', editorialFlagId: 'bflag-postponed', script });
    const row = page.getByRole('row').filter({ has: flag });
    const toggle = page.getByRole('button', { name: 'تمييز المعتمد' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(row).toHaveClass(/bg-emerald-50/);
    const background = () => row.evaluate(node => getComputedStyle(node).backgroundColor);
    const highlighted = await background();
    await toggle.click();
    await expect(row).not.toHaveClass(/bg-emerald-50/);
    await expect.poll(background).not.toBe(highlighted);
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await page.setViewportSize({ width: 390, height: 844 });
    await toggle.click();
    await expect(row).toHaveClass(/bg-emerald-50/);
    await expect.poll(saved).toMatchObject({ status: 'APPROVED', editorialFlagId: 'bflag-postponed', script });
    expect((await read()).onAir).toEqual(air);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});
