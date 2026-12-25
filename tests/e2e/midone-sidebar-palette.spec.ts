import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const palettes = ['editorial', 'petrol', 'olive', 'violet'] as const;

async function inspectRail(page: Page) {
  return page.evaluate(() => {
    const rail = document.querySelector<HTMLElement>('#workspace-navigation')!;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    const rgba = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = 'rgba(0, 0, 0, 0)';
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data).map(channel => channel / 255);
    };
    const luminance = (color: string) => {
      const rgb = rgba(color).slice(0, 3).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    };
    const background = (element: Element): string => {
      const paint = getComputedStyle(element).backgroundColor;
      if (rgba(paint)[3] < 0.99 && element.parentElement && element !== rail) return background(element.parentElement);
      return paint;
    };
    const colorContrast = (foreground: string, surface: string) => {
      const colors = [luminance(foreground), luminance(surface)].sort((a, b) => b - a);
      return (colors[0] + .05) / (colors[1] + .05);
    };
    const contrast = (text: Element, surface?: string) => colorContrast(getComputedStyle(text).color, surface ?? background(text));
    const samples: [string, Element | null, string?][] = [];
    const active = rail.querySelector('.nav-item[aria-current="page"]')!;
    const inactive = rail.querySelector('.nav-item:not([aria-current])')!;
    const control = rail.querySelector('.workspace-nav-mode')!;
    samples.push(
      ['active', active], ['active icon', active.querySelector('svg')],
      ['inactive', inactive], ['inactive icon', inactive.querySelector('svg')],
      ['brand', rail.querySelector('.midone-rail-brand span:first-child')],
      ['brand subtitle', rail.querySelector('.midone-rail-brand span:last-child')],
      ['assistant', rail.querySelector('.midone-rail-assistant')],
      ['group', rail.querySelector('.midone-rail-section > button')],
      ['group caption', rail.querySelector('.midone-rail-section [id^="nav-section-"] p')],
      ['footer', rail.querySelector('.midone-rail-footer > div:last-child')],
      ['connection', rail.querySelector('.midone-rail-footer > div:first-child > span:last-child')],
      ['mode active', control.querySelector('button[aria-pressed=true]'), getComputedStyle(control, '::before').backgroundColor],
      ['mode inactive', control.querySelector('button[aria-pressed=false]')],
    );
    const railStyle = getComputedStyle(rail);
    const backgroundColor = railStyle.backgroundColor;
    const hoverColor = railStyle.getPropertyValue('--shell-hover').trim();
    const focusColor = railStyle.getPropertyValue('--shell-focus').trim();
    return {
      railColor: backgroundColor + '|' + getComputedStyle(rail).backgroundImage,
      railAlpha: rgba(backgroundColor)[3],
      railLuminance: luminance(backgroundColor),
      hoverTextContrast: contrast(inactive, hoverColor),
      focusContrast: Math.min(colorContrast(focusColor, backgroundColor), colorContrast(focusColor, background(active)), colorContrast(focusColor, hoverColor)),
      railChroma: Math.max(...rgba(backgroundColor).slice(0, 3)) - Math.min(...rgba(backgroundColor).slice(0, 3)),
      railBorderLuminance: luminance(getComputedStyle(rail).borderColor),
      activeLuminance: luminance(background(active)),
      activeBorder: getComputedStyle(active).borderColor,
      activeBackground: background(active),
      font: getComputedStyle(inactive).fontFamily,
      fontSize: parseFloat(getComputedStyle(inactive).fontSize),
      navHeight: inactive.getBoundingClientRect().height,
      groupHeight: rail.querySelector('.midone-rail-section > button')!.getBoundingClientRect().height,
      groupGap: getComputedStyle(rail.querySelector('.midone-rail-section')!).marginBlockStart,
      contrasts: samples.filter((sample): sample is [string, Element, string?] => !!sample[1]).map(([name, element, surface]) => [name, contrast(element, surface)] as const),
    };
  });
}

for (const mode of ['light', 'dark'] as const) {
  test(`Midone sidebar ${mode}: palette contrast, mobile drawer and existing navigation controls`, async ({ browser }, info) => {
    test.setTimeout(120_000);
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
      beforeNavigate: async page => { await page.addInitScript(mode => {
        localStorage.setItem('nrcs-ui-style', 'midone');
        localStorage.setItem('nrcs-midone-palette', 'organization');
        localStorage.setItem('nrcs-theme', mode);
      }, mode); },
    });
    try {
      await page.goto('/');
      const html = page.locator('html');
      await expect(html).toHaveAttribute('data-ui-style', 'midone');
      if (mode === 'dark') await expect(html).toHaveClass(/dark/);
      else await expect(html).not.toHaveClass(/dark/);
      const rail = page.locator('#workspace-navigation');
      const reports: { width: number; palette: string; snapshot: Awaited<ReturnType<typeof inspectRail>> }[] = [];
      for (const width of [1440, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        if (width < 1024) {
          await page.getByRole('button', { name: 'فتح القائمة الرئيسية', exact: true }).click();
          await expect(rail).toHaveAttribute('aria-modal', 'true');
        }
        await expect(rail.getByRole('button', { name: 'احترافي', exact: true })).toBeVisible();
        await rail.getByRole('button', { name: 'احترافي', exact: true }).click();
        const workGroup = rail.locator('[data-nav-section=work]');
        const workHeader = workGroup.locator('button[aria-expanded]');
        if (width === 1440) {
          await expect(workHeader).toBeVisible();
          await expect(workHeader.locator('.midone-work-group-icon')).toBeVisible();
          if (await workHeader.getAttribute('aria-expanded') === 'false') await workHeader.click();
          await expect(workHeader).toHaveAttribute('aria-expanded', 'true');
          await expect(workGroup.getByText('المتابعة والتخطيط', { exact: true })).toBeVisible();
          await workHeader.click();
          await expect(workHeader).toHaveAttribute('aria-expanded', 'false');
          await expect(workGroup.getByText('المتابعة والتخطيط', { exact: true })).toHaveCount(0);
          await workHeader.click();
          await expect(workHeader).toHaveAttribute('aria-expanded', 'true');
        }
        const states = new Set<string>();
        for (const palette of palettes) {
          await html.evaluate((node, value) => node.setAttribute('data-color-palette', value), palette);
          await expect(rail.locator('.nav-item[aria-current=page]')).toBeVisible();
          const snapshot = await inspectRail(page);
          states.add(snapshot.activeBackground);
          reports.push({ width, palette, snapshot });
          console.log(JSON.stringify({ mode, width, palette, snapshot }));
          if (width === 1440 || palette === 'editorial') await page.screenshot({ path: info.outputPath(`sidebar-${mode}-${palette}-${width}.png`) });
        }
        expect(states.size).toBe(4);
        if (width < 1024) {
          await rail.getByRole('button', { name: 'إغلاق القائمة', exact: true }).click();
          await expect(rail).toHaveAttribute('aria-hidden', 'true');
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await rail.getByRole('button', { name: 'طي القائمة', exact: true }).click();
      await expect(rail).toHaveAttribute('data-collapsed', 'true');
      await rail.getByRole('button', { name: 'توسيع القائمة', exact: true }).click();
      await expect(rail).toHaveAttribute('data-collapsed', 'false');
      await rail.getByRole('button', { name: 'مبسّط', exact: true }).click();
      await rail.getByRole('button', { name: 'تخصيص القائمة المبسّطة', exact: true }).click();
      await expect(rail.getByRole('heading', { name: 'تخصيص القائمة المبسّطة' })).toBeVisible();
      await expect(rail.getByRole('button', { name: 'حفظ الترتيب' })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`sidebar-${mode}-simple-menu.png`) });
      await rail.getByRole('button', { name: 'إلغاء', exact: true }).click();
      await rail.getByRole('button', { name: 'احترافي', exact: true }).click();

      // Assert the actual computed backdrop and every meaningful text/control
      // instead of relying on a single static swatch or on screenshot appearance.
      for (const { width, palette, snapshot } of reports) {
        const cell = `${mode}/${palette}/${width}`;
        expect(snapshot.railAlpha, cell).toBeGreaterThan(.99);
        if (mode === 'light') {
          expect(snapshot.railLuminance, cell).toBeGreaterThan(.96);
          expect(snapshot.railBorderLuminance, cell).toBeLessThan(.75);
          expect(snapshot.activeLuminance, cell).toBeLessThan(.90);
        }
        else {
          expect(snapshot.railLuminance, cell).toBeGreaterThan(.003);
          expect(snapshot.railLuminance, cell).toBeLessThan(.012);
          expect(snapshot.railChroma, cell).toBeLessThanOrEqual(12 / 255);
        }
        expect(snapshot.activeBackground, cell).not.toBe(snapshot.railColor.split('|')[0]);
        expect(snapshot.hoverTextContrast, `${cell} hovered label`).toBeGreaterThanOrEqual(4.5);
        expect(snapshot.focusContrast, `${cell} focus ring`).toBeGreaterThanOrEqual(3);
        expect(snapshot.font, cell).toContain('IBM Plex Sans Arabic');
        expect(snapshot.fontSize, cell).toBeGreaterThanOrEqual(14);
        expect(snapshot.navHeight, cell).toBeGreaterThanOrEqual(width < 1024 ? 44 : 36);
        expect(snapshot.groupHeight, cell).toBeGreaterThanOrEqual(width < 1024 ? 44 : 36);
        for (const [name, ratio] of snapshot.contrasts) expect(ratio, `${cell} ${name}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    } finally { await close(); }
  });
}
