import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('modern navigation tracks the current page and respects motion preferences', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1366, height: 768 } });
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await openNav(page, 'الأخبار');
    await expect(page.locator('[data-news-list]')).toBeVisible();
    for (const width of [1280, 1366]) {
      await page.setViewportSize({ width, height: 768 });
      const actions = page.locator('[data-news-list] .news-row-actions').first();
      await expect(actions).toBeVisible();
      await expect.poll(() => actions.evaluate(el => {
        const edge = el.closest('table')!.parentElement!.getBoundingClientRect().left;
        return [...el.querySelectorAll('button')].every(b => !b.offsetWidth || b.getBoundingClientRect().left >= edge - 1);
      })).toBe(true);
    }
    const mode = page.getByRole('group', { name: 'وضع قائمة سطح المكتب' });
    const appearance = page.getByRole('button', { name: /^المظهر:/ });
    const menu = page.getByRole('menu', { name: 'المظهر' });
    const marker = () => mode.evaluate(el => getComputedStyle(el, '::before').transform);
    await expect(page.locator('#workspace-navigation nav [aria-current="page"]')).toBeInViewport({ ratio: 1 });
    await expect.poll(marker).toMatch(/^matrix/);
    await mode.getByRole('button', { name: 'مبسّط' }).click();
    await expect.poll(marker).toBe('none');
    await mode.getByRole('button', { name: 'احترافي' }).click();
    await expect.poll(marker).toMatch(/^matrix/);

    await appearance.click();
    await expect(menu).toHaveCSS('animation-name', 'madar-open-menu');
    await menu.getByRole('menuitemradio', { name: 'الكلاسيكية' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'classic');
    await expect(menu).toHaveCSS('animation-name', 'none');
    await menu.getByRole('menuitemradio', { name: 'الحديثة' }).click();
    await page.keyboard.press('Escape');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await appearance.click();
    await expect(menu).toHaveCSS('animation-name', 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.keyboard.press('Escape');
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await page.getByRole('checkbox', { name: 'تقليل الحركة' }).check();
    await expect(page.locator('html')).toHaveClass(/reduce-motion/);
    await appearance.click();
    await expect(menu).toHaveCSS('animation-name', 'none');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('mobile actions follow the heading and the notes shortcut clears the list', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    for (const [route, label] of [['/', ''], ['/cards', 'التكليفات'], ['/requests', 'طلبات الأقسام']]) {
      if (label) await openNav(page, label);
      await expect.poll(() => new URL(page.url()).pathname).toBe(route);
      const heading = page.locator('#app-main .workspace-heading').first();
      await expect(heading).toBeVisible();
      const gap = await heading.evaluate(el => {
        const first = el.children[0];
        const last = first.lastElementChild || first;
        return el.children[1].getBoundingClientRect().top - last.getBoundingClientRect().bottom;
      });
      expect(gap, route).toBeLessThan(40);
    }
    await openNav(page, 'الأخبار');
    await expect(page.locator('[data-news-list]')).toBeVisible();
    const notes = page.getByRole('complementary', { name: 'ملصقاتي' }).getByRole('button', { name: /ملاحظاتي/ });
    for (const width of [320, 390, 767]) {
      await page.setViewportSize({ width, height: 720 });
      await expect(notes).toBeVisible();
      await expect.poll(() => notes.evaluate(button => {
        const nav = document.querySelector('.workspace-mobile-nav')!;
        const box = button.getBoundingClientRect();
        const header = button.closest('.workspace-topbar');
        return header && box.bottom <= header.getBoundingClientRect().bottom &&
          box.bottom < nav.getBoundingClientRect().top &&
          button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) &&
          [...nav.querySelectorAll('button')].every(item => {
            const r = item.getBoundingClientRect();
            return !r.width || item.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
          });
      })).toBe(true);
    }

    await page.setViewportSize({ width: 320, height: 720 });
    const mobileNav = page.getByRole('navigation', { name: 'التنقل السفلي السريع' });
    await expect(mobileNav.getByRole('button', { name: /المراسلات/ })).toBeVisible();
    await expect(mobileNav.getByText('رسائل', { exact: true })).toBeVisible();
    await page.locator('#news-list-search-input').fill('نتيجةغيرموجودةللتحقق');
    const clear = page.getByRole('button', { name: 'مسح البحث والفلاتر', exact: true });
    await expect(clear).toBeVisible();
    const header = page.locator('[data-news-list] thead tr');
    await expect.poll(() => header.evaluate(row => {
      const title = row.querySelector('th[aria-label="عنوان الخبر والموضوع"]')!.getBoundingClientRect();
      const actions = row.querySelector('th[aria-label="إجراءات"]')!.getBoundingClientRect();
      return title.left >= actions.right - 1 && title.width >= 160;
    })).toBe(true);
    await clear.click();
    await expect(page.locator('#news-list-search-input')).toHaveValue('');
    expect(errors).toEqual([]);
  } finally { await close(); }
});
