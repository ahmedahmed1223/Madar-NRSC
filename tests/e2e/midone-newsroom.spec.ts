import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('Midone newsroom preserves dashboard tabs, live metric semantics, sortable and resizable lists, and touch filters', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.addInitScript(() => {
        try { localStorage.setItem('nrcs-ui-style', 'midone'); } catch { /* No storage on an initial blank document. */ }
      });
    },
  });
  const assertNoOverflow = async () => {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
  };
  try {
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
    const tabs = page.getByRole('tablist', { name: 'أقسام الرئيسية' });
    const work = tabs.getByRole('tab', { name: 'عملي الآن' });
    const air = tabs.getByRole('tab', { name: 'البث والنشرات اليوم' });
    await expect(work).toHaveAttribute('aria-selected', 'true');
    // The selected ink must equal the theme token after the existing 150ms color transition.
    await expect.poll(() => work.evaluate(node => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--midone-tab-text)';
      document.body.appendChild(probe);
      const matches = getComputedStyle(node).color === getComputedStyle(probe).color;
      probe.remove();
      return matches;
    })).toBe(true);
    const metrics = page.getByRole('region', { name: 'مؤشرات غرفة الأخبار اليوم' });
    await expect(metrics.getByRole('listitem')).toHaveCount(4);
    expect(await metrics.locator('ul').evaluate(node => parseFloat(getComputedStyle(node).columnGap))).toBeGreaterThan(1);
    expect(await metrics.getByRole('listitem').first().locator('.midone-dashboard-metric-cell').evaluate(node => getComputedStyle(node).boxShadow)).not.toBe('none');
    const workLayout = page.locator('.midone-dashboard-work-layout');
    // The wide Midone home is a real two-column workstation (personal work
    // beside its operational context), not just recolored flat cards.
    await expect(workLayout.locator('.midone-dashboard-work-context')).toBeVisible();
    expect(await workLayout.evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length)).toBe(2);
    expect(await metrics.locator('.midone-dashboard-metric-period svg').count()).toBe(4);
    const [personalRect, contextRect] = await Promise.all([
      workLayout.getByTestId('my-work').boundingBox(),
      workLayout.locator('.midone-dashboard-work-context').boundingBox(),
    ]);
    expect(personalRect && contextRect && personalRect.x > contextRect.x && Math.abs(personalRect.y - contextRect.y) < 3).toBe(true);
    await assertNoOverflow();
    await page.screenshot({ path: info.outputPath('midone-home-work.png') });

    // This is the read-only dashboard tab, not the on-air control surface.
    await work.press('ArrowLeft');
    await expect(air).toHaveAttribute('aria-selected', 'true');
    await expect(air).toBeFocused();
    await expect(page.getByRole('region', { name: 'نشرات اليوم', exact: true })).toBeVisible();
    await air.press('ArrowRight');
    await expect(work).toHaveAttribute('aria-selected', 'true');
    // The selected ink must equal the theme token after the existing 150ms color transition.
    await expect.poll(() => work.evaluate(node => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--midone-tab-text)';
      document.body.appendChild(probe);
      const matches = getComputedStyle(node).color === getComputedStyle(probe).color;
      probe.remove();
      return matches;
    })).toBe(true);
    await expect(page.getByTestId('my-work')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoOverflow();
    await expect(tabs).toBeVisible();
    await expect(metrics).toBeVisible();
    expect(await workLayout.evaluate(node => getComputedStyle(node).display)).not.toBe('grid');
    await page.screenshot({ path: info.outputPath('midone-home-mobile.png') });

    await page.setViewportSize({ width: 1920, height: 1080 });
    await openNav(page, 'الأخبار');
    const list = page.locator('[data-news-list]');
    await expect(list).toBeVisible();
    const flow = page.getByRole('tablist', { name: 'تصفية الأخبار حسب الحالة' });
    await expect(flow.getByRole('tab')).toHaveCount(9);
    expect(await flow.evaluate(node => getComputedStyle(node).display)).toBe('grid');
    expect(await flow.getByRole('tab', { selected: true }).evaluate(node => getComputedStyle(node).display)).toBe('grid');
    const search = page.getByRole('textbox', { name: 'البحث في الأخبار' }).or(page.getByRole('searchbox', { name: 'البحث في الأخبار' }));
    await expect(search).toBeVisible();
    await page.locator('button[aria-controls="news-advanced-filters"]').click();
    expect(await page.locator('#news-advanced-filters').evaluate(node => getComputedStyle(node).display)).toBe('grid');
    await page.locator('button[aria-controls="news-advanced-filters"]').click();
    const style = () => list.evaluate(node => getComputedStyle(node).borderCollapse);
    await expect.poll(style).toBe('separate');
    const titleHeader = list.getByRole('columnheader', { name: 'عنوان الخبر والموضوع', exact: true });
    const sort = titleHeader.getByRole('button');
    await sort.click();
    await expect(titleHeader).not.toHaveAttribute('aria-sort', 'none');
    const direction = await titleHeader.getAttribute('aria-sort');
    await sort.click();
    await expect(titleHeader).toHaveAttribute('aria-sort', direction === 'ascending' ? 'descending' : 'ascending');
    expect(await sort.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');

    // User-resized columns keep the original sizing protocol, rather than
    // inheriting boxed-row spacing that would desynchronise the measurement.
    const grip = titleHeader.getByRole('separator', { name: 'عرض عمود عنوان الخبر والموضوع' });
    await grip.press('ArrowLeft');
    await expect(list).toHaveAttribute('data-custom-widths', 'true');
    await expect.poll(style).toBe('collapse');
    await grip.press('Home');
    await expect(list).not.toHaveAttribute('data-custom-widths', 'true');
    await expect.poll(style).toBe('separate');

    const row = list.locator('tbody tr[data-news-id]').first();
    const checkbox = row.getByRole('checkbox');
    await checkbox.click();
    await expect(checkbox).toHaveAttribute('aria-checked', 'true');
    expect(await row.evaluate(node => getComputedStyle(node).backgroundColor)).toBe(await row.locator('td:last-child').evaluate(node => getComputedStyle(node).backgroundColor));
    await checkbox.click();
    await expect(checkbox).toHaveAttribute('aria-checked', 'false');
    await assertNoOverflow();
    await page.screenshot({ path: info.outputPath('midone-news-sort.png') });

    await page.setViewportSize({ width: 320, height: 844 });
    await page.locator('button[aria-controls="news-advanced-filters"]').click();
    const advanced = page.locator('#news-advanced-filters');
    await expect(advanced).toBeVisible();
    for (const name of ['من تاريخ:', 'إلى تاريخ:', 'الكاتب:']) {
      const control = advanced.getByLabel(name, { exact: true });
      await expect(control).toBeVisible();
      expect(await control.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return rect.left >= -1 && rect.right <= innerWidth + 1;
      })).toBe(true);
    }
    await assertNoOverflow();
    await advanced.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('midone-news-advanced-mobile.png') });
    await page.locator('button[aria-controls="news-advanced-filters"]').click();
    await row.getByTestId('news-preview-title').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await assertNoOverflow();
    expect(errors).toEqual([]);
  } finally { await close(); }
});
