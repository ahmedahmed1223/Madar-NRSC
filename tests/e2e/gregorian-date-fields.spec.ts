import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('Arabic screens render native date fields with explicit Gregorian locale and preserve ISO input', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await openNav(page, 'سجل التدقيق');
    const date = page.locator('#audit-from-day');
    await expect(date).toHaveAttribute('lang', 'en-GB');
    await expect(date).toHaveCSS('direction', 'ltr');
    await date.fill('2026-12-17');
    await expect(date).toHaveValue('2026-12-17');

    await openNav(page, 'المصادر');
    await page.getByRole('button', { name: 'رصد يدوي', exact: true }).click();
    const dateTime = page.getByRole('form', { name: 'رصد يدوي' }).locator('input[type="datetime-local"]');
    await expect(dateTime).toHaveAttribute('lang', 'en-GB');
    await dateTime.fill('2026-10-14T13:37');
    await expect(dateTime).toHaveValue('2026-10-14T13:37');
    expect(await page.locator('html').getAttribute('lang')).toBe('ar');
  } finally { await close(); }
});

test('the shared rule reaches newsroom screens and controls whose type changes after mounting', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1366, height: 900 } });
  try {
    const selectors = [
      ['/bulletins', 'input[type="date"][aria-label="التاريخ"]'],
      ['/bookings', 'input[type="date"][aria-label="اليوم"]'],
      ['/work-calendar', 'input[type="date"][aria-label="تاريخ التقويم"]'],
      ['/roster', 'input[type="month"]'],
    ];
    for (const [path, selector] of selectors) {
      await page.goto(path);
      if (path === '/roster') await page.getByRole('combobox', { name: 'الفترة', exact: true }).selectOption('month');
      const input = page.locator(selector).first();
      await expect(input).toHaveAttribute('lang', 'en-GB', { timeout: 6000 });
      await expect(input).toHaveCSS('direction', 'ltr');
    }

    await page.evaluate(() => {
      const probe = document.createElement('input');
      probe.id = 'native-date-type-switch-test';
      probe.type = 'text';
      document.body.append(probe);
    });
    const probe = page.locator('#native-date-type-switch-test');
    await expect(probe).not.toHaveAttribute('lang', 'en-GB');
    for (const [type, value] of [['month', '2026-12'], ['week', '2026-W51'], ['date', '2026-12-17']]) {
      await probe.evaluate((node: HTMLInputElement, nextType) => {
        node.removeAttribute('lang');
        node.type = nextType;
      }, type);
      await expect(probe).toHaveAttribute('lang', 'en-GB');
      await expect(probe).toHaveCSS('direction', 'ltr');
      await probe.fill(value);
      await expect(probe).toHaveValue(value);
    }
    await probe.evaluate((node: HTMLInputElement) => { node.type = 'text'; });
    await expect(probe).not.toHaveAttribute('lang', 'en-GB');
    await probe.evaluate(node => node.remove());
  } finally { await close(); }
});
