import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('knowledge keeps lexical search by default, scopes local ranking to its workspace and explains fallback', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  page.setDefaultTimeout(9_000);
  const getSettings = async () => (await (await page.request.get('/api/v1/data')).json()).collections.settings[0];
  const original = await getSettings();
  async function configure(moduleAccess: typeof original.d.moduleAccess) {
    const row = await getSettings();
    const result = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{ c: 'settings', id: row.id, baseV: row.v, op: 'upsert', d: { ...row.d, moduleAccess } }] },
    });
    expect((await result.json()).results[0].ok).toBe(true);
  }
  const modes: (string | null)[] = [];
  try {
    await configure({ ...original.d.moduleAccess, aiWorkspace: { mode: 'everyone' } });
    await page.reload();
    await page.route('**/api/v1/studio/evidence?*', async route => {
      const mode = new URL(route.request().url()).searchParams.get('ranking');
      modes.push(mode);
      const response = await route.fetch();
      const body = await response.json();
      // Exercise the live source query and its ACLs. Simulate only the optional local scorer status.
      if (modes.length > 1) body.data.ranking = {
        requested: mode ?? 'lexical', applied: mode === 'semantic' ? 'semantic' : 'lexical',
      };
      await route.fulfill({ response, json: body });
    });
    await page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await dock.getByRole('button', { name: 'المعرفة', exact: true }).click();
    const panel = dock.getByRole('region', { name: 'البحث في الأدلة' });
    const order = panel.getByRole('combobox', { name: 'ترتيب أدلة الصفحة' });
    const search = panel.getByRole('button', { name: 'بحث', exact: true });
    await panel.getByLabel('ابحث في الأدلة').fill('المياه');
    await search.click();
    await expect(panel.getByText(/عُثر على|لا توجد نتائج/).first()).toBeVisible();
    await expect(order).toHaveCount(0);
    await search.click();
    await expect(order).toHaveValue('lexical');
    await order.selectOption('semantic');
    await search.click();
    await expect(panel.getByText(/رُتّبت مقتطفات الصفحة/)).toBeVisible();
    await order.selectOption('hybrid');
    await search.click();
    await expect(panel.getByText(/بقي الترتيب النصّي/)).toBeVisible();
    expect(modes).toEqual([null, null, 'semantic', 'hybrid']);
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await dock.locator('select').filter({ has: page.locator('option[value="programmes"]') }).selectOption('programmes');
    await expect(panel.getByLabel('ابحث في الأدلة')).toHaveValue('');
    await expect(order).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dock).toBeHidden();
  } finally {
    try { await configure(original.d.moduleAccess); } finally { await close(); }
  }
});
