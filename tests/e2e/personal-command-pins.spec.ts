import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const quickSearch = 'البحث السريع (Ctrl + K)';
const maintenance = 'إدارة الاختصارات';
const reset = 'استعادة اختصاراتي الافتراضية';

for (const width of [1440, 768]) {
  test(`W12 restores only the personal launcher pins at ${width}px`, async ({ browser }) => {
    const { page } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width, height: width === 768 ? 1024 : 900 }, serviceWorkers: 'block',
    });
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    const pins = launcher.getByText('اختصاراتي المثبّتة');
    try {
      await page.getByRole('button', { name: quickSearch, exact: true }).click();
      await launcher.getByRole('button', { name: maintenance, exact: true }).click();
      const selector = launcher.getByRole('combobox', { name: 'الشاشة', exact: true });
      await selector.selectOption('my-roster');
      await launcher.getByRole('button', { name: 'تثبيت «جدول دوامي»', exact: true }).click();
      await expect(pins).toBeVisible();
      await selector.selectOption('help');
      await launcher.getByRole('button', { name: /تثبيت «.*مساعدة.*»/ }).click();
      await page.reload();
      await expect(page.locator('main')).toBeVisible();
      await page.getByRole('button', { name: quickSearch, exact: true }).click();
      await expect(pins).toBeVisible();
      await launcher.getByRole('button', { name: maintenance, exact: true }).click();
      if (width === 1440) {
        const query = launcher.getByRole('combobox', { name: 'بحث في الأخبار والبرامج والحلقات والضيوف والمهام' });
        await query.fill('تحرير نص البحث');
        await selector.selectOption('my-roster');
        const ownedKey = await page.evaluate(() => Object.keys(localStorage).find(key => key.startsWith('nrcs-command-shortcuts-v2:')));
        if (!ownedKey) throw new Error('No verified pin scope was stored');
        const update = async (key: string) => page.evaluate(storageKey => {
          localStorage.setItem(storageKey, '["help"]');
          window.dispatchEvent(new StorageEvent('storage', { key: storageKey, storageArea: localStorage }));
        }, key);
        await update('nrcs-command-shortcuts-v2:["another-database","same-or-another-user"]');
        await expect(launcher.getByRole('button', { name: 'إزالة تثبيت «جدول دوامي»', exact: true })).toBeVisible();
        await update(ownedKey);
        await expect(launcher.getByRole('button', { name: 'تثبيت «جدول دوامي»', exact: true })).toBeVisible();
        await expect(query).toHaveValue('تحرير نص البحث');
      }
      await launcher.getByRole('button', { name: reset, exact: true }).click({ timeout: 5_000 });
      await expect(launcher.getByRole('status').filter({ hasText: 'استُعيدت اختصارات البحث الافتراضية.' })).toBeVisible();
      await expect(pins).toHaveCount(0);
      await expect(launcher).toBeVisible();
      await page.reload();
      await expect(page.locator('main')).toBeVisible();
      await page.getByRole('button', { name: quickSearch, exact: true }).click();
      await expect(launcher.getByText('غرفة الأخبار', { exact: true }).first()).toBeVisible();
      await expect(pins).toHaveCount(0);
    } finally { await page.context().close(); }
  });
}

test('W12 leaves plaintext input, IME and browser chords untouched on a tablet viewport', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 768, height: 1024 }, serviceWorkers: 'block' });
  const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
  const original = page.url();
  try {
    // Real DOM editable target, with controlled modifier events to avoid host browser chrome.
    const prevented = await page.evaluate(() => {
      const editable = document.createElement('div');
      editable.contentEditable = 'plaintext-only';
      editable.textContent = 'نص قيد الكتابة';
      document.body.append(editable);
      editable.focus();
      const run = (target: EventTarget, init: KeyboardEventInit, altGraph = false) => {
        const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
        if (altGraph) Object.defineProperty(event, 'getModifierState', { value: (modifier: string) => modifier === 'AltGraph' });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };
      try {
        return {
          normal: run(editable, { key: 'س', code: 'KeyS' }),
          paletteWhileTyping: run(editable, { key: 'k', code: 'KeyK', ctrlKey: true }),
          browserAddress: run(editable, { key: 'l', code: 'KeyL', ctrlKey: true }),
          ime: run(editable, { key: 'k', code: 'KeyK', ctrlKey: true, isComposing: true }),
          altGraph: run(document.body, { key: 'ñ', code: 'KeyN', ctrlKey: true, altKey: true }, true),
        };
      } finally { editable.remove(); }
    });
    expect(prevented).toEqual({ normal: false, paletteWhileTyping: false, browserAddress: false, ime: false, altGraph: false });
    await expect(launcher).toHaveCount(0);
    await expect(page).toHaveURL(original);
    await page.getByRole('button', { name: quickSearch, exact: true }).click();
    await expect(launcher).toBeVisible();
  } finally { await page.context().close(); }
});

test('W12 keeps fixed global shortcuts out of the open personal pin manager', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
  const keyHelp = page.getByRole('dialog', { name: 'اختصارات لوحة المفاتيح والإنتاج السريع' });
  const headline = page.locator('#news-headline-input');
  try {
    const original = page.url();
    await page.getByRole('button', { name: quickSearch, exact: true }).click();
    await launcher.getByRole('button', { name: maintenance, exact: true }).click();
    await launcher.getByRole('combobox', { name: 'الشاشة', exact: true }).selectOption('my-roster');
    await launcher.getByRole('button', { name: 'تثبيت «جدول دوامي»', exact: true }).click();
    const pinned = launcher.getByRole('button', { name: 'إزالة تثبيت «جدول دوامي»', exact: true });
    await expect(pinned).toBeVisible();

    // Test the modal guard on a non-editable button, not just the input guard.
    await pinned.focus();
    await page.keyboard.press('Control+Alt+n');
    await page.keyboard.press('Shift+Slash');
    await expect(pinned).toBeFocused();
    await expect(launcher).toBeVisible();
    await expect(keyHelp).toHaveCount(0);
    await expect(headline).toHaveCount(0);
    await expect(page).toHaveURL(original);

    await page.keyboard.press('Escape');
    await expect(launcher).toHaveCount(0);
    await page.keyboard.press('Shift+Slash');
    await expect(keyHelp).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(keyHelp).toHaveCount(0);
    await page.keyboard.press('Control+Alt+n');
    await expect(headline).toBeVisible();
    await expect(page).toHaveURL(/\/news\/new(?:\?|$)/);
  } finally {
    await close();
  }
});
