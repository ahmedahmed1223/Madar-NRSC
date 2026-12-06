import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('story status can be changed straight from the bulletin rundown', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'producer@akhbar.tv');
  await openNav(page, 'النشرات');
  const data = await (await page.request.get('/api/v1/data')).json();
  const bulletin = data.collections.bulletins.find((row: any) => row.d.title.startsWith('نشرة الثامنة'));
  expect(bulletin).toBeTruthy();
  await page.getByLabel('التاريخ', { exact: true }).fill(bulletin.d.date);
  await page.locator('button[aria-label^="فتح نشرة الثامنة"]').first().click();
  const status = page.locator('select[aria-label^="حالة «"]').first();
  await expect(status).toBeVisible();
  const before = await status.inputValue();
  const options = await status.locator('option').evaluateAll((els) => els.map((o) => (o as HTMLOptionElement).value));
  const target = options.find((v) => v !== before)!;
  expect(target).toBeTruthy();
  await status.selectOption(target);
  await expect(page.getByRole('status').filter({ hasText: /اعتُمدت|اعتمادك|جاهزة للاعتماد|أُعيدت .* مسودة/ }).first()).toBeVisible();
  expect(errors).toEqual([]);
  await close();
});


test('rundown keeps stories and keyboard row actions reachable on phone, tablet and desktop', async ({ browser }, testInfo) => {
  const { page, errors, close } = await signIn(browser, 'producer@akhbar.tv');
  try {
    const data = await (await page.request.get('/api/v1/data')).json();
    const bulletin = data.collections.bulletins.find((row: { d: { title: string } }) => row.d.title.startsWith('نشرة الثامنة'));
    await page.goto('/bulletins/' + bulletin.id);
    const table = page.getByRole('table', { name: 'رانداون النشرة' });
    const actions = table.getByRole('button', { name: /^إجراءات القصة:/ }).first();
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 1000]]) {
      await page.setViewportSize({ width, height });
      await expect(actions).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const row = table.locator('tbody tr').nth(width === 1440 ? 2 : 0);
      await page.screenshot({ path: testInfo.outputPath('rundown-' + width + '.png') });
      await expect(row, String(width)).toBeInViewport({ ratio: 1 });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const tools = page.getByRole('button', { name: /أدوات النشرة والبحث/ });
    await tools.click();
    await expect(page.getByRole('searchbox', { name: 'بحث في قصص النشرة' })).toBeVisible();
    const timing = page.getByRole('checkbox', { name: /إظهار أعمدة القراءة/ });
    await timing.check();
    await expect(table.getByRole('columnheader', { name: 'قراءة', exact: true })).toBeVisible();
    const storyKind = page.getByRole('combobox', { name: 'نوع القصة', exact: true });
    await storyKind.selectOption('HEADLINES');
    await expect(table.locator('tbody tr')).toHaveCount(1);
    await storyKind.selectOption('ALL');
    await expect(table.locator('tbody tr').nth(1)).toBeVisible();
    await timing.uncheck();
    await tools.click();
    await actions.focus();
    await page.keyboard.press('Enter');
    const panel = page.getByRole('dialog', { name: /^إجراءات القصة:/ });
    await expect(panel.getByRole('button', { name: 'تأخير القصة' })).toBeEnabled();
    await expect(panel.getByRole('button', { name: /تعويم خارج التوقيت|إرجاع إلى التوقيت/ })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'استبعاد من النشرة' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(actions).toBeFocused();
    expect(errors).toEqual([]);
  } finally { await close(); }
});
