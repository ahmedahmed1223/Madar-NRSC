import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { signIn } from './helpers';
import { visitScreen } from './ux-navigation';

// A small input can have a large clickable label. Check spacing and effective
// targets rather than treating the raw element count as a WCAG finding.
const screens = process.env.MADAR_UX_SWEEP === 'full' ? [
  'alerts', 'help/academy', 'personal-tasks', 'requests', 'news', 'breaking', 'diary',
  'programs', 'guests', 'on-air', 'studio-screen', 'workload', 'roster', 'help',
  'guide', 'news/new', 'settings/ai', 'settings/cg', 'users/sessions',
] : ['alerts', 'help/academy'];

test('narrow RTL pages provide space around compact controls', async ({ browser }) => {
  test.setTimeout(180_000);
  const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 320, height: 700 }, bypassCSP: true, serviceWorkers: 'block',
  });
  try {
    for (const name of screens) {
      await visitScreen(page, '/' + name);
      await expect(page.locator('#app-main')).toBeVisible();
      await page.waitForLoadState('networkidle');
      await page.addScriptTag({ content: axe });
      const issues = await page.evaluate(async () => {
        const { violations } = await (window as Window & { axe?: typeof import('axe-core') }).axe!.run(document, {
          runOnly: { type: 'rule', values: ['target-size'] },
        });
        return violations.flatMap(v => v.nodes.map(n => n.target));
      });
      expect.soft(issues, name).toEqual([]);
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});
