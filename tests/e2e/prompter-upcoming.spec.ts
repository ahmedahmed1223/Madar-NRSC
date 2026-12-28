import { expect, test, type Page } from '@playwright/test';
import express from 'express';
import { createTestServer, DEMO_PASSWORD, listen } from '../helpers';
import { browserBuildDir } from './buildDir';

const current = 'هذا هو النص الجاري للمذيع. '.repeat(30).trim();
const item = (id: string, title: string, text = title) => ({ id, title, text });
const original = {
  version: 1, title: 'نشرة المساء', active: 0,
  items: [item('a', 'الافتتاحية'), item('b', 'التقرير', current), item('c', 'الطقس'), item('d', 'الختام')],
};
const revised = {
  ...original, items: [item('a', 'افتتاحية بديلة'), item('b', 'تقرير بديل'), item('d', 'نهاية جديدة'),
    item('c', 'تحديث النشرة الجوية'), item('e', 'خبر إضافي')],
};
const button = (page: Page) => page.getByRole('button', { name: 'تحديث الأخبار التالية', exact: true });

test('real catalog withholds an unapproved edit until the next explicit refresh after approval', async ({ browser }) => {
  const instance = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  instance.app.use(express.static(browserBuildDir));
  const http = await listen(instance.app);
  const context = await browser.newContext({ baseURL: http.baseUrl, serviceWorkers: 'block' });
  try {
    const db = instance.db;
    const presenter = db.getRow('users', 'usr-5')!;
    const bulletin = db.getRow('bulletins', 'bul-demo-main')!;
    const upcoming = db.getRow('bulletinStories', 'bst-demo-2')!;
    db.writeRow('users', presenter.id, { ...presenter.d, stationId: 'gaza' }, presenter.p, null);
    db.writeRow('bulletins', bulletin.id, { ...bulletin.d, stationId: 'gaza', approvalSteps: [] }, bulletin.p, null);
    const login = await context.request.post('/api/v1/auth/login', {
      headers: { 'X-NRCS-Client': 'web' }, data: { email: 'presenter@akhbar.tv', password: DEMO_PASSWORD },
    });
    expect(login.ok()).toBe(true);
    const page = await context.newPage();
    await page.goto('/prompter/index.html');
    await page.locator('#madar').click();
    await page.locator('#date').fill(bulletin.d.date);
    await page.locator('#find').click();
    await page.locator('#shows').selectOption(bulletin.id);
    await page.locator('#receive').click();
    await expect(button(page)).toBeVisible();
    const initial = await page.locator('#paper').textContent();
    const update = 'تحديث اقتصادي معتمد للنشرة المسائية';
    const revisedStory = { ...upcoming.d, type: 'READER', script: update, status: 'READY', approvals: [] };
    db.writeRow('bulletinStories', upcoming.id, revisedStory, upcoming.p, null);
    const [response] = await Promise.all([page.waitForResponse('**/prompter/script?*'), button(page).click()]);
    const pending = (await response.json()).items[1];
    expect(pending.text).toContain('بانتظار اعتماد');
    expect(pending.text).not.toContain(update);
    await expect(page.locator('#upcoming')).toContainText(pending.title);
    const at = new Date().toISOString();
    db.writeRow('bulletinStories', upcoming.id, { ...revisedStory, status: 'APPROVED', approvedById: 'usr-2',
      approvedAt: at, approvals: undefined, slug: 'المؤشرات الاقتصادية' }, upcoming.p, null);
    await expect(page.locator('#upcoming')).toContainText(pending.title);
    await button(page).click();
    await expect(page.locator('#upcoming')).toContainText('المؤشرات الاقتصادية');
    await expect(page.locator('#paper')).toHaveText(initial!);
    await page.locator('#next').click();
    await expect(page.locator('#paper')).toHaveText(update);
  } finally {
    await context.close();
    await http.close();
    instance.close();
  }
});

async function catalog(page: Page, next: () => Promise<{ json: unknown; status?: number }>) {
  let calls = 0;
  let query = '';
  await page.route('**/api/v1/prompter/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    expect(request.method()).toBe('GET');
    if (url.pathname.endsWith('/catalog')) return route.fulfill({ json: { items: [{ id: 'demo', title: original.title }] } });
    expect(url.pathname).toBe('/api/v1/prompter/script');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ id: 'demo', kind: 'bulletin' });
    if (!calls++) {
      query = url.search;
      return route.fulfill({ json: original });
    }
    expect(url.search).toBe(query);
    return route.fulfill(await next());
  });
  await page.goto('/prompter/index.html');
  await expect(button(page)).toBeHidden();
  await page.locator('#madar').click();
  await page.locator('#receive').click();
  await expect(button(page)).toBeVisible({ timeout: 2000 });
}

test('web bulletin refresh keeps the running copy, reading position, local presenter, and applies the new tail only', async ({ page }) => {
  await catalog(page, async () => ({ json: revised }));
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(button(page)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.locator('#next').click();
  await page.locator('#seek').focus();
  await page.locator('#seek').press('PageUp');
  const [glass] = await Promise.all([page.waitForEvent('popup'), page.locator('#display').click()]);
  await expect(glass.locator('#paper')).toHaveText(current);
  const position = await page.locator('#seek').inputValue();
  expect(Number(position)).toBeGreaterThan(0);
  await button(page).click();
  await expect(page.locator('#count')).toHaveText('5');
  await expect(page.locator('#upcoming')).toContainText('نهاية جديدة');
  await expect(page.locator('#list button').first()).toHaveText(/الافتتاحية/);
  for (const screen of [page, glass]) {
    await expect(screen.locator('#paper')).toHaveText(current);
    await expect(screen.locator('#seek')).toHaveValue(position);
  }
  await page.locator('#next').click();
  await expect(glass.locator('#paper')).toHaveText('نهاية جديدة');
});

test('a delayed response protects the story reached during flight and rejects missing anchors and denied reads', async ({ page }) => {
  let deliver!: (value: { json: unknown; status?: number }) => void;
  const reply = new Promise<{ json: unknown; status?: number }>(resolve => { deliver = resolve; });
  let attempts = 0;
  await catalog(page, async () => {
    if (++attempts === 1) return reply;
    if (attempts === 2) return { json: { ...revised, items: revised.items.slice(1) } };
    return { status: 403, json: {} };
  });
  await button(page).click();
  await expect(button(page)).toBeDisabled();
  await page.locator('#next').click();
  await page.locator('#toggle').click();
  await expect.poll(async () => Number(await page.locator('#seek').inputValue())).toBeGreaterThan(0);
  deliver({ json: revised });
  await expect(page.locator('#count')).toHaveText('5');
  await expect(page.locator('#mode')).toHaveText('يقرأ الآن');
  await expect(page.locator('#paper')).toHaveText(current);
  await page.locator('#blank').click();
  await button(page).click();
  await expect(page.locator('#notice')).toContainText('ترتيب');
  await button(page).click();
  await expect(page.locator('#notice')).toContainText('صلاحية');
  await expect(page.locator('#mode')).toHaveText('محجوب');
  await expect(page.locator('#count')).toHaveText('5');
  await expect(page.locator('#paper')).toHaveText(current);
});

test('portable refresh is bound to the active desktop selection and cannot replace local files', async ({ page, baseURL }) => {
  const url = new URL('/prompter/index.html?portable=1', baseURL);
  url.hostname = '127.0.0.1';
  const id = 'd109459b-5f64-4114-9691-1e3e92933b6c';
  let commands: object[] = [{ id: 1, action: 'load', selection: id, script: original }];
  let poll: { ack: number; selection?: string } | undefined;
  const webCalls: string[] = [];
  await page.route('**/api/**', route => { webCalls.push(route.request().url()); return route.abort(); });
  await page.route('**/display-prefs', route => route.fulfill({ json: {} }));
  await page.route('**/control', route => {
    poll = route.request().postDataJSON();
    return route.fulfill({ json: { commands: commands.splice(0) } });
  });
  await page.goto(url.href);
  await expect(page.locator('#count')).toHaveText('4');
  await expect(button(page)).toBeHidden();
  await expect.poll(() => poll?.selection, { timeout: 2000 }).toBe(id);
  await page.locator('#next').click();
  commands.push({ id: 2, action: 'refreshUpcoming', selection: '11111111-1111-4111-8111-111111111111', script: revised });
  await expect.poll(() => poll?.ack).toBe(2);
  await expect(page.locator('#count')).toHaveText('4');
  commands.push({ id: 3, action: 'refreshUpcoming', selection: id, script: revised });
  await expect(page.locator('#count')).toHaveText('5');
  await expect(page.locator('#paper')).toHaveText(current);
  await expect.poll(() => poll?.ack).toBe(3);
  expect(poll?.selection).toBe(id);
  await page.locator('#open').click();
  await page.locator('#file').setInputFiles({ name: 'local.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(original)) });
  await page.locator('#editor button[type=submit]').click();
  await expect.poll(() => poll?.selection).toBeUndefined();
  commands.push({ id: 4, action: 'refreshUpcoming', selection: id, script: revised });
  await expect.poll(() => poll?.ack).toBe(4);
  await expect(page.locator('#count')).toHaveText('4');
  expect(webCalls).toEqual([]);
});
