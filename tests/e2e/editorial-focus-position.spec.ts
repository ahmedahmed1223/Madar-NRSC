import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('UX-05 mobile field home remembers the opt-in, respects width and opens the existing field form', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const field = page.getByRole('region', { name: 'الميدان السريع' });
    const toggle = field.getByRole('button', { name: /الميدان السريع/ });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#app-main .workspace-heading').first()).toBeHidden();
    await field.getByRole('button', { name: /عواجل اليوم/ }).click();
    await expect(field.getByRole('region', { name: 'عواجل اليوم' })).toBeVisible();
    for (const button of await field.getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.height, box.width)).toBeGreaterThanOrEqual(44);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(field).toBeHidden();
    await expect(page.locator('#app-main .workspace-heading').first()).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await field.getByRole('button', { name: 'خبر سريع' }).click();
    await expect(page.getByRole('button', { name: 'إرسال العاجل للمراجعة' })).toBeVisible();
  } finally { await close(); }
});

test('UX-06 keyboard focus folds chrome without losing text and font size stops at each limit', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  try {
    await page.goto('/news/new');
    const title = page.locator('#news-headline-input');
    const nav = page.locator('#workspace-navigation');
    await title.fill('تجربة التركيز');
    await expect(nav).toBeVisible();
    await title.press('Control+Shift+f');
    await expect(nav).toBeHidden();
    await expect(page.getByRole('list', { name: 'مراحل التحرير' }).locator('[aria-current="step"]')).toHaveText('مسودة');
    const size = page.getByRole('group', { name: 'عرض نص الخبر', exact: true });
    for (const direction of ['تكبير', 'تصغير']) {
      const control = size.getByRole('button', { name: direction + ' خط نص الخبر' });
      await expect(control).toBeVisible();
      for (let i = 0; i < 6 && await control.isEnabled(); i++) await control.click();
      await expect(control).toBeDisabled();
    }
    await title.press('Control+Shift+f');
    await expect(nav).toBeVisible();
    await expect(title).toHaveValue('تجربة التركيز');
  } finally { await close(); }
});

test('UX-06 story writing focus restores the rundown and preserves the unsaved script and selection', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  try {
    await page.goto('/bulletins/bul-demo-main');
    await page.getByRole('button', { name: 'فتح القمة الاقتصادية', exact: true }).click();
    const story = page.getByTestId('story-editor');
    const script = story.locator('#story-script');
    const panel = page.getByRole('complementary', { name: 'قصص النشرة' });
    const label = 'مقدمة تجريبية غير محفوظة';
    await expect(panel).toBeVisible();
    await script.fill(label);
    await script.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(2, 8));
    for (const focused of [true, false]) {
      await script.press('Control+Shift+f');
      await expect(story.getByRole('button', { name: 'وضع التركيز', exact: true })).toHaveAttribute('aria-pressed', String(focused));
      await expect(panel).toBeVisible({ visible: !focused });
      await expect(story.getByRole('list', { name: 'مراحل التحرير' }).locator('[aria-current="step"]')).toHaveCount(1);
      await expect(script).toHaveValue(label);
      expect(await script.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([2, 8]);
    }
  } finally { await close(); }
});

for (const [email, width] of [['editor@akhbar.tv', 1440], ['producer@akhbar.tv', 390]] as const) {
  test(`W08 writing position and inline help survive focus mode for ${email} at ${width}px`, async ({ browser }) => {
    const { page, errors } = await signIn(browser, email, { viewport: { width, height: 844 }, serviceWorkers: 'block' });
    const toggle = page.getByRole('button', { name: 'وضع التركيز', exact: true });
    const body = page.locator('#news-body-editor').getByRole('textbox');
    const headline = page.locator('#news-headline-input');
    const marker = 'الفقرة رقم 27';
    const position = () => body.evaluate(editor => {
      const selection = getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
      range?.collapse(false);
      return {
        text: selection?.anchorNode?.parentElement?.textContent,
        offset: selection?.anchorOffset,
        y: range?.getBoundingClientRect().top ?? -1,
        inEditor: !!selection?.anchorNode && editor.contains(selection.anchorNode),
      };
    });
    const expectPosition = async (before: Awaited<ReturnType<typeof position>>) => {
      await expect(body).toBeFocused();
      await expect.poll(position).toMatchObject({ text: before.text, offset: before.offset, inEditor: true });
      // The desktop reflow may shift the baseline by a fraction of one visual
      // line; the exact paragraph and text offset must remain identical.
      await expect.poll(async () => Math.abs((await position()).y - before.y)).toBeLessThanOrEqual(18);
    };
    try {
      await page.goto('/news/new');
      await headline.fill('عنوان طويل لم يُحفظ بعد');
      await body.evaluate(editor => {
        editor.focus();
        document.execCommand('insertHTML', false, Array.from({ length: 56 }, (_, i) =>
          `<p>الفقرة رقم ${i + 1} من مسودة طويلة محررة للاختبار.</p>`).join(''));
      });
      await toggle.press('Enter');
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      const paragraph = body.getByText(marker + ' من مسودة طويلة محررة للاختبار.', { exact: true });
      await paragraph.evaluate(node => {
        node.scrollIntoView({ block: 'center' });
        (node.closest('[contenteditable]') as HTMLElement).focus({ preventScroll: true });
        const selection = getSelection();
        selection?.collapse(node.firstChild, 8);
      });
      const before = await position();
      expect(before).toMatchObject({ text: expect.stringContaining(marker), offset: 8, inEditor: true });
      await expect(toggle).toBeInViewport({ ratio: 1, timeout: 4_000 });
      const help = page.getByRole('button', { name: 'مساعدة الكتابة', exact: true });
      await help.click();
      const assistance = page.getByRole('region', { name: 'مساعدة الكتابة', exact: true });
      await expect(assistance).toContainText('حفظ');
      if (width === 390) {
        const footer = page.getByRole('toolbar', { name: 'إجراءات تحرير الخبر' });
        const save = footer.getByRole('button', { name: /^حفظ/ }).first();
        await expect(save).toBeInViewport();
        const [helpBounds, footerBounds] = await Promise.all([assistance.boundingBox(), footer.boundingBox()]);
        expect(helpBounds!.y + helpBounds!.height).toBeLessThan(footerBounds!.y);
      }
      await assistance.getByRole('button', { name: 'العودة إلى موضع الكتابة', exact: true }).press('Enter');
      await expect(assistance).toHaveCount(0);
      await expectPosition(before);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await expectPosition(before);
      await expect(headline).toHaveValue('عنوان طويل لم يُحفظ بعد');
      await expect(body.locator('p')).toHaveCount(56);
      await expect(body).toContainText('الفقرة رقم 56');
      const save = page.getByRole('toolbar', { name: 'إجراءات تحرير الخبر' }).getByRole('button', { name: /^حفظ/ }).first();
      await expect(save).toBeEnabled();
      expect(errors).toEqual([]);
    } finally { await page.context().close(); }
  });
}
