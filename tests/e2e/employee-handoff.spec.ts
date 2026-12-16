import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('returning after three personal reminders shows exactly one digest on this device', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [1, 2, 3].map(i => ({
        c: 'personalTasks', id: 'missed-' + i, op: 'upsert', d: { title: 'موعد ' + i, notes: '', completed: false,
          dueAt: null, reminderAt: new Date(Date.now() - 60000 * i).toISOString() },
      })) },
    });
    expect((await response.json()).results.every((row: {ok: boolean}) => row.ok)).toBe(true);
    await page.context().setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await page.context().setOffline(false);
    await page.goto('/personal-tasks');
    const digest = page.getByRole('complementary', { name: 'التذكيرات الفائتة' });
    await expect(digest.getByRole('listitem')).toHaveCount(3);
    await page.reload();
    await expect(page.getByRole('button', { name: 'مهمة شخصية جديدة' })).toBeVisible();
    await expect(digest).toHaveCount(0);
  } finally { await page.context().setOffline(false); await close(); }
});

test('five programme switches retain two drafts, a pinned bulletin and its reading position among eight tabs', async ({ browser }) => {
  const owner = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 1280, height: 620 } });
  const { page } = owner;
  page.setDefaultTimeout(9000);
  try {
    const data = (await (await page.request.get('/api/v1/data')).json()).collections;
    const records: { path: string; title: string }[] = [];
    const add = (key: string, count: number) => {
      for (const row of data[key]) {
        const title = row.d.title || row.d.name;
        if (!title || row.d.deletedAt || records.some(record => record.title === title)) continue;
        records.push({ path: '/' + key + '/' + encodeURIComponent(row.id), title });
        if (--count === 0) break;
      }
    };
    add('programs', 1);
    add('bulletins', 1);
    add('episodes', 1);
    add('news', 5);
    expect(records).toHaveLength(8);
    const bar = page.getByRole('navigation', { name: 'تبويبات مساحة العمل' });
    const tab = (index: number) => bar.getByRole('button', { name: records[index].title, exact: true });
    for (let i = 0; i < records.length; i++) {
      await page.goto(records[i].path);
      await expect(tab(i)).toHaveAttribute('aria-current', 'page');
    }
    const title = page.locator('#news-headline-input');
    for (const i of [3, 4]) {
      await tab(i).click();
      await expect(title).toHaveValue(records[i].title);
      await expect(title).toBeEditable();
      await title.fill('مسودة تدريب ' + i);
      await expect(bar.getByTitle('مسودة محلية')).toHaveCount(i - 2);
    }
    for (let i = 0; i < 5; i++) {
      await tab(0).click();
      await expect(tab(0)).toHaveAttribute('aria-current', 'page');
      await tab(3 + i % 2).click();
      await expect(title).toBeVisible();
      await expect(bar.getByTitle('مسودة محلية')).toHaveCount(2);
    }
    await tab(1).click();
    await expect(tab(1)).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { name: records[1].title, exact: true })).toBeVisible();
    const scroll = page.locator('.app-scroll').filter({ has: page.locator('main') }).first();
    await expect.poll(() => scroll.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(80);
    // Resolve the programme again after permission refresh. Focus may move
    // the page, so establish the reading position after focus settles.
    await expect(async () => {
      await tab(0).focus({timeout: 1500});
      await expect(tab(0)).toBeFocused({timeout: 1500});
    }).toPass({timeout: 9000});
    await scroll.evaluate(node => { node.scrollTop = 75; });
    await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBe(75);
    await tab(0).press('Enter');
    await expect(tab(0)).toHaveAttribute('aria-current', 'page');
    await bar.getByRole('button', { name: 'تخصيص مساحة العمل' }).click();
    const layout = page.getByRole('dialog', { name: 'تخصيص مساحة العمل' });
    await layout.getByRole('button', { name: 'تجميع تبويبات الأخبار والنشرات والبرامج' }).click();
    await layout.getByRole('button', { name: 'تثبيت ' + records[1].title, exact: true }).click();
    await layout.getByRole('button', { name: 'إغلاق التبويبات المحفوظة (5)' }).click();
    await expect(bar.getByTitle('مسودة محلية')).toHaveCount(2);
    await expect(tab(0)).toHaveCount(0);
    await tab(1).click();
    await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBe(75);
  } finally { await owner.close(); }
});
