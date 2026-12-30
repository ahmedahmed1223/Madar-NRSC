import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('mobile section selection follows navigation and remains distinct in both themes', async ({ browser }, info) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 820 }, serviceWorkers: 'block' });
  try {
    const page = session.page;
    const bar = page.getByRole('navigation', { name: 'التنقل السفلي السريع' });
    const selected = bar.locator('button[aria-current]');
    await page.goto('/tasks');
    await expect(selected).toHaveText('المهام');
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 820 });
      for (const mode of ['light','dark']) {
        await page.evaluate(dark => document.documentElement.classList.toggle('dark',dark),mode==='dark');
        await expect(selected).toHaveCount(1);
        await expect.poll(() => selected.evaluate(button => {
          const style = getComputedStyle(button, '::before');
          return [style.height, Math.round(parseFloat(style.width)), getComputedStyle(button).backgroundColor !== 'rgba(0, 0, 0, 0)'];
        })).toEqual(['3px',24,true]);
        expect(await bar.evaluate(el => el.scrollWidth <= el.clientWidth &&
          [...el.querySelectorAll('button')].every(b => {
            const r = b.getBoundingClientRect();
            return r.width >= 44 && r.height >= 44 && b.contains(document.elementFromPoint(r.x + r.width/2, r.y+r.height/2));
          }))).toBe(true);
        await bar.screenshot({path: info.outputPath('bar-'+width+'-'+mode+'.png'),animations:'disabled'});
        await page.screenshot({path: info.outputPath('tabs-'+width+'-'+mode+'.png'),animations:'disabled'});
      }
      const home = bar.getByRole('button', {name:'عملي',exact:true});
      await home.click();
      await expect(selected).toHaveText('عملي');
      await bar.getByRole('button',{name:'المهام',exact:true}).click();
      await expect(selected).toHaveText('المهام');
    }
    await page.goto('/reports');
    await expect(selected).toHaveAttribute('aria-current','location');
    await expect(selected).toHaveText('المزيد');
    expect(session.errors).toEqual([]);
  } finally { await session.close(); }
});
