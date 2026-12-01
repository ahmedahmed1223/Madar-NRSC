import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('the graphics desk has one capture action for the broadcast output through the bridge', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { page } = account;
    const bridgeLiveUrl = 'https://bridge.example.test/live';
    await page.context().route(bridgeLiveUrl, route => route.fulfill({ body: 'Test station broadcast capture' }));
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/urgent')) return route.fulfill({ json: {
        items: [], fields: [], revision: 1, page: 0, pageCount: 1, total: 0,
      } });
      if (path.endsWith('/ticker/published')) return route.fulfill({ json: { items: [], page: 0, pageCount: 1, total: 0 } });
      if (path.endsWith('/ticker')) return route.fulfill({ json: { state: 'available', canRestore: false, canPullSheet: false } });
      if (path !== '/api/v1/cg') return route.fulfill({ json: {} });
      return route.fulfill({ json: { canView: true, canConfigure: false, canEdit: true, canAir: true,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, bridgeLiveUrl, modules: ['urgent', 'ticker'] }],
      } });
    });
    await page.goto('/breaking');
    const capture = page.getByRole('link', { name: /التقاط صورة من البث/ });
    await expect(capture).toHaveCount(1);
    await expect(capture).toHaveAttribute('href', bridgeLiveUrl);
    await expect(capture).toHaveAttribute('target', '_blank');
    await expect(page.getByRole('button', { name: 'التقاط شاشة', exact: true })).toHaveCount(0);
    const popup = page.waitForEvent('popup');
    await capture.click();
    const bridge = await popup;
    await bridge.waitForURL(bridgeLiveUrl);
    await bridge.close();
    await page.getByRole('tab', { name: 'شريط الأخبار', exact: true }).click();
    await expect(capture).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'التقاط شاشة', exact: true })).toHaveCount(0);
    expect(account.errors).toEqual([]);
  } finally {
    await account.close();
  }
});
