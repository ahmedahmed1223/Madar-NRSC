import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const groups = [
  ['', 'wires', 'news', 'breaking', 'monitor-room', 'bulletins', 'stories', 'diary', 'programs', 'episodes', 'calendar', 'guests', 'on-air', 'studio-screen'],
  ['media', 'cards', 'requests', 'tasks', 'bookings', 'roster', 'my-roster', 'workload', 'reports', 'work-focus', 'media-archive', 'media-projects', 'work-calendar', 'work-log', 'work-log-reports'],
  ['announcements', 'audit', 'users', 'settings', 'help', 'whats-new', 'alerts', 'messages', 'personal-notes', 'personal-tasks', 'news-preparation', 'programmes-preparation', 'media-storage', 'work-log-settings', 'guide', 'trash'],
];

for (const [index, routes] of groups.entries()) test(`Midone visual route sweep ${index + 1} — desktop, tablet, phone`, async ({ browser }, info) => {
  test.setTimeout(240_000);
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1366, height: 900 }, serviceWorkers: 'block',
    beforeNavigate: async tab => {
      await tab.addInitScript(() => {
        localStorage.setItem('nrcs-ui-style', 'midone');
        localStorage.setItem('nrcs-theme', 'light');
      });
    },
  });
  const findings: string[] = [];
  const captures = new Set(['', 'news', 'bulletins', 'media', 'roster', 'episodes', 'settings', 'news-preparation', 'programmes-preparation', 'work-log', 'users', 'on-air']);
  try {
    for (const route of routes) {
      await page.setViewportSize({ width: 1366, height: 900 });
      await page.goto('/' + route);
      await expect(page.locator('#app-main')).toBeVisible();
      await expect(page.locator('.workspace-loading')).toHaveCount(0);
      await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
      if (captures.has(route)) await page.screenshot({ path: info.outputPath((route || 'dashboard') + '-wide.png') });
      for (const width of [1366, 768, 390]) {
        await page.setViewportSize({ width, height: 900 });
        const delta = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (delta > 2) findings.push(`${route || '/'} at ${width}px: ${delta}px horizontal overflow`);
        if (width === 390 && captures.has(route)) await page.screenshot({ path: info.outputPath((route || 'dashboard') + '-phone.png') });
      }
    }
    console.log('Midone sweep:', routes.length, 'routes × 3 viewports', findings);
    expect(findings, 'Unexpected document overflow by route').toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
