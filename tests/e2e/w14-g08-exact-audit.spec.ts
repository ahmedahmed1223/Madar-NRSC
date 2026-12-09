import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const viewports = [[390, 844], [768, 1024], [1280, 720], [1440, 900]] as const;
const configs = [
  { email: 'admin@akhbar.tv', paths: [['/tasks', 'operational', 'المهام'], ['/alerts', 'reading', 'تنبيهاتي'], ['/work-log', 'operational', 'سجل العمل'], ['/news/new', 'editorial', '']] },
  { email: 'trainee@akhbar.tv', paths: [['/tasks', 'operational', 'المهام'], ['/alerts', 'reading', 'تنبيهاتي'], ['/work-log', 'operational', 'سجل العمل']] },
];

test('W14 representative workspace roles: RTL/day/night across four devices', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const records: Record<string, unknown>[] = [];
  for (const person of configs.filter(person => !process.env.W14_ROLE || person.email.startsWith(process.env.W14_ROLE))) {
    const session = await signIn(browser, person.email, { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    try {
      const { page } = session;
      const area = page.locator('#app-main');
      for (const [path, layout, heading] of person.paths.filter(([path]) => !process.env.W14_PATH || path === process.env.W14_PATH)) {
        const themes = (['light', 'dark'] as const).filter(theme => !process.env.W14_THEME || process.env.W14_THEME === theme);
        await page.emulateMedia({ colorScheme: themes[0] });
        await page.goto(path);
        await expect(area).toHaveAttribute('data-layout', layout);
        await expect(area.locator('.workspace-loading')).toHaveCount(0);
        if (heading) await expect(area.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible();
        else await expect(area.locator('input, textarea').first()).toBeVisible();
        for (const colorScheme of themes) {
          await page.emulateMedia({ colorScheme });
          await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(colorScheme === 'dark');
          for (const [width, height] of viewports) {
            await page.setViewportSize({ width, height });
            const m = await area.evaluate(root => {
              const doc = document.documentElement, box = root.getBoundingClientRect();
              const controls = [...root.querySelectorAll('button,input,select,textarea,[role="tab"]')].flatMap(el => {
                const e = el as HTMLElement, r = e.getBoundingClientRect();
                if (!r.width || !r.height || getComputedStyle(e).visibility === 'hidden') return [];
                let clippedByScroll = false;
                for (let p = e.parentElement; p && p !== root; p = p.parentElement) {
                  const s = getComputedStyle(p);
                  if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 2) clippedByScroll = true;
                }
                return r.left >= -2 && r.right <= doc.clientWidth + 2 || clippedByScroll ? [] : [
                  (e.getAttribute('aria-label') || e.getAttribute('name') || e.textContent || e.tagName).trim().slice(0, 32) + ': ' + Math.round(r.left) + '–' + Math.round(r.right),
                ];
              });
              return { dir: getComputedStyle(root).direction, pageOverflow: Math.max(0, doc.scrollWidth - doc.clientWidth),
                mainOverflow: Math.ceil(Math.max(0, -box.left, box.right - doc.clientWidth, root.scrollWidth - root.clientWidth)), controls: controls.slice(0, 10) };
            });
            records.push({ email: person.email, path, width, height, colorScheme, ...m });
            console.log('W14 sample:', JSON.stringify(records.at(-1)));
            const key = [person.email, path, width, colorScheme].join(' ');
            expect.soft(m.dir, key).toBe('rtl');
            expect.soft(m.pageOverflow, key).toBeLessThanOrEqual(2);
            expect.soft(m.mainOverflow, key).toBeLessThanOrEqual(2);
            expect.soft(m.controls, key).toEqual([]);
            if (m.pageOverflow > 2 || m.mainOverflow > 2 || m.controls.length) {
              await page.screenshot({ path: testInfo.outputPath(person.email.split('@')[0] + '-' + path.replaceAll('/', '-') + '-' + colorScheme + '-' + width + '.png'), animations: 'disabled' });
            }
          }
        }
      }
      expect.soft(session.errors, person.email).toEqual([]);
    } finally { await session.close().catch(() => undefined); }
  }
  await testInfo.attach('W14 metrics', { body: JSON.stringify(records, null, 2), contentType: 'application/json' });
  console.log('W14 metrics:', JSON.stringify(records));
});

test('G08 representative direct routes separate an authorized newsroom from technical and viewer screens', async ({ browser }) => {
  test.setTimeout(70_000);
  const denial = /هذه (الصفحة ليست ضمن صفحات دورك|الوحدة غير متاحة لهذا الحساب)/;
  for (const [email, paths] of [
    ['editor@akhbar.tv', [['/news/new', 'editorial'], ['/alerts', 'reading']]],
    ['crew@akhbar.tv', [['/news/new', 'denied'], ['/news', 'denied'], ['/programs', 'operational']]],
    ['trainee@akhbar.tv', [['/settings', 'denied'], ['/alerts', 'reading']]],
  ] as const) {
    const session = await signIn(browser, email, { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    try {
      const { page } = session;
      for (const [path, expected] of paths) {
        await page.goto(path);
        const main = page.locator('#app-main');
        await expect(main.locator('.workspace-loading')).toHaveCount(0);
        if (expected === 'denied') {
          await expect(main.getByRole('heading', { name: denial })).toBeVisible();
          await expect(main.getByRole('textbox')).toHaveCount(0);
        } else {
          await expect(main).toHaveAttribute('data-layout', expected);
          await expect(main.getByRole('heading', { name: denial })).toHaveCount(0);
        }
        console.log('G08', email, path, expected);
      }
      expect(session.errors).toEqual([]);
    } finally { await session.close(); }
  }
});
