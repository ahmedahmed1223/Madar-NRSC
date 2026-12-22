import type { Page } from '@playwright/test';

/** Finish the previous screen's reads before replacing the whole document.
 * WebKit can report cancelled same-origin requests as access errors on unload. */
export async function visitScreen(page: Page, path: string) {
  await page.waitForLoadState('networkidle');
  await page.goto(path);
}
