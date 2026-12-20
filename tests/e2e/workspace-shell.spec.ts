import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('quick create opens the target form once per action', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    const create = page.getByRole('button', { name: 'إنشاء جديد', exact: true });
    for (const [action, title, path, closeLabel] of [
      ['برنامج تلفزيوني جديد', 'إضافة برنامج تلفزيوني جديد', '/programs', 'رجوع'],
      ['حلقة برنامج جديدة', /حلقة جديدة|إضافة حلقة/, '/episodes', 'رجوع'],
      ['مهمة تحريرية جديدة', 'إسناد مهمة جديدة', '/tasks', 'رجوع'],
      ['تكليف', 'تكليف من قالب', '/cards', 'إلغاء الإنشاء'],
    ] as const) {
      await create.click();
      const options = page.getByRole('group', { name: 'خيارات الإنشاء' });
      await options.getByRole('button', { name: action, exact: true }).click();
      const form = page.getByRole('region', { name: title });
      await expect(form).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      const closeForm = form.getByRole('button', { name: closeLabel, exact: true });
      await expect(closeForm).toBeVisible();
      await closeForm.click();
      await expect(form).toHaveCount(0);
      await page.goto(path);
      await expect(page.locator('#app-main')).toBeVisible();
      await expect(form).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test('mobile navigation keeps keyboard focus in the drawer and restores its trigger', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 320, height: 720 } });
  try {
    const trigger = page.getByRole('button', { name: 'فتح القائمة الرئيسية', exact: true });
    await trigger.focus();
    await trigger.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'القائمة الرئيسية' });
    const closeDrawer = drawer.getByRole('button', { name: 'إغلاق القائمة', exact: true });
    await expect(closeDrawer).toBeFocused();
    await expect(page.locator('.app-scroll')).toHaveAttribute('inert', '');
    await page.keyboard.press('Shift+Tab');
    await expect(drawer.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Tab');
    await expect(closeDrawer).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();

    const create = page.getByRole('button', { name: 'إنشاء جديد', exact: true });
    await create.click();
    const menu = page.getByRole('group', { name: 'خيارات الإنشاء' });
    await expect(menu).toBeVisible();
    const bounds = await menu.boundingBox();
    expect(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 320).toBe(true);
    await page.keyboard.press('Escape');
    await expect(create).toBeFocused();

    await page.locator('#workspace-account-button').click();
    const appearance = page.getByRole('button', { name: /^المظهر/ });
    await appearance.focus();
    await appearance.press('Enter');
    const theme = page.getByRole('menu', { name: 'المظهر' });
    const themeBounds = await theme.boundingBox();
    expect(themeBounds && themeBounds.x >= 0 && themeBounds.x + themeBounds.width <= 320).toBe(true);
    await expect(theme.getByRole('menuitemradio', { name: /نهاري/ })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(theme.getByRole('menuitemradio', { name: /ليلي/ })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(appearance).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#workspace-account-button')).toBeFocused();
    await expect(page.locator('#workspace-account-actions')).toHaveCount(0);
  } finally {
    await close();
  }
});

for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  test(`appearance menu releases keyboard focus at ${width}px`, async ({ browser }) => {
    const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width, height } });
    try {
      const appearance = page.getByRole('button', { name: /^المظهر:/ });
      const account = page.getByRole('button', { name: /^الحساب / });
      const menu = page.getByRole('menu', { name: 'المظهر', exact: true });
      const first = menu.getByRole('menuitemradio', { name: /^نهاري/ });
      const open = async () => {
        if (width < 640 && !await appearance.isVisible()) await account.click();
        await appearance.focus();
        await appearance.press('Enter');
        await expect(first).toBeFocused();
      };
      await open();
      await page.keyboard.press('Tab');
      await expect(menu).toHaveCount(0);
      if (width < 640) {
        await expect(page.locator('#workspace-account-actions :focus')).toHaveCount(1);
        await page.keyboard.press('Escape');
      }
      await expect(account).toBeFocused();
      await open();
      await page.keyboard.press('End');
      await expect(menu.getByRole('menuitemradio', { name: 'أكبر', exact: true })).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(menu).toHaveCount(0);
      await expect(appearance).toBeFocused();
      await open();
      await page.keyboard.press('ArrowDown');
      await expect(menu.getByRole('menuitemradio', { name: /^ليلي/ })).toBeFocused();
      await page.keyboard.press('Home');
      await expect(first).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(appearance).toBeFocused();
      if (width < 640) {
        await page.keyboard.press('Escape');
        await expect(account).toBeFocused();
        await expect(page.locator('#workspace-account-actions')).toHaveCount(0);
      }
    } finally {
      await close();
    }
  });
}
