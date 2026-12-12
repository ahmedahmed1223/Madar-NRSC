import { test, expect } from '@playwright/test';
import { signIn } from './helpers';

test('personal workspace sizing, order and pins survive reload without replacing a draft', async ({ browser }, testInfo) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 1440, height: 900 },
  });
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const program = collections.programs.find((row: { d: { name?: string } }) => row.d?.name);
    const bulletin = collections.bulletins.find((row: { d: { title?: string } }) => row.d?.title);
    const news = collections.news.find((row: { d: { status?: string } }) => row.d?.status === 'DRAFT') || collections.news[0];
    const bar = page.getByRole('navigation', { name: 'تبويبات مساحة العمل' });
    // Opening the news editor takes a lease. Its server revision revalidates the tab
    // titles, temporarily unmounting the native drag source and target.
    for (const [list, id, name] of [['programs', program.id, program.d.name], ['bulletins', bulletin.id, bulletin.d.title]]) {
      await page.goto('/' + list + '/' + encodeURIComponent(id));
      await expect(bar.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page');
    }
    const customize = bar.getByRole('button', { name: 'تخصيص مساحة العمل' });
    const dialog = page.getByRole('dialog', { name: 'تخصيص مساحة العمل' });
    const done = dialog.getByRole('button', { name: 'تم', exact: true });
    const first = bar.getByRole('listitem').first();
    const tabs = bar.getByRole('listitem');
    await expect(tabs).toHaveText([program.d.name, bulletin.d.title]);
    await tabs.nth(1).dragTo(tabs.first(), { steps: 12 });
    await expect(tabs).toHaveText([bulletin.d.title, program.d.name]);
    await tabs.first().dragTo(tabs.nth(1), { steps: 12 });
    await expect(tabs).toHaveText([program.d.name, bulletin.d.title]);

    const title = page.locator('#news-headline-input');
    const expectNewsEditor = async () => {
      await expect(title).toBeEditable();
      await expect.poll(async () => {
        const response = await page.request.get('/api/v1/data');
        expect(response.ok()).toBe(true);
        const { collections } = await response.json();
        return collections.editLocks.some((row: { id: string; d: { userId: string; expiresAt: string } }) =>
          row.id === 'news:' + news.id && row.d.userId === user.id && Date.parse(row.d.expiresAt) > Date.now());
      }).toBe(true);
      await expect(bar.getByRole('button', { name: news.d.title, exact: true })).toHaveAttribute('aria-current', 'page');
    };
    await page.goto('/news/' + encodeURIComponent(news.id));
    await expectNewsEditor();
    await expect(tabs).toHaveText([program.d.name, bulletin.d.title, news.d.title]);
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
    await expectNewsEditor();
    await expect(first).toContainText(news.d.title);
    await expect(bar.getByRole('listitem').nth(1)).toContainText(bulletin.d.title);
    await expect(page.locator('#app-main')).toHaveAttribute('style', /75%/);
    const stored = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('madar-workspace-layout:')));
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(news.d.title);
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

test('rechecking access during a drag hides unverified tabs and cancels the old drop', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 1440, height: 900 },
  });
  let release = () => {};
  const hold = new Promise<void>(resolve => { release = resolve; });
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const program = collections.programs.find((row: { d: { name?: string } }) => row.d?.name);
    const bulletin = collections.bulletins.find((row: { d: { title?: string } }) => row.d?.title);
    const bar = page.getByRole('navigation', { name: 'تبويبات مساحة العمل' });
    const tabs = bar.getByRole('listitem');
    await page.goto('/programs/' + encodeURIComponent(program.id));
    await expect(tabs).toHaveText([program.d.name]);
    await page.goto('/bulletins/' + encodeURIComponent(bulletin.id));
    await expect(tabs).toHaveText([program.d.name, bulletin.d.title]);
    await page.route('**/api/v1/data/references', async route => {
      await hold;
      await route.continue();
    });
    const source = (await tabs.nth(1).boundingBox())!;
    const target = (await tabs.first().boundingBox())!;
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(tabs).toHaveCount(0);
    await expect(page.getByText('توقف السحب للتحقق من الصلاحيات. أعد السحب بعد ظهور التبويبات.', { exact: true })).toBeVisible();
    release();
    await expect(tabs).toHaveText([program.d.name, bulletin.d.title]);
    await page.mouse.up();
    await expect(tabs).toHaveText([program.d.name, bulletin.d.title]);
    await tabs.nth(1).dragTo(tabs.first(), { steps: 12 });
    await expect(tabs).toHaveText([bulletin.d.title, program.d.name]);
  } finally {
    release();
    await page.mouse.up();
    await close();
  }
});
