import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { visitScreen } from './ux-navigation';
import { RELEASES } from '../../src/content/whatsNew';

test('release history expands in place and searches across unloaded changes', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  try {
    await visitScreen(page, '/whats-new');
    const notes = page.locator('#app-main article');
    const more = page.getByRole('button', { name: /^عرض المزيد/ });
    const search = page.getByLabel('بحث في ملاحظات الإصدارات');
    await expect(notes.first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    console.log('Initial release articles', await notes.count());
    await more.scrollIntoViewIfNeeded();
    await expect(more).toBeInViewport();
    await page.screenshot({ path: info.outputPath('releases.png') });
    await expect(notes).toHaveCount(4);
    await more.focus();
    await more.press('Enter');
    await expect(notes).toHaveCount(8);
    await expect(notes.nth(4).getByRole('heading', { level: 2 })).toBeFocused();
    await expect(notes.locator('time')).toHaveCount(8);
    for (const [i, release] of RELEASES.slice(0, 8).entries()) await expect(notes.nth(i)).toContainText('v' + release.version);
    await search.fill('5.0.1');
    await expect(notes).toHaveCount(1);
    await expect(notes).toContainText('v5.0.1');
    await expect(more).toHaveCount(0);
    await expect(notes.getByText('الإصدار الحالي')).toHaveCount(0);
    await notes.getByRole('button', { name: /^حفظ التغيير / }).first().click();
    await page.getByLabel('مسح البحث').click();
    await expect(notes).toHaveCount(4);
    await page.getByLabel('نطاق المستجدات').selectOption('saved');
    await expect(notes).toHaveCount(1);
    await expect(notes.getByText('الإصدار الحالي')).toHaveCount(0);
    await notes.getByRole('button', { name: /^حفظ التغيير / }).first().click();
    await page.getByRole('button', { name: 'مسح الفلاتر' }).click();
    await expect(notes).toHaveCount(4);
    await expect(page.getByLabel('نطاق المستجدات')).toHaveValue('all');
    await page.setViewportSize({ width: 320, height: 740 });
    expect(await page.locator('#app-main').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole('button', { name: 'طباعة ملاحظات الإصدار' }).click();
    const sheet = page.getByRole('dialog', { name: 'معاينة الطباعة' }).locator('iframe').contentFrame();
    await expect(sheet.getByText(/v5\.0\.1 · مدار 5/)).toHaveCount(1);
  } finally { await close(); }
});
