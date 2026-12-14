import { expect, test, type Locator } from '@playwright/test';
import { signIn } from './helpers';

async function edge(control: Locator) {
  await expect(control).toBeVisible();
  return control.evaluate(node => {
    const { top, bottom, left, right, height } = node.getBoundingClientRect();
    return { top, bottom, left, right, height };
  });
}

for (const route of ['/requests', '/cards', '/media', '/trash/news']) {
  test(route + ' keeps date fields aligned with adjacent filters even for an invalid range', async ({ browser }, info) => {
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
    });
    try {
      await page.goto(route);
      if (route === '/cards') {
        await page.getByRole('tab', { name: /كل التكليفات/ }).click();
        await page.locator('#card-work-period').selectOption('CUSTOM');
      }
      if (route === '/media') await page.getByRole('button', { name: /الفلاتر والترتيب/ }).click();
      const from = page.getByLabel('من تاريخ', { exact: true });
      const to = page.getByLabel('إلى تاريخ', { exact: true });
      await expect(from).toBeVisible();
      const neighbor = route === '/requests' ? page.getByRole('button', { name: 'مسح فلاتر الطلبات' })
        : route === '/cards' ? page.locator('#card-work-period')
        : route === '/media' ? page.getByRole('combobox', { name: 'ترتيب المواد', exact: true })
        : page.getByRole('searchbox', { name: 'بحث في المحذوفات', exact: true });
      await page.evaluate(() => document.fonts.ready);
      for (const width of [1440, 820, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        if (width === 1440) {
          await from.fill('2030-01-01');
          await to.fill('2030-01-03');
        }
        await from.scrollIntoViewIfNeeded();
        const a = await edge(from);
        const b = await edge(to);
        const c = await edge(neighbor);
        if (process.env.QUEUE_LAYOUT_CAPTURE) {
          await page.screenshot({ path: info.outputPath(route.split('/')[1] + '-' + width + '.png'), animations: 'disabled' });
        }
        const context = route + ' ' + width;
        for (const field of [a, b, c]) {
          expect.soft(field.left, context).toBeGreaterThanOrEqual(0);
          expect.soft(field.right, context).toBeLessThanOrEqual(width);
          expect.soft(field.height, context).toBeGreaterThanOrEqual(44);
        }
        expect.soft(a.bottom <= b.top || a.left >= b.right, context).toBe(true);
        expect.soft(Math.min(a.right - a.left, b.right - b.left), context).toBeGreaterThanOrEqual(144);
        if (width >= 390) expect.soft(Math.abs(a.top - b.top), context).toBeLessThanOrEqual(1);
        if (width === 820 && route === '/media') {
          expect.soft(Math.abs(b.left - c.left), context).toBeLessThanOrEqual(1);
        }
        if (route === '/requests') {
          const urgent = await edge(page.getByLabel('العاجلة فقط').locator('..'));
          const late = await edge(page.getByLabel('المتأخرة فقط').locator('..'));
          expect.soft(Math.abs((urgent.right - urgent.left) - (late.right - late.left)), context).toBeLessThanOrEqual(1);
          if (width === 390) {
            expect.soft(Math.abs(c.left - b.left), context).toBeLessThanOrEqual(1);
            expect.soft(Math.abs(urgent.left - a.left), context).toBeLessThanOrEqual(1);
          }
        }
        if (width === 1440) {
          expect.soft(Math.abs(a.bottom - c.bottom), context).toBeLessThanOrEqual(1);
          await from.fill('2030-01-04');
          await expect(from).toHaveAttribute('aria-invalid', 'true');
          const offset = (await edge(from)).bottom - (await edge(neighbor)).bottom;
          expect.soft(Math.abs(offset), context + ' invalid').toBeLessThanOrEqual(1);
          await from.fill('2030-01-01');
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}
