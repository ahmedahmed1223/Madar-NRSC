import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('personal welcome and notes position persist after reopening the dashboard', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const welcome = page.getByRole('heading', { level: 1, name: /^(صباح الخير|مساء الخير)،/ });
    await expect(welcome).toBeVisible();
    const name = await welcome.locator('bdi').textContent();
    expect(name?.trim().length).toBeGreaterThan(0);
    const button = page.getByRole('complementary', { name: 'ملصقاتي' }).getByRole('button', { name: /^ملاحظاتي/ });
    await button.click();
    await page.getByLabel('موضع الزر').selectOption('topStart');
    await page.getByRole('button', { name: 'إخفاء الملصقات' }).click();
    await page.reload();
    await expect(welcome.locator('bdi')).toHaveText(name!);
    const rect = await button.boundingBox();
    expect(rect?.y).toBeLessThan(160);
    expect(rect?.x).toBeGreaterThan(170);
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('موضع الزر')).toHaveValue('topStart');
    await page.keyboard.press('Escape');
    const start = await button.boundingBox();
    await page.mouse.move(start!.x + 12, start!.y + 12);
    await page.mouse.down();
    await page.mouse.move(155, 380, { steps: 8 });
    await page.mouse.up();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await page.reload();
    await expect(button).toBeVisible();
    const moved = await button.boundingBox();
    expect(Math.abs(moved!.x - 143)).toBeLessThan(4);
    expect(Math.abs(moved!.y - 368)).toBeLessThan(4);
    await button.click();
    await expect(page.getByLabel('موضع الزر')).toHaveValue('free');
    await page.keyboard.press('Escape');
    const touch = await page.context().newCDPSession(page);
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 155, y: 380 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 90, y: 220 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(async () => Math.round((await button.boundingBox())!.y)).toBe(208);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
