import { visitScreen } from './ux-navigation';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { GRAPHICS_ROUTES, NAV_SECTIONS, STAFF_NAV } from '../../src/shared/navigation';
import { writeFileSync } from 'node:fs';

// Enable the full evidence run only in an isolated demo. The regular suite
// retains the narrowest and laptop cases without duplicating hundreds of views.
const complete = process.env.MADAR_UX_SWEEP === 'full';
const screens = complete ? [...new Set([
  '', 'messages', 'announcements', 'alerts', 'help/academy', 'personal-notes',
  ...Object.values(NAV_SECTIONS).flatMap(section => section.items),
  'news/new', 'settings/ai', 'settings/cg', 'settings/bulletins', 'users/sessions',
  ...GRAPHICS_ROUTES, STAFF_NAV, 'settings/monitor',
])] : ['messages', 'help/academy'];

test('RTL workspace routes retain their viewport and usable main region', async ({ browser }, info) => {
  test.setTimeout(complete ? 1200000 : 60000);
  const session = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', locale: 'ar', timezoneId: 'Asia/Gaza',
    beforeNavigate: async page => {
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        return ['localhost', '127.0.0.1'].includes(url.hostname) ? route.continue() : route.abort();
      });
    },
  });
  const { page } = session;
  const matrix = [];
  try {
    const start = complete && process.env.MADAR_UX_FROM ? screens.indexOf(process.env.MADAR_UX_FROM) : 0;
    expect(start).toBeGreaterThanOrEqual(0);
    for (const route of screens.slice(start)) {
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        await visitScreen(page, '/' + route);
        const main = page.locator(route === 'wallboard' ? 'main.theme-fixed' : '#app-main');
        await expect(main).toBeVisible();
        await expect(main.locator('.workspace-loading')).toHaveCount(0);
        await expect(main).not.toContainText('تعذّر عرض هذه الصفحة');
        await page.evaluate(() => document.fonts.ready.then(() => true));
        for (const width of complete ? [320,390,768,1024,1280,1366,1440,1920] : [320,1366]) {
          const height = width === 320 ? 700 : width === 390 ? 844 : width === 768 ? 1024 : width <= 1366 ? 768 : 960;
          await page.setViewportSize({ width, height });
          const view = await main.evaluate(async root => {
            await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            const doc = document.documentElement;
            const rect = root.getBoundingClientRect();
            const controls = [...root.querySelectorAll('button, input:not([type=hidden]), select, textarea, a[href]')].filter(el => {
              const box = el.getBoundingClientRect();
              return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden';
            });
            return {
              path: location.pathname, scheme: doc.classList.contains('dark') ? 'dark' : 'light',
              rtl: getComputedStyle(root).direction === 'rtl', heading: root.querySelector('h1,h2')?.textContent?.trim().slice(0,60),
              overflow: Math.ceil(Math.max(0, -rect.left, rect.right-doc.clientWidth, doc.scrollWidth-doc.clientWidth, root.scrollWidth-root.clientWidth)),
              controls: controls.length,
              small: controls.filter(el => {
                const box = el.getBoundingClientRect();
                return Math.min(box.width,box.height) < 24;
              }).length,
            };
          });
          matrix.push({ route, theme, width, height, ...view });
          if (complete && (width === 320 || width === 1366 || view.overflow > 2 ||
              (['','messages','announcements','alerts','help/academy','personal-notes'].includes(route) && [390,768,1024,1920].includes(width)))) {
            await page.screenshot({ path: info.outputPath((route.replaceAll('/','-') || 'home') + '-' + theme + '-' + width + '.png'), animations: 'disabled' });
          }
        }
        if (complete) writeFileSync(info.outputPath('matrix.json'), JSON.stringify(matrix));
      }
    }
    expect(session.errors).toEqual([]);
    expect(matrix.filter(v => v.overflow > 2 || !v.rtl || v.theme !== v.scheme)).toEqual([]);
  } finally { await session.close(); }
});
