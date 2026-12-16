import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('an urgent inbox action stays reachable and opens its precise rundown story on a short desktop', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    timezoneId: 'UTC', viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const bulletinId = 'bul-notice-layout';
    const path = '/bulletins/' + bulletinId;
    const target = path + '?story=bst-notice-0';
    const title = 'مراجعة الفقرة المنقولة إلى الختام';
    const notice = {
      id: 'notice-layout-story', userId: user.id, title, message: 'يرجى مراجعة المادة المطلوبة',
      type: 'SYSTEM', category: 'bulletin', urgent: true, isRead: false,
      createdAt: new Date().toISOString(), linkUrl: target,
    };
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [
        { c: 'bulletins', op: 'upsert', id: bulletinId, d: { ...collections.bulletins[0].d, id: bulletinId,
          title: 'المنتصف | بروفة مسائية — غير مخصصة للبث', status: 'PLANNING' } },
        ...Array.from({ length: 12 }, (_, i) => {
          const id = 'bst-notice-' + i;
          return { c: 'bulletinStories', op: 'upsert', id, d: {
            id, bulletinId, slug: i === 0 ? 'إعادة العناوين والختام' : 'فقرة ' + i,
            type: 'READER', script: 'هنا نص المذيع', rank: i === 0 ? 12 : i, status: 'DRAFT',
          } };
        }),
        { c: 'notifications', op: 'upsert', id: notice.id, d: notice },
      ] },
    });
    expect((await response.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);
    const launcher = page.locator('.aiw-launcher');
    await expect(launcher).toBeVisible();
    // Simulate a bootstrap page that does not contain the notification's target.
    await page.route('**/api/v1/data', async route => {
      const response = await route.fetch();
      const data = await response.json();
      data.collections.bulletinStories = data.collections.bulletinStories.filter((story: { id: string }) => story.id !== 'bst-notice-0');
      data.windows = { ...data.windows, bulletinStories: { hasMore: true, cursor: 'next' } };
      await route.fulfill({ response, json: data });
    });
    let failContext = true;
    await page.route('**/api/v1/data/context', route => failContext
      ? route.fulfill({ status: 503, json: { error: 'تعذّر تحميل الفقرات' } })
      : route.continue());
    await page.goto('/alerts');
    const row = page.getByRole('listitem').filter({ hasText: title });
    const ack = row.getByRole('button', { name: 'إقرار القراءة', exact: true });
    await expect(ack).toBeVisible();
    await expect(launcher).toBeHidden();
    await ack.click({ trial: true });
    await page.setViewportSize({ width: 1366, height: 768 });
    await row.getByRole('button', { name: title }).click();
    await expect(page).toHaveURL(url => url.pathname + url.search === target);
    await expect(page.getByText(/تعذّر تحميل النشرة كاملة/)).toBeVisible();
    await expect(page.getByTestId('bulletin-rundown')).toHaveCount(0);
    await expect(page.getByText(/القصة المطلوبة لم تعد متاحة/)).toHaveCount(0);
    failContext = false;
    await page.getByRole('button', { name: 'إعادة المحاولة', exact: true }).click();
    const form = page.locator('#form-page-root');
    await expect(form.getByRole('heading', { name: 'قصة: إعادة العناوين والختام', exact: true })).toBeVisible();
    await form.getByRole('button', { name: 'رجوع', exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === path && !url.search);
    await expect(launcher).toBeHidden();
    await expect(page.getByRole('button', { name: 'فتح مساعد مدار للنشرة' })).toBeVisible();
    const table = page.getByTestId('bulletin-rundown').locator('table').first();
    await expect(table.locator('tbody tr').first()).toContainText('فقرة 1');
    await expect(table.locator('tbody tr').nth(1)).toBeInViewport({ ratio: 0.7 });
    await expect(page.getByLabel('توقيت النشرة', { exact: true })).toBeVisible();
    const tools = page.getByRole('button', { name: 'أدوات النشرة', exact: true });
    await expect(tools).toHaveAttribute('aria-expanded', 'false');
    await tools.click();
    await expect(page.getByRole('button', { name: 'الملقن', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'طيّ الأدوات' }).click();
    await expect(page.getByRole('searchbox', { name: 'بحث في قصص النشرة' })).toBeVisible();
    await page.goto(path + '?story=bst-obsolete');
    await expect(page.getByText('القصة المطلوبة لم تعد متاحة لك في هذه النشرة.')).toBeVisible();
    await expect(page.getByTestId('story-editor')).toHaveCount(0);
    await page.getByRole('button', { name: 'عرض النشرة', exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === path && !url.search);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'فتح مساعد مدار للنشرة' }).click();
    await expect(page.getByLabel('مساحة مساعد مدار', { exact: true })).toBeVisible();
  } finally {
    await close();
  }
});
