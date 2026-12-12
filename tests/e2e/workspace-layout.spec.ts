import { test, expect } from '@playwright/test';
import { signIn } from './helpers';

test('personal workspace sizing, order and pins survive reload without replacing a draft', async ({ browser }, testInfo) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 1440, height: 900 },
  });
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const program = collections.programs.find((row: { d: { name?: string } }) => row.d?.name);
    const bulletin = collections.bulletins.find((row: { d: { title?: string } }) => row.d?.title);
    const news = collections.news.find((row: { d: { status?: string } }) => row.d?.status === 'DRAFT') || collections.news[0];
    const bar = page.getByRole('navigation', { name: 'تبويبات مساحة العمل' });
    for (const [list, id, name] of [['programs', program.id, program.d.name], ['bulletins', bulletin.id, bulletin.d.title], ['news', news.id, news.d.title]]) {
      await page.goto('/' + list + '/' + encodeURIComponent(id));
      await expect(bar.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page');
    }
    const customize = bar.getByRole('button', { name: 'تخصيص مساحة العمل' });
    const dialog = page.getByRole('dialog', { name: 'تخصيص مساحة العمل' });
    const done = dialog.getByRole('button', { name: 'تم', exact: true });
    const first = bar.getByRole('listitem').first();
    const tabs = bar.getByRole('listitem');
    await tabs.nth(1).dragTo(tabs.first());
    await expect(first).toContainText(bulletin.d.title);
    await tabs.first().dragTo(tabs.nth(1));
    await expect(first).toContainText(program.d.name);
    await customize.click();
    await dialog.getByRole('button', { name: 'تقديم ' + bulletin.d.title, exact: true }).click();
    await expect(dialog.getByRole('listitem').first()).toContainText(bulletin.d.title);
    await dialog.getByRole('button', { name: 'تثبيت ' + news.d.title, exact: true }).click();
    await dialog.getByRole('slider', { name: 'عرض الصفحة' }).press('Home');
    await dialog.getByRole('slider', { name: 'عرض التبويب' }).press('Home');
    await page.screenshot({ path: testInfo.outputPath('workspace-layout.png') });
    await done.click();
    await expect(first).toContainText(news.d.title);
    await expect(first.getByRole('button', { name: /إغلاق تبويب/ })).toHaveCount(0);
    await page.reload();
    await expect(first).toContainText(news.d.title);
    await expect(bar.getByRole('listitem').nth(1)).toContainText(bulletin.d.title);
    await expect(page.locator('#app-main')).toHaveAttribute('style', /75%/);
    const stored = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('madar-workspace-layout:')));
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(news.d.title);
    const title = page.locator('#news-headline-input');
    await title.fill('مسودة تخصيص مساحة العمل');
    await bar.getByRole('button', { name: 'توسيع مساحة العمل' }).click();
    await expect(title).toHaveValue('مسودة تخصيص مساحة العمل');
    await expect(page.locator('#app-main')).toHaveAttribute('style', /100%/);
    await bar.getByRole('button', { name: 'استعادة عرض الصفحة' }).click();
    await expect(page.locator('#app-main')).toHaveAttribute('style', /75%/);
    await customize.click();
    await dialog.getByRole('button', { name: 'استعادة التخطيط الافتراضي' }).click();
    await done.click();
    await expect(first).toContainText(program.d.name);
    await expect(title).toHaveValue('مسودة تخصيص مساحة العمل');
    await expect(page.locator('#app-main')).not.toHaveAttribute('style', /custom-workspace-width/);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: /^الحساب / }).click();
    await page.getByRole('button', { name: 'تبويبات مساحة العمل', exact: true }).click();
    await customize.click();
    await expect(dialog.getByRole('slider', { name: 'عرض التبويب' })).toHaveValue('256');
    await expect(dialog.getByRole('slider', { name: 'عرض الصفحة' })).toBeHidden();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('workspace-mobile.png') });
    await done.click();
    await expect(title).toHaveValue('مسودة تخصيص مساحة العمل');
  } finally { await close(); }
});
