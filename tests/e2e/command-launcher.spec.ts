import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('launcher pins a screen, restores it after reload and opens it using the keyboard', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.keyboard.press('Control+k');
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    const search = launcher.getByRole('combobox', { name: 'بحث في الأخبار والبرامج والحلقات والضيوف والمهام' });
    await expect(search).toBeFocused();
    await expect(launcher.getByText('غرفة الأخبار', { exact: true }).first()).toBeVisible();
    await launcher.getByRole('combobox', { name: 'نوع نتائج البحث' }).selectOption('الشاشات');
    await search.fill('جدول دوامي');
    await expect(launcher.getByRole('listbox', { name: 'نتائج البحث' }).getByRole('option', { name: 'جدول دوامي', exact: true })).toHaveCount(1);
    await launcher.getByRole('button', { name: 'إدارة الاختصارات' }).click();
    await launcher.getByRole('combobox', { name: 'الشاشة', exact: true }).selectOption('my-roster');
    await launcher.getByRole('button', { name: 'تثبيت «جدول دوامي»', exact: true }).click();
    await expect(launcher.getByRole('status').filter({ hasText: 'ثُبّتت' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(launcher).toBeHidden();
    await page.reload();
    await expect(page.locator('main')).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(launcher.getByText('اختصاراتي المثبّتة')).toBeVisible();
    await expect(search).toBeFocused();
    await expect(launcher.getByRole('listbox', { name: 'نتائج البحث' }).getByRole('option').first()).toHaveText('جدول دوامي');
    await expect(launcher.getByRole('listbox', { name: 'نتائج البحث' }).getByRole('option', { name: 'جدول دوامي', exact: true })).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/my-roster$/);
    await expect(launcher).toBeHidden();
    await page.keyboard.press('Control+k');
    await launcher.getByRole('button', { name: 'إدارة الاختصارات' }).click();
    await launcher.getByRole('button', { name: 'إزالة تثبيت «جدول دوامي»', exact: true }).click();
    await expect(launcher.getByText('اختصاراتي المثبّتة')).toHaveCount(0);
  } finally {
    await close();
  }
});

test('launcher searches a selected source and explains when the server search is incomplete', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const received: string[] = [];
    await page.route('**/api/v1/data/launcher-source-search', async route => {
      const { scope, source, query } = route.request().postDataJSON();
      received.push(source);
      await route.fulfill({ json: {
        success: true, scope, query, source,
        hits: query === 'احمد عفيفه' ? [{ id: 'extended-search-fixture', title: 'تغطية أحمد عفيفة' }] : [],
        incomplete: query !== 'احمد عفيفه',
      } });
    });
    await page.keyboard.press('Control+k');
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    const search = launcher.getByRole('combobox', { name: 'بحث في الأخبار والبرامج والحلقات والضيوف والمهام' });
    await launcher.getByRole('combobox', { name: 'نوع نتائج البحث' }).selectOption('الوسائط');
    await search.fill('احمد عفيفه');
    await expect(launcher.getByRole('option', { name: 'تغطية أحمد عفيفة' })).toBeVisible();
    await search.fill('كلمة لا تطابق');
    await expect(launcher.getByText('عُرض جزء من نتائج المصدر.', { exact: false })).toBeVisible();
    await expect(launcher.getByRole('option', { name: 'تغطية أحمد عفيفة' })).toHaveCount(0);
    expect(received.length).toBeGreaterThanOrEqual(2);
    expect(received.every(source => source === 'media')).toBe(true);
  } finally {
    await close();
  }
});

test('launcher does not display stale or other-user pins the signed-in role cannot use', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const response = await page.request.get('/api/v1/auth/me');
    const { user } = await response.json();
    await page.evaluate((id: string) => {
      localStorage.setItem('nrcs-command-shortcuts:' + id, JSON.stringify(['settings', 'my-roster']));
      localStorage.setItem('nrcs-command-shortcuts:different-user', JSON.stringify(['dashboard']));
    }, user.id);
    await page.getByRole('button', { name: 'البحث السريع (Ctrl + K)', exact: true }).click();
    const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
    await expect(launcher.getByText('اختصاراتي المثبّتة')).toBeVisible();
    await expect(launcher.getByRole('listbox', { name: 'نتائج البحث' }).getByRole('option').first()).toHaveText('جدول دوامي');
    await expect(launcher.getByRole('listbox', { name: 'نتائج البحث' }).getByRole('option', { name: 'الإعدادات', exact: true })).toHaveCount(0);
    const search = launcher.getByRole('combobox', { name: 'بحث في الأخبار والبرامج والحلقات والضيوف والمهام' });
    await search.fill('الإعدادات');
    await expect(launcher.getByRole('listbox', { name: 'نتائج البحث' }).getByRole('option', { name: 'الإعدادات', exact: true })).toHaveCount(0);
    await launcher.getByRole('button', { name: 'إدارة الاختصارات' }).click();
    await expect(launcher.getByRole('combobox', { name: 'الشاشة', exact: true }).locator('option[value=settings]')).toHaveCount(0);
    expect(await launcher.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  } finally {
    await close();
  }
});
