import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const widths = [320, 375, 390, 430, 768, 1024, 1440, 1920];
async function expectContained(page: import('@playwright/test').Page) {
  const issues = await page.locator('#app-main').evaluate(root => {
    const viewport = document.documentElement.clientWidth;
    const errors: string[] = [];
    for (const element of [root, ...root.querySelectorAll('input, select, textarea, button, article, [role="group"]')]) {
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height || getComputedStyle(element).visibility === 'hidden') continue;
      if (box.left < -2 || box.right > viewport + 2) errors.push(`${element.tagName}:${element.getAttribute('aria-label') || element.textContent?.slice(0, 25)} [${Math.round(box.left)},${Math.round(box.right)}]`);
    }
    return errors;
  });
  expect(issues).toEqual([]);
}

test('calendar modes and announcement history remain usable across phone, tablet and large screens', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = session;
  try {
    const published = await page.request.post('/api/v1/announcements', { headers: { 'X-NRCS-Client': 'web' }, data: {
      title: 'عنوان طويل ' + 'ط'.repeat(140), body: 'تفاصيل تعميم الاختبار', bodyHtml: '<p><strong>تفاصيل تعميم الاختبار</strong></p><img src="/icon-192.png" width="1600" alt="مدار">',
    } });
    expect(published.ok()).toBe(true);
    for (const width of widths) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto('/work-calendar');
      await expect(page.getByRole('heading', { name: 'تقويم العمل', exact: true })).toBeVisible();
      for (const mode of ['يوم', 'أسبوع', 'شهر', 'قائمة المواعيد']) {
        await page.getByRole('group', { name: 'مدة العرض' }).getByRole('button', { name: mode, exact: true }).click();
        await expectContained(page);
      }
      await page.goto('/announcements');
      await expect(page.getByRole('heading', { name: 'التعاميم والإعلانات', exact: true })).toBeVisible();
      await expect(page.getByText('عنوان طويل ' + 'ط'.repeat(140), { exact: true })).toBeVisible();
      await expectContained(page);
    }
    expect(session.errors).toEqual([]);
  } finally { await session.close(); }
});
