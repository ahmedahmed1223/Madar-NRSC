import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { visitScreen } from './ux-navigation';

test('work log tabs follow RTL keyboard order with optional icon motion', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await visitScreen(page, '/work-log');
    const history = page.getByRole('tab', { name: 'الإنجازات السابقة' });
    await history.click();
    await expect(history.locator('svg')).toHaveCSS('animation-name', 'madar-tab-arrive');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await history.press('ArrowLeft');
    const report = page.getByRole('tab', { name: 'تقرير إنجازي' });
    await expect(report).toBeFocused();
    await expect(report).toHaveAttribute('aria-selected', 'true');
    await expect(report.locator('svg')).toHaveCSS('animation-name', 'none');
    await expect(page.getByRole('tabpanel', { name: 'تقرير إنجازي' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});
