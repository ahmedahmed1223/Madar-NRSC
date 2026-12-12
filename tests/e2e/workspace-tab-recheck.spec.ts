import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const mode of ['allow', 'deny', 'focus only']) {
  test('rechecking a workspace tab during interaction · ' + mode, async ({ browser }) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
    let release = () => {};
    const hold = new Promise<void>(resolve => { release = resolve; });
    try {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      const program = collections.programs.find((row: { d: { name?: string } }) => row.d?.name);
      const bulletin = collections.bulletins.find((row: { d: { title?: string } }) => row.d?.title);
      const bar = page.getByRole('navigation', { name: 'تبويبات مساحة العمل' });
      const target = bar.getByRole('button', { name: program.d.name, exact: true });
      const destination = '/programs/' + encodeURIComponent(program.id);
      const origin = '/bulletins/' + encodeURIComponent(bulletin.id);
      await page.goto(destination);
      await expect(target).toHaveAttribute('aria-current', 'page');
      await page.goto(origin);
      await expect(bar.getByRole('button', { name: bulletin.d.title, exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(target).toBeVisible();

      let reads = 0;
      await page.route('**/api/v1/data/references', async route => {
        if (route.request().postDataJSON().ids.includes(program.id)) {
          reads++;
          await hold;
          if (mode === 'deny') return route.fulfill({ status: 403, json: { success: false } });
        }
        return route.continue();
      });
      await target.focus();
      if (mode !== 'focus only') {
        const box = (await target.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
      }
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect.poll(() => reads).toBe(1);
      await expect(target).toHaveCount(0);
      await expect(bar).not.toContainText(program.d.name);
      await expect(bar).not.toContainText(bulletin.d.title);
      const checking = bar.getByRole('button', { name: 'جارٍ التحقق من التبويب' });
      await expect(checking).toBeFocused();
      if (mode !== 'focus only') await page.mouse.up();
      await expect(page).toHaveURL(origin);
      expect(reads).toBe(1);
      release();
      if (mode === 'focus only') {
        await expect(target).toBeFocused();
        await expect(page).toHaveURL(origin);
        expect(reads).toBe(1);
      } else if (mode === 'allow') {
        await expect(page).toHaveURL(destination);
        await expect(target).toHaveAttribute('aria-current', 'page');
        expect(reads).toBeGreaterThanOrEqual(2);
      } else {
        await expect(bar.getByRole('button', { name: bulletin.d.title, exact: true })).toBeVisible();
        await expect(target).toHaveCount(0);
        await expect(bar).toBeFocused();
        await expect(page).toHaveURL(origin);
        expect(reads).toBe(1);
      }
    } finally {
      release();
      await page.mouse.up();
      await close();
    }
  });
}
