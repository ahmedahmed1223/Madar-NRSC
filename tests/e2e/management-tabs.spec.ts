import { expect, type Locator, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

async function switchMode(group: Locator, label: string) {
  const chosen = group.getByRole('button', {name:label, exact:true});
  await chosen.press('Enter');
  await expect(chosen).toHaveAttribute('aria-pressed', 'true');
  await expect(group.locator(':scope > button[aria-pressed="true"]')).toHaveCount(1);
  await expect(group).toHaveAttribute('data-madar-tabs', /./);
  await expect.poll(() => group.evaluate(node => {
    const selected = node.querySelector('button[aria-pressed="true"]');
    const other = node.querySelector('button[aria-pressed="false"]');
    if (!selected || !other) return false;
    const active = getComputedStyle(selected), inactive = getComputedStyle(other);
    return active.boxShadow.includes('-3px') && !inactive.boxShadow.includes('-3px');
  })).toBe(true);
}

test('account, organization and graphics switches expose one distinct keyboard selection in RTL', async ({browser}) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers:'block' });
  const { page } = admin;
  try {
    await page.goto('/users');
    const accounts = page.getByRole('tablist', { name:'المستخدمون والأدوار' });
    await accounts.getByRole('tab', { selected:true }).press('End');
    const sessions = accounts.getByRole('tab', { name:'الجلسات' });
    await expect(sessions).toBeFocused();
    await expect(sessions).toHaveAttribute('aria-selected', 'true');
    await sessions.press('ArrowLeft');
    await expect(accounts.getByRole('tab', { selected:true })).toHaveAccessibleName(/الحسابات/);
    await openNav(page,'الإعدادات');
    const nav = page.getByRole('navigation', { name:'أقسام الإعدادات' });
    const section = nav.getByRole('button', { name:'الهيكل التنظيمي' });
    await section.press('Enter');
    await expect(section).toHaveAttribute('aria-current','page');
    await expect(nav.locator('[data-madar-tabs] > button[aria-current="page"]')).toHaveCount(1);
    await page.setViewportSize({width:768,height:870});
    await switchMode(page.getByRole('group',{name:'طرق عرض الهيكل التنظيمي'}), 'مخطط الأقسام');
    await page.setViewportSize({width:390,height:844});
    await page.goto('/media/auto-graphics');
    await switchMode(page.getByRole('group',{ name:'نوع التصميم'}),'الوضع الحر');
    const source=page.getByRole('group',{name:'المخرج المطلوب'});
    await switchMode(source,'صورة من وصف');
    await switchMode(source,'فيديو متحرك');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(admin.errors).toEqual([]);
  } finally { await admin.close(); }
});
