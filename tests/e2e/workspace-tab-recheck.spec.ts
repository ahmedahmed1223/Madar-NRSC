import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('revalidation finishing before pointer-up must not move the pressed news tab', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 1100, height: 650 } });
  let release = () => {};
  const hold = new Promise<void>(resolve => { release = resolve; });
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const rows = collections.news.filter((row: { d: { title?: string; deletedAt?: string } }) => row.d.title && !row.d.deletedAt).slice(0, 5);
    const bar = page.getByRole('navigation', { name: 'تبويبات مساحة العمل' });
    const tab = (index: number) => bar.getByRole('button', { name: rows[index].d.title, exact: true });
    for (let i = 0; i < rows.length; i++) {
      await page.goto('/news/' + encodeURIComponent(rows[i].id));
      await expect(tab(i)).toHaveAttribute('aria-current', 'page');
    }
    await expect(page.locator('#news-headline-input')).toHaveValue(rows.at(-1).d.title);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // Hover scrolls to the target and waits for a stable, actionable tab before
    // trapping the recheck. The editor may still be acquiring its lock on load.
    await tab(0).focus();
    await tab(0).hover();
    await page.mouse.down();
    const recheck = page.waitForResponse(response => {
      if (!response.url().endsWith('/api/v1/data/references') || !response.ok()) return false;
      const body = response.request().postDataJSON();
      return body.collection === 'news' && body.projection === 'workspace-titles';
    });
    await page.route('**/api/v1/data/references', async route => {
      await hold;
      await route.continue();
    });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(bar.getByRole('button', { name: 'جارٍ التحقق من التبويب' })).toBeFocused();
    await expect(tab(0)).toHaveCount(0);
    release();
    const { titles, rows: fullRows } = await (await recheck).json();
    expect(fullRows).toBeUndefined();
    expect(titles).toHaveLength(rows.length);
    for (const row of rows) expect(titles).toContainEqual({ id: row.id, title: row.d.title });
    await expect(tab(0)).toBeFocused();
    await page.mouse.up();
    await expect(tab(0)).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('#news-headline-input')).toHaveValue(rows[0].d.title);
  } finally {
    release();
    await page.mouse.up();
    await close();
  }
});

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
      // Wait for the actual rundown and toolbar before measuring click coordinates.
      await expect(page.getByTestId('bulletin-rundown')).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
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
