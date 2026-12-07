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

test('workspace profiles give each newsroom section usable space at phone and desktop widths', async ({ browser }, testInfo) => {
  test.setTimeout(180000);
  const session = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = session;
  const screens = [
    ['/', 'overview'], ['/work-log', 'operational'], ['/work-calendar', 'operational'], ['/my-roster', 'operational'],
    ['/messages', 'operational'], ['/tasks', 'operational'], ['/personal-tasks', 'operational'], ['/cards', 'operational'],
    ['/requests', 'operational'], ['/personal-notes', 'reading'], ['/announcements', 'operational'], ['/alerts', 'reading'],
    ['/news', 'operational'], ['/news/new', 'editorial'], ['/wires', 'operational'], ['/breaking', 'broadcast'],
    ['/monitor-room', 'broadcast'], ['/bulletins', 'operational'], ['/stories', 'operational'], ['/diary', 'operational'],
    ['/episodes', 'operational'], ['/programs', 'operational'], ['/calendar', 'operational'], ['/guests', 'operational'],
    ['/on-air', 'broadcast'], ['/studio-screen', 'broadcast'], ['/media', 'media'], ['/media-archive', 'media'], ['/media-projects', 'media'], ['/bookings', 'operational'],
    ['/work-log-reports', 'operational'], ['/workload', 'operational'], ['/roster', 'operational'], ['/reports', 'operational'],
    ['/audit', 'operational'], ['/trash', 'operational'], ['/users', 'operational'], ['/settings', 'administration'],
    ['/work-log-settings', 'administration'], ['/help', 'reading'], ['/guide', 'reading'], ['/whats-new', 'reading'],
  ];
  try {
    const area = page.locator('#app-main');
    for (const [path, profile] of screens) {
      await page.goto(path);
      await expect(area, path).toHaveAttribute('data-layout', profile);
      await expect(area.locator('.workspace-loading'), path).toHaveCount(0);
      await expect(area.getByRole('heading', { name: 'تعذّر عرض هذه الصفحة', exact: true }), path).toHaveCount(0);
      for (const width of [320, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await expect.poll(() => area.evaluate(root => {
          const bounds = root.getBoundingClientRect();
          return Math.max(0, -bounds.left, bounds.right - document.documentElement.clientWidth, root.scrollWidth - root.clientWidth);
        }), path + ' width ' + width).toBeLessThanOrEqual(2);
        if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
          const screen = path.slice(1).replaceAll('/', '-') || 'dashboard';
          await page.screenshot({ path: testInfo.outputPath(screen + '-' + width + '.png'), animations: 'disabled' });
        }
      }
    }
    await page.setViewportSize({ width: 1920, height: 1080 });
    const measure = async (path: string) => {
      await page.goto(path);
      await expect(area.locator('.workspace-loading')).toHaveCount(0);
      return (await area.boundingBox())!.width;
    };
    const readingWidth = await measure('/guide');
    const broadcastWidth = await measure('/breaking');
    const deskWidth = await measure('/news');
    expect(broadcastWidth).toBeGreaterThan(readingWidth + 100);
    const newsTable = area.getByRole('table').first();
    const rowPadding = await newsTable.locator('tbody td').first().evaluate(cell =>
      parseFloat(getComputedStyle(cell).paddingBlockStart) / parseFloat(getComputedStyle(document.documentElement).fontSize));
    expect(rowPadding).toBeCloseTo(0.5, 2);
    await page.setViewportSize({ width: 2560, height: 1440 });
    expect(await measure('/news')).toBeGreaterThan(deskWidth + 200);
    expect(await measure('/guide')).toBeCloseTo(readingWidth, 0);
    const mediaWidth = await measure('/media');
    expect(mediaWidth).toBeGreaterThan(deskWidth + 300);
    expect(session.errors).toEqual([]);
  } finally { await session.close(); }
});
