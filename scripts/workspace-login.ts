import type { Page } from '@playwright/test';
import { enterWorkspace } from '../tests/e2e/helpers';

/** Observe one submission, inside the original cold-start timing window. The
 * application allows 20s for authentication. An assertion's default timeout
 * must not censor slow successful boots before the dashboard can be sampled. */
export async function submitWorkspaceLogin(page: Page) {
  const origin = new URL(page.url()).origin;
  const timeout = 20_000;
  const [response] = await Promise.all([
    page.waitForResponse(r => {
      const url = new URL(r.url());
      return url.origin === origin && url.pathname === '/api/v1/auth/login' && r.request().method() === 'POST';
    }, { timeout }),
    page.locator('button[type=submit]').click({ timeout }),
  ]);
  if (!response.ok()) throw new Error('Workspace login HTTP ' + response.status());
  await page.locator('main').waitFor({ state: 'attached', timeout });
  await enterWorkspace(page);
}
