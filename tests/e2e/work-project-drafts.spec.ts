import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const projects = '**/api/v1/work-projects**';
const title = 'مسودة التغطية المحلية';
const name = (page: Page) => page.getByLabel('الاسم', { exact: true });
const create = (page: Page) => page.getByRole('button', { name: 'مشروع جديد', exact: true });
const save = (page: Page) => page.getByRole('button', { name: 'حفظ', exact: true });
const focus = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event('focus')); });

async function startDraft(page: Page) {
  await page.goto('/work-projects');
  await create(page).click();
  await name(page).fill(title);
  await page.getByRole('textbox', { name: 'الهدف', exact: true }).fill('توزيع المهام');
}

test('a failed focus refresh hides a new project until revalidated and preserves the unsaved draft', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 320, height: 610 } });
  try {
    await startDraft(page);
    const writes: string[] = [];
    page.on('request', request => {
      if (request.url().includes('/api/v1/work-projects') && request.method() !== 'GET') writes.push(request.method());
    });
    await page.route(projects, route => route.fulfill({ status: 503, json: { error: 'تعذّر التحديث مؤقتًا' } }));
    await focus(page);
    await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
    await expect(save(page)).toHaveCount(0);
    await page.unroute(projects);
    await focus(page);
    await expect(name(page)).toHaveValue(title);
    await expect(page.getByRole('textbox', { name: 'الهدف', exact: true })).toHaveValue('توزيع المهام');
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
    await expect(save(page)).toBeEnabled();
    expect(writes).toEqual([]);
  } finally { await close(); }
});

test('a rejected or mismatched refresh discards the draft even if access later returns', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await startDraft(page);
    for (const denial of ['forbidden', 'readOnly', 'database', 'account', 'station']) {
      await name(page).fill(title);
      await page.route(projects, async route => {
        if (denial === 'forbidden') return route.fulfill({ status: 403, json: { error: 'سُحب التفويض' } });
        const response = await route.fetch();
        const json = await response.json();
        if (denial === 'readOnly') json.canCreate = false;
        if (denial === 'database') json.scope.dbId = 'other-db';
        if (denial === 'account') json.scope.userId = 'other-user';
        if (denial === 'station') json.stations = [];
        await route.fulfill({ response, json });
      });
      await focus(page);
      await expect(name(page)).toHaveCount(0);
      if (denial !== 'station') await expect(create(page)).toHaveCount(0);
      await page.unroute(projects);
      await focus(page);
      await create(page).click();
      await expect(name(page)).toHaveValue('');
    }
  } finally { await close(); }
});

test('offline editing keeps the draft in memory, then a read-only detail response revokes it', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 768, height: 900 } });
  try {
    await startDraft(page);
    await save(page).click();
    const edit = page.getByRole('button', { name: 'إعدادات المشروع', exact: true });
    await edit.click();
    const modified = title + ' بعد التعديل';
    await name(page).fill(modified);
    await page.context().setOffline(true);
    await expect(save(page)).toHaveCount(0);
    await page.context().setOffline(false);
    await expect(name(page)).toHaveValue(modified);
    await page.route(projects, route => route.abort('internetdisconnected'));
    await focus(page);
    await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
    await expect(save(page)).toHaveCount(0);
    await page.unroute(projects);
    await page.getByRole('main').getByRole('button', { name: 'تحديث', exact: true }).click();
    await expect(name(page)).toHaveValue(modified);
    await page.route(projects, async route => {
      const response = await route.fetch();
      const json = await response.json();
      if (json.project) json.project.canManage = false;
      await route.fulfill({ response, json });
    });
    await focus(page);
    await expect(name(page)).toHaveCount(0);
    await expect(edit).toHaveCount(0);
    await page.unroute(projects);
    await focus(page);
    await edit.click();
    await expect(name(page)).toHaveValue(title);
  } finally {
    await page.context().setOffline(false);
    await close();
  }
});
