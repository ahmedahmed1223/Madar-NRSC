import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const widths = [320, 390, 768, 1366];

async function assertWorkspaceFits(page: Page, selector: string) {
  const surface = page.locator(selector);
  await expect(surface).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => surface.evaluate(node => Math.max(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      node.scrollWidth - node.clientWidth,
    )), { message: `${selector} overflows at ${width}px` }).toBeLessThanOrEqual(2);
  }
}

async function midone(page: Page): Promise<void> {
  await page.addInitScript(() => { try { localStorage.setItem('nrcs-ui-style', 'midone'); } catch { /* initial blank document */ } });
}

test('Midone library, duty roster and programme workspaces fit operational widths', async ({ browser }) => {
  test.setTimeout(100_000);
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block', beforeNavigate: midone });
  const page = admin.page;
  try {
    // Only the disposable E2E database receives this long title; the real library is untouched.
    const id = 'midone-width-pdf';
    const title = 'مادة اختبار عرض قائمة الوسائط بعنوان طويل للغاية مع اسم ملف لا يحتوي على مسافات';
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{ c: 'media', op: 'upsert', id, d: {
        id, title, fileName: 'long-document-for-midone-layout-fixture-with-no-spaces.pdf',
        mediaType: 'PDF', mimeType: 'application/pdf', url: '/midone-width-fixture.pdf', tags: [],
      } }] },
    });
    expect((await response.json()).results[0]).toMatchObject({ ok: true });

    await page.goto('/media');
    const library = page.getByRole('region', { name: 'مواد مكتبة الوسائط' });
    await expect(library.getByRole('button', { name: `معاينة المادة: ${title}`, exact: true })).toBeVisible();
    const appearance = page.getByRole('button', { name: /^المظهر:/ });
    await appearance.click();
    await page.getByRole('menu', { name: 'المظهر' }).getByRole('menuitemradio', { name: /ليلي/ }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    const placeholder = library.locator('article').filter({ hasText: title }).locator('[data-media-thumbnail-placeholder]').first();
    await expect(placeholder).toBeVisible();
    expect(await placeholder.evaluate(node => {
      const resolved = document.createElement('span');
      resolved.style.backgroundColor = 'var(--midone-thumbnail-ground)';
      document.body.appendChild(resolved);
      const equal = getComputedStyle(node).backgroundColor === getComputedStyle(resolved).backgroundColor;
      resolved.remove();
      return equal;
    })).toBe(true);
    await appearance.click();
    await page.getByRole('menu', { name: 'المظهر' }).getByRole('menuitemradio', { name: /نهاري/ }).click();
    const views = page.getByRole('group', { name: 'طريقة عرض المواد' });
    await views.getByRole('button', { name: 'جدول التفاصيل' }).click();
    await expect(library).toHaveAttribute('data-media-view', 'details');
    await assertWorkspaceFits(page, '[data-midone-workspace="media"]');

    await page.goto('/roster');
    await expect(page.getByRole('combobox', { name: 'القسم', exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'القسم', exact: true }).selectOption('newsroom');
    await page.getByRole('region', { name: 'مناوبة مخصصة' }).getByRole('button', { name: 'إضافة مناوبة مخصصة' }).click();
    await assertWorkspaceFits(page, '[data-midone-workspace="roster"]');

    await page.goto('/episodes');
    await expect(page.getByRole('region', { name: 'قائمة الحلقات' })).toBeVisible();
    await assertWorkspaceFits(page, '[data-midone-workspace="episodes"]');

    await page.goto('/programmes-preparation');
    await assertWorkspaceFits(page, '[data-midone-workspace="preparation"]');
    const panels = page.getByRole('navigation', { name: 'أجزاء مساحة الإعداد' });
    await page.setViewportSize({ width: 320, height: 700 });
    for (const tab of await panels.getByRole('button').all()) {
      await expect(tab).toBeVisible();
      const box = await tab.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(43);
    }
    await panels.getByRole('button', { name: 'قائمة العمل' }).click();
    await expect(panels.getByRole('button', { name: 'قائمة العمل' })).toHaveAttribute('aria-pressed', 'true');
    expect(admin.errors).toEqual([]);
  } finally { await admin.close(); }
});

test('Midone personal duty and leave controls remain usable at phone width without network writes', async ({ browser }) => {
  const employee = await signIn(browser, 'journalist@akhbar.tv', { serviceWorkers: 'block', beforeNavigate: midone });
  try {
    const page = employee.page;
    await page.goto('/my-roster');
    await assertWorkspaceFits(page, '.midone-personal-roster');
    const leave = page.getByRole('region', { name: 'إجازاتي' });
    await leave.getByRole('button', { name: 'طلب إجازة', exact: true }).click();
    await leave.getByLabel('المدة').selectOption('partial');
    await assertWorkspaceFits(page, '.midone-leave-panel');
    await expect(leave.getByLabel('من الساعة')).toBeVisible();
    await leave.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(employee.errors).toEqual([]);
  } finally { await employee.close(); }
});
