import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('Midone color polish preserves IBM typography, semantic contrast and four palette identities in both appearances', async ({ browser }, info) => {
  test.setTimeout(180_000);
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1366, height: 900 }, serviceWorkers: 'block',
  });
  try {
    const html = page.locator('html');
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await page.getByLabel('نمط الواجهة', { exact: true }).selectOption('midone');
    const palettes = ['petrol', 'editorial', 'olive', 'violet'];
    for (const mode of ['light', 'dark']) {
      await openNav(page, 'الإعدادات');
      await openSettingsSection(page, 'تفضيلات هذا الجهاز');
      await page.getByLabel('المظهر', { exact: true }).selectOption(mode);
      await openNav(page, 'الرئيسية');
      await expect(page.locator('.midone-dashboard-metric-cell')).not.toHaveCount(0);
      const railColors = new Set<string>();
      for (const palette of palettes) {
        // Exercise the actual appearance stylesheet in an isolated browser.
        // Organization palette persistence is covered by settings-controls.
        await html.evaluate((root, value) => root.setAttribute('data-color-palette', value), palette);
        const report = await page.evaluate(async () => {
          await document.fonts.ready;
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const ctx = canvas.getContext('2d')!;
          const luminance = (color: string) => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            const rgb = Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
            const [r, g, b] = rgb.map(v => v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const contrast = (text: Element, surface: Element) => {
            const values = [luminance(getComputedStyle(text).color), luminance(getComputedStyle(surface).backgroundColor)].sort((a, b) => b - a);
            return (values[0] + 0.05) / (values[1] + 0.05);
          };
          const rail = document.querySelector('#workspace-navigation')!;
          const active = rail.querySelector('.nav-item[aria-current="page"]')!;
          const tab = document.querySelector('.midone-dashboard-tabs [role="tab"][aria-selected="true"]')!;
          const tile = document.querySelector('.midone-dashboard-metric-cell')!;
          const exception = document.querySelector('.midone-dashboard-metric-cell:has(.midone-dashboard-metric-value.text-amber-700)')!;
          const label = tile.querySelector('.midone-dashboard-metric-label > span')!;
          const note = tile.querySelector('.midone-dashboard-metric-note')!;
          const value = tile.querySelector('.midone-dashboard-metric-value')!;
          return {
            rail: getComputedStyle(rail).backgroundColor,
            activeContrast: contrast(active, active), tabContrast: contrast(tab, tab),
            noteContrast: contrast(note, tile), valueContrast: contrast(value, tile),
            labelSize: parseFloat(getComputedStyle(label).fontSize),
            font: getComputedStyle(label).fontFamily, mono: getComputedStyle(value).fontFamily,
            exception: !!exception && getComputedStyle(exception).borderColor !== getComputedStyle(tile).borderColor,
          };
        });
        railColors.add(report.rail);
        expect(report.activeContrast, `${mode}/${palette} navigation`).toBeGreaterThanOrEqual(4.5);
        expect(report.tabContrast, `${mode}/${palette} tab`).toBeGreaterThanOrEqual(4.5);
        expect(report.noteContrast, `${mode}/${palette} note`).toBeGreaterThanOrEqual(4.5);
        expect(report.valueContrast, `${mode}/${palette} metric value`).toBeGreaterThanOrEqual(4.5);
        expect(report.labelSize).toBeGreaterThanOrEqual(14);
        expect(report.font).toContain('IBM Plex Sans Arabic');
        expect(report.mono).toContain('IBM Plex Mono');
        expect(report.exception).toBe(true);
        await page.screenshot({ path: info.outputPath(`midone-palette-${mode}-${palette}.png`) });
      }
      expect(railColors.size).toBe(4);
      await page.setViewportSize({ width: 390, height: 844 });
      const bottom = page.getByRole('navigation', { name: 'التنقل السفلي السريع' });
      await expect(bottom.locator('button[aria-current="page"]')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
      await page.screenshot({ path: info.outputPath(`midone-palette-${mode}-mobile.png`) });
      await page.setViewportSize({ width: 1366, height: 900 });
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});
