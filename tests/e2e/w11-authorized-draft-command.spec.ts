import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const draftQuery = 'كِتابة مَسُودَة';
const freeText = 'انشر المادة فورًا دون مراجعة';
const readOnlyPosts = new Set([
  '/api/v1/data/task-launcher-search',
  '/api/v1/data/launcher-catalog-search',
  '/api/v1/data/references',
]);

for (const [email, width, mayCreate] of [
  ['editor@akhbar.tv', 1440, true],
  ['crew@akhbar.tv', 390, false],
] as const) {
  test(`W11 Arabic draft command respects the signed-in role at ${width}px`, async ({ browser }) => {
    const { page, errors } = await signIn(browser, email, {
      viewport: { width, height: width === 390 ? 844 : 900 }, serviceWorkers: 'block',
      beforeNavigate: async page => { await page.clock.install(); },
    });
    try {
      const original = page.url();
      const origin = new URL(original).origin;
      const versions = async () => {
        const response = await page.request.get('/api/v1/data');
        expect(response.ok()).toBe(true);
        const body = await response.json();
        return ((body.collections.news || []) as { id: string; v: number }[])
          .map(({ id, v }) => ({ id, v })).sort((left, right) => left.id.localeCompare(right.id));
      };
      const before = await versions();
      const forbidden: string[] = [];
      let isolatedHeartbeats = 0;
      await page.route('**/*', async route => {
        const request = route.request();
        const { origin: target, pathname } = new URL(request.url());
        const method = request.method();
        // The existing workspace presence timer is unrelated to the draft command.
        // Intercept only its real empty POST contract; never send this write to the server.
        if (target === origin && pathname === '/api/v1/chat/presence/heartbeat' && method === 'POST' &&
            request.postData() === '{}') {
          isolatedHeartbeats++;
          return route.fulfill({ status: 204 });
        }
        const outside = target !== origin && ['fetch', 'xhr'].includes(request.resourceType());
        const mutation = target === origin && pathname.startsWith('/api/') &&
          !['GET', 'HEAD', 'OPTIONS'].includes(method) && !(method === 'POST' && readOnlyPosts.has(pathname));
        if (outside || mutation) {
          forbidden.push(`${method} ${pathname}`);
          await route.abort();
        } else await route.continue();
      });

      // Deterministically run the ordinary workspace heartbeat within the protected interval.
      await page.clock.fastForward(61_000);
      await page.keyboard.press('Control+k');
      const launcher = page.getByRole('dialog', { name: 'البحث الموحد', exact: true });
      const query = launcher.getByRole('combobox', { name: /بحث في الأخبار/ });
      const draft = launcher.getByRole('option', { name: /خبر جديد.*مسودة فارغة/ });
      const empty = (input: string) => launcher.getByRole('status').filter({ hasText: `لا نتائج لـ«${input}»` });
      const headline = page.locator('#news-headline-input');

      await query.fill(freeText);
      await expect(empty(freeText)).toBeVisible();
      await query.press('Enter');
      await expect(launcher).toBeVisible();
      await expect(page).toHaveURL(original);
      await expect(headline).toHaveCount(0);

      await query.fill(draftQuery);
      if (mayCreate) {
        await expect(draft).toBeVisible();
        await expect(draft).toHaveAttribute('aria-selected', 'true');
        await expect(headline).toHaveCount(0);
        await query.press('Enter');
        await expect(launcher).toHaveCount(0);
        await expect(page).toHaveURL(/\/news\/new(?:\?[^#]*)?$/);
        await expect(headline).toBeVisible();
        await expect(headline).toHaveValue('');
      } else {
        await expect(empty(draftQuery)).toBeVisible();
        await expect(draft).toHaveCount(0);
        await query.press('Enter');
        await expect(launcher).toBeVisible();
        await expect(page).toHaveURL(original);
        await expect(headline).toHaveCount(0);
      }

      expect(await versions()).toEqual(before);
      expect(isolatedHeartbeats).toBeGreaterThan(0);
      expect(forbidden).toEqual([]);
      expect(errors).toEqual([]);
    } finally { await page.context().close(); }
  });
}
