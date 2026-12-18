import { expect, test, type Locator } from '@playwright/test';
import { signIn } from './helpers';

async function measure(control: Locator) {
  return control.evaluate(element => {
    const outer = element.getBoundingClientRect();
    const inner = element.querySelector('svg')!.getBoundingClientRect();
    return {
      size: Math.min(outer.width, outer.height),
      square: Math.abs(outer.width - outer.height),
      x: Math.abs((outer.left + outer.right - inner.left - inner.right) / 2),
      y: Math.abs((outer.top + outer.bottom - inner.top - inner.bottom) / 2),
    };
  });
}

test('compact trash links keep a square centered icon, including when toolbar actions wrap', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [path, label] of [['/news', 'محذوفات الأخبار'], ['/tasks', 'محذوفات مهام العمل'], ['/bulletins', 'محذوفات النشرات'], ['/bookings', 'محذوفات حجز الموارد']]) {
        await page.goto(path);
        const trash = page.getByRole('link', { name: label, exact: true });
        await expect(trash).toBeVisible();
        await expect(trash).toHaveAttribute('href', '/trash' + path);
        const ordinary = await measure(trash);
        expect(ordinary.size).toBeGreaterThanOrEqual(width < 640 ? 44 : 36);
        for (const value of [ordinary.square, ordinary.x, ordinary.y]) expect(value).toBeLessThanOrEqual(0.5);

        if (path === '/news') {
          // Simulate taller sibling actions/font zoom in the existing toolbar row.
          await trash.evaluate(element => {
            const row = element.parentElement!;
            row.style.display = 'flex';
            row.style.alignItems = 'stretch';
            row.style.minHeight = '84px';
            row.style.flexWrap = 'nowrap';
          });
          const stretched = await measure(trash);
          for (const value of [stretched.square, stretched.x, stretched.y]) expect(value).toBeLessThanOrEqual(0.5);
        }
      }
      const bell = page.getByTitle('الإشعارات التحريرية', { exact: true });
      const sibling = await measure(bell);
      expect(sibling.x).toBeLessThanOrEqual(0.5);
      expect(sibling.y).toBeLessThanOrEqual(0.5);
    }
  } finally { await close(); }
});
