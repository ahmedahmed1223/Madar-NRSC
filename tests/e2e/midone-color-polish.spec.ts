import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('Midone defaults to editorial blue and retains four institution palettes with IBM typography and semantic contrast', async ({ browser }, info) => {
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
    const offsets = [0, 44, -85, 82];
    const readReport = () => page.evaluate(async () => {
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
      const label = tile.querySelector('.midone-dashboard-metric-name')!;
      const note = tile.querySelector('.midone-dashboard-metric-note')!;
      const value = tile.querySelector('.midone-dashboard-metric-value')!;
      return {
        rail: getComputedStyle(rail).backgroundColor + '|' + getComputedStyle(rail).backgroundImage,
        railAccent: getComputedStyle(active).backgroundColor,
        hue: Number(getComputedStyle(document.documentElement).getPropertyValue('--madar-signal-hue-offset').trim() || 0),
        activeContrast: contrast(active, active), tabContrast: contrast(tab, tab),
        noteContrast: contrast(note, tile), valueContrast: contrast(value, tile),
        labelSize: parseFloat(getComputedStyle(label).fontSize),
        font: getComputedStyle(label).fontFamily, mono: getComputedStyle(value).fontFamily,
        numerals: getComputedStyle(value).fontVariantNumeric,
        exception: !!exception && getComputedStyle(exception).borderColor !== getComputedStyle(tile).borderColor,
      };
    });
    const verifyReport = (report: Awaited<ReturnType<typeof readReport>>, mode: string, name: string) => {
      expect(report.activeContrast, `${mode}/${name} navigation`).toBeGreaterThanOrEqual(4.5);
      expect(report.tabContrast, `${mode}/${name} tab`).toBeGreaterThanOrEqual(4.5);
      expect(report.noteContrast, `${mode}/${name} note`).toBeGreaterThanOrEqual(4.5);
      expect(report.valueContrast, `${mode}/${name} metric value`).toBeGreaterThanOrEqual(4.5);
      expect(report.labelSize).toBeGreaterThanOrEqual(14);
      expect(report.font).toContain('IBM Plex Sans Arabic');
      expect(report.mono.split(',')[0]).toContain('IBM Plex Sans Arabic');
      expect(report.mono).toContain('IBM Plex Mono');
      expect(report.numerals).toContain('tabular-nums');
      expect(report.exception).toBe(true);
    };
    const paletteSelect = page.getByLabel('ألوان Midone', { exact: true });
    await expect(paletteSelect).toHaveValue('editorial');
    for (const mode of ['light', 'dark']) {
      await openNav(page, 'الإعدادات');
      await openSettingsSection(page, 'تفضيلات هذا الجهاز');
      await page.getByLabel('المظهر', { exact: true }).selectOption(mode);
      await paletteSelect.selectOption('editorial');
      await expect(html).toHaveAttribute('data-midone-palette', 'editorial');
      await openNav(page, 'الرئيسية');
      await expect(page.locator('.midone-dashboard-metric-cell')).not.toHaveCount(0);
      // The default remains editorial even for a petrol institution.
      await html.evaluate(root => root.setAttribute('data-color-palette', 'petrol'));
      const defaultReport = await readReport();
      expect(defaultReport.hue).toBe(44);
      verifyReport(defaultReport, mode, 'editorial-default');
      await page.screenshot({ path: info.outputPath(`midone-palette-${mode}-default.png`) });

      await openNav(page, 'الإعدادات');
      await openSettingsSection(page, 'تفضيلات هذا الجهاز');
      await paletteSelect.selectOption('organization');
      await expect(html).toHaveAttribute('data-midone-palette', 'organization');
      await openNav(page, 'الرئيسية');
      await expect(page.locator('.midone-dashboard-metric-cell')).not.toHaveCount(0);
      const railAccents = new Set<string>();
      for (const [index, palette] of palettes.entries()) {
        // Test the appearance stylesheet without mutating institution settings.
        await html.evaluate((root, value) => root.setAttribute('data-color-palette', value), palette);
        const report = await readReport();
        expect(report.hue).toBe(offsets[index]);
        railAccents.add(report.railAccent);
        if (palette === 'editorial') {
          expect(report.rail).toBe(defaultReport.rail);
          expect(report.railAccent).toBe(defaultReport.railAccent);
        }
        verifyReport(report, mode, palette);
        await page.screenshot({ path: info.outputPath(`midone-palette-${mode}-${palette}.png`) });
      }
      expect(railAccents.size).toBe(4);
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

test('Midone color preference is local, survives reload and leaves broadcast and original UI palettes unchanged', async ({ browser }) => {
  test.setTimeout(120_000);
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1366, height: 900 }, serviceWorkers: 'block',
  });
  try {
    const html = page.locator('html');
    const hue = () => html.evaluate(root => Number(getComputedStyle(root).getPropertyValue('--madar-signal-hue-offset').trim() || 0));
    const actualPalette = async () => {
      const response = await page.request.get('/api/v1/data');
      expect(response.ok()).toBe(true);
      return (await response.json()).collections.settings[0].d.colorPalette;
    };
    const stored = await actualPalette();
    const institutionalAttribute = await html.getAttribute('data-color-palette');
    const localPalette = await page.evaluate(() => localStorage.getItem('nrcs-color-palette'));
    const institutionalHue = await hue();
    const ui = page.getByLabel('نمط الواجهة', { exact: true });
    const palette = page.getByLabel('ألوان Midone', { exact: true });
    const preferences = async () => {
      await openNav(page, 'الإعدادات');
      await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    };
    await preferences();
    await expect(palette).toHaveCount(0);
    await ui.selectOption('midone');
    await expect(palette).toHaveValue('editorial');
    await expect.poll(hue).toBe(44);
    await palette.selectOption('organization');
    await expect(html).toHaveAttribute('data-midone-palette', 'organization');
    await expect.poll(hue).toBe(institutionalHue);
    await page.reload();
    await preferences();
    await expect(ui).toHaveValue('midone');
    await expect(palette).toHaveValue('organization');
    await expect.poll(hue).toBe(institutionalHue);
    await palette.selectOption('editorial');
    await expect.poll(hue).toBe(44);
    await page.reload();
    await preferences();
    await expect(palette).toHaveValue('editorial');
    await expect.poll(hue).toBe(44);

    for (const original of ['modern', 'classic']) {
      await ui.selectOption(original);
      await expect(html).toHaveAttribute('data-ui-style', original);
      await expect(palette).toHaveCount(0);
      await expect.poll(hue).toBe(institutionalHue);
    }
    await ui.selectOption('midone');
    await expect(palette).toHaveValue('editorial');
    await expect.poll(hue).toBe(44);

    // Read the real broadcast route without sending any on-air commands.
    await page.goto('/on-air');
    await expect(page.locator('#app-main')).toHaveAttribute('data-layout', 'broadcast');
    await expect(html).toHaveAttribute('data-ui-style', 'midone');
    await expect(html).toHaveClass(/\bdark\b/);
    await expect.poll(hue).toBe(institutionalHue);
    const broadcastAccent = await html.evaluate(root => getComputedStyle(root).getPropertyValue('--color-blue-600').trim());
    await preferences();
    // Compare the institutional palette at the same resolved day/night ramp.
    // Midone now explicitly renders the protected routes in dark without
    // changing the saved preference; Modern follows the user's preference.
    await page.getByLabel('المظهر', { exact: true }).selectOption('dark');
    await ui.selectOption('modern');
    await page.goto('/on-air');
    await expect(page.locator('#app-main')).toHaveAttribute('data-layout', 'broadcast');
    await expect(html).toHaveClass(/\bdark\b/);
    await expect.poll(hue).toBe(institutionalHue);
    expect(await html.evaluate(root => getComputedStyle(root).getPropertyValue('--color-blue-600').trim())).toBe(broadcastAccent);
    expect(await html.getAttribute('data-color-palette')).toBe(institutionalAttribute);
    expect(await page.evaluate(() => localStorage.getItem('nrcs-color-palette'))).toBe(localPalette);
    expect(await actualPalette()).toEqual(stored);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
