import { expect, test, type Locator, type Page } from '@playwright/test';
import { signIn } from './helpers';

const styles = [
  ['midone', 'Midone'],
  ['classic', 'الكلاسيكية'],
  ['modern', 'الحديثة'],
] as const;

/** Send a real pointer click to avoid any locator-induced scrollIntoView. */
async function pointerClick(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  const viewport = page.viewportSize()!;
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
}

for (const width of [1440, 768]) {
  test('appearance menu keeps the active draft scroll and selection at ' + width, async ({ browser }) => {
    test.setTimeout(70_000);
    const { page, errors } = await signIn(browser, 'journalist@akhbar.tv', {
      viewport: { width, height: 900 }, serviceWorkers: 'block',
      beforeNavigate: async page => {
        await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'modern'));
      },
    });
    const newsWrites: unknown[] = [];
    page.on('request', request => {
      if (request.method() !== 'POST' || !request.url().endsWith('/api/v1/data/sync')) return;
      const data = request.postDataJSON() as { ops?: { c: string }[] };
      newsWrites.push(...(data.ops || []).filter(op => op.c === 'news'));
    });
    try {
      await page.goto('/news/new');
      const title = page.locator('#news-headline-input');
      const text = 'مسودة اختبار انتقال المظهر دون حفظ';
      await expect(title).toBeEditable();
      await title.fill(text);
      const beforeRoute = new URL(page.url()).pathname;
      const trigger = page.getByRole('button', { name: /^المظهر:/ }).filter({ visible: true });
      const menu = page.getByRole('menu', { name: 'المظهر', exact: true });
      const scrolling = page.locator('.app-scroll').filter({ visible: true }).first();
      const scroll = () => scrolling.evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight }));
      const setDeepScroll = async () => {
        await scrolling.evaluate(node => { node.scrollTop = Math.round((node.scrollHeight - node.clientHeight) * 0.65); });
        const value = await scroll();
        expect(value.top).toBeGreaterThan(100);
        return value;
      };
      for (const [style, label] of styles) {
        // Keyboard selection is deliberately preserved even when focus moves
        // to the menu. Ctrl+A works for Arabic bidirectional text.
        await title.focus();
        await title.press('Control+A');
        const selection = await title.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]);
        expect(selection).toEqual([0, text.length]);
        const before = await setDeepScroll();
        await pointerClick(page, trigger);
        await expect(menu).toBeVisible();
        const first = menu.getByRole('menuitemradio').first();
        await expect(first).toBeFocused();
        const opened = await scroll();
        expect(Math.abs(opened.top - before.top), 'opening must not scroll the editor').toBeLessThanOrEqual(1);

        const option = menu.getByRole('group', { name: 'نمط الواجهة' }).getByRole('menuitemradio', { name: label, exact: true });
        await pointerClick(page, option);
        await expect(page.locator('html')).toHaveAttribute('data-ui-style', style);
        await expect(option).toHaveAttribute('aria-checked', 'true');
        await expect(title).toHaveValue(text);
        // Content dimensions may legitimately differ between interface styles.
        // Bound displacement by the actual layout height change, not arbitrary pixels.
        const switched = await scroll();
        expect(Math.abs(switched.top - opened.top)).toBeLessThanOrEqual(Math.abs(switched.max - opened.max) + 2);
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        await expect(trigger).toBeFocused();
        const closed = await scroll();
        expect(Math.abs(closed.top - switched.top), 'Escape must not scroll the editor').toBeLessThanOrEqual(1);
        expect(await title.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual(selection);
        expect(new URL(page.url()).pathname).toBe(beforeRoute);
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
      }

      // Keyboard opening and roving focus must still work without displacing
      // the work surface; no focus trap or dismissal behavior is replaced.
      const beforeKeyboard = await setDeepScroll();
      await trigger.evaluate(node => (node as HTMLElement).focus({ preventScroll: true }));
      await page.keyboard.press('Enter');
      await expect(menu).toBeVisible();
      await expect(menu.getByRole('menuitemradio').first()).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(menu.getByRole('menuitemradio', { name: /ليلي/ })).toBeFocused();
      expect(Math.abs((await scroll()).top - beforeKeyboard.top)).toBeLessThanOrEqual(1);
      await page.keyboard.press('Shift+Tab');
      await expect(menu).toBeHidden();
      await expect(trigger).toBeFocused();
      expect(Math.abs((await scroll()).top - beforeKeyboard.top)).toBeLessThanOrEqual(1);
      await expect(title).toHaveValue(text);
      expect(newsWrites).toEqual([]);
      expect(errors).toEqual([]);
      await page.getByRole('button', { name: 'إلغاء إنشاء الخبر', exact: true }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'إلغاء الإنشاء', exact: true }).click();
    } finally { await page.context().close(); }
  });
}

test('mobile appearance keyboard navigation keeps focus in the account menu', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'journalist@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  try {
    await page.goto('/news/new');
    const title = page.locator('#news-headline-input');
    await title.fill('مسودة الهاتف قبل فتح المظهر');
    const account = page.getByRole('button', { name: /^الحساب / });
    await account.click();
    const trigger = page.getByRole('button', { name: /^المظهر:/ }).filter({ visible: true });
    await trigger.click();
    const menu = page.getByRole('menu', { name: 'المظهر', exact: true });
    await expect(menu.getByRole('menuitemradio').first()).toBeFocused();
    await page.keyboard.press('End');
    const last = menu.locator('button').last();
    await expect(last).toBeFocused();
    // The mobile menu may have its own scroller; its keyboard target must
    // remain inside the visible viewport and not shift the underlying editor.
    const bounds = await last.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(account).toHaveAttribute('aria-expanded', 'false');
    await expect(account).toBeFocused();
    await expect(title).toHaveValue('مسودة الهاتف قبل فتح المظهر');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'إلغاء إنشاء الخبر', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'إلغاء الإنشاء', exact: true }).click();
    expect(errors).toEqual([]);
  } finally { await page.context().close(); }
});
