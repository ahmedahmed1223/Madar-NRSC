import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import express from 'express';
import JSZip from 'jszip';
import { createTestServer, DEMO_PASSWORD, listen } from '../helpers';
import { openBulletinTools, signIn, stationDay } from './helpers';
import { browserBuildDir } from './buildDir';

async function openControls(page: Page) {
  await page.goto('/bulletins/bul-demo-main');
  await openBulletinTools(page);
  await page.getByRole('button', { name: 'الملقن', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'الملقّن', exact: true });
  await modal.getByLabel('الفقرة المعروضة').selectOption('3');
  const trigger = modal.getByRole('button', { name: 'تحكم القارئ' });
  await expect(trigger).toBeVisible();
  await trigger.click();
  const panel = modal.getByRole('group', { name: 'تحكم القارئ' });
  return { modal, panel, trigger, open: panel.getByRole('button', { name: /فتح كنترول الويب/ }) };
}

// Keep the receiver passive so the test can vary the sender, origin, nonce and timing.
async function openReceiver(page: Page, open: Locator) {
  await page.context().route('**/prompter/index.html*', route => route.fulfill({
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin' },
    contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><body></body>',
  }));
  const [tab] = await Promise.all([page.waitForEvent('popup'), open.click()]);
  await tab.waitForLoadState();
  const url = new URL(tab.url());
  expect(url.origin).toBe(new URL(page.url()).origin);
  expect(url.pathname + url.search + url.hash).toMatch(/^\/prompter\/index\.html#load=[a-f\d-]{36}$/);
  await tab.evaluate(() => window.addEventListener('message', e => {
    if (e.source !== window.opener || e.origin !== location.origin) return;
    const item = document.createElement('output');
    item.textContent = JSON.stringify(e.data);
    document.body.appendChild(item);
  }));
  return { tab, nonce: url.hash.slice(6) };
}

// The sentinel crosses the same two message queues after every preceding request and reply.
async function drainMessages(tab: Page) {
  await tab.evaluate(() => new Promise<void>(resolve => {
    const parent = window.opener;
    const end = (event: MessageEvent) => {
      if (event.data !== 'probe-done') return;
      window.removeEventListener('message', end);
      resolve();
    };
    window.addEventListener('message', end);
    const respond = (event: MessageEvent) => {
      if (event.source !== window || event.data !== 'probe') return;
      parent.removeEventListener('message', respond);
      window.postMessage('probe-done', location.origin);
    };
    parent.addEventListener('message', respond);
    parent.postMessage('probe', location.origin);
  }));
}

test('the presenter receives the same filtered copy and current index once in the file and in a trusted tab', async ({ browser }, info) => {
  const { page, errors } = await signIn(browser, 'presenter@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
  try {
    const { panel, modal, trigger, open } = await openControls(page);
    await page.screenshot({ path: info.outputPath('controls.png') });
    const empty = panel.getByRole('link', { name: /فتح.*فارغ/ });
    await expect(empty).toHaveAttribute('href', '/prompter/index.html');
    await expect(empty).toHaveAttribute('rel', /noopener/);
    const [download] = await Promise.all([
      page.waitForEvent('download'), panel.getByRole('button', { name: /تنزيل ملف النص/ }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.prompter\.json$/);
    const script = JSON.parse(await readFile(await download.path(), 'utf8'));
    expect(Object.keys(script).sort()).toEqual(['active', 'items', 'title', 'version']);
    expect(script).toMatchObject({ version: 1, active: 3, title: expect.stringContaining('نشرة الثامنة') });
    expect(script.items.map((item: { id: string }) => item.id)).toEqual(['bst-demo-1', 'bst-demo-2', 'bst-demo-3', 'bst-demo-4', 'bst-demo-5', 'bst-demo-7']);
    expect(script.items[0].text).toContain('انطلاق أعمال القمة');
    expect(script.items[2].text).toContain('بانتظار اعتماد');
    expect(script.items[3]).toEqual({ id: 'bst-demo-4', title: 'فاصل', text: '' });
    expect(JSON.stringify(script)).not.toMatch(/SNG-2|ننتقل إلى الزميلة|فيصل العتيبي|تقرير ليلى|غداً|أسعار النفط/);
    for (const item of script.items) expect(Object.keys(item).sort()).toEqual(['id', 'text', 'title']);
    if (!(await panel.isVisible())) await trigger.click();
    const { tab, nonce } = await openReceiver(page, open);
    await page.evaluate(nonce => window.postMessage({ type: 'madar:prompter:ready', nonce }, location.origin), nonce);
    await tab.evaluate(nonce => {
      window.opener.postMessage({ type: 'madar:prompter:ready', nonce: 'wrong' }, location.origin);
      window.opener.dispatchEvent(new MessageEvent('message', { origin: 'https://unrelated.invalid', source: window,
        data: { type: 'madar:prompter:ready', nonce } }));
    }, nonce);
    await drainMessages(tab);
    await expect(panel.getByRole('status')).toContainText(/انتظار|بانتظار/);
    await expect(tab.locator('output')).toHaveCount(0);
    await tab.evaluate(nonce => {
      for (let i = 0; i < 2; i++) window.opener.postMessage({ type: 'madar:prompter:ready', nonce }, location.origin);
    }, nonce);
    await drainMessages(tab);
    await expect(tab.locator('output')).toHaveCount(1);
    expect(JSON.parse(await tab.locator('output').innerText())).toEqual({ type: 'madar:prompter:load', nonce, script });
    await tab.close();
    await expect(modal).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await page.context().close(); }
});

test('mobile controls keep the prompter usable on blocked popup, missing installer and a late ready message', async ({ browser }, info) => {
  const { page } = await signIn(browser, 'presenter@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  try {
    const { panel, modal, trigger, open } = await openControls(page);
    await expect(panel).toBeVisible();
    expect(await modal.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath('mobile.png') });
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(modal).toBeVisible();
    await expect(trigger).toBeFocused();
    await trigger.click();
    const installer = join(browserBuildDir, 'downloads', 'MadarPrompter.exe');
    const windows = panel.getByRole('button', { name: /تنزيل.*ويندوز/ });
    if (existsSync(installer)) {
      const [download] = await Promise.all([page.waitForEvent('download'), windows.click()]);
      expect(download.suggestedFilename()).toBe('MadarPrompter-Portable.zip');
      const archive = await JSZip.loadAsync(await readFile(await download.path()));
      expect((await archive.file('MadarPrompter.exe')!.async('nodebuffer')).equals(await readFile(installer))).toBe(true);
      expect(JSON.parse(await archive.file('madar-origin.json')!.async('text'))).toEqual({ version: 1, origin: new URL(page.url()).origin });
      await trigger.click();
    }
    await page.route('**/downloads/MadarPrompter.exe', route => route.fulfill({ contentType: 'text/html', body: '<html/>' }));
    await windows.click();
    await expect(panel.getByRole('alert')).toContainText('غير متاح');
    await page.route('**/downloads/MadarPrompter.exe', route => route.fulfill({ contentType: 'application/octet-stream', body: 'MZ' }));
    await windows.click();
    await expect(panel.getByRole('alert')).toContainText('غير متاح');
    await page.evaluate(() => {
      const open = window.open;
      window.open = () => { window.open = open; return null; };
    });
    await open.click();
    await expect(panel.getByRole('alert')).toContainText('النوافذ المنبثقة');
    await page.clock.install();
    const { tab, nonce } = await openReceiver(page, open);
    await page.clock.fastForward(20_000);
    await expect(panel.getByRole('alert')).toContainText('مهلة');
    await tab.evaluate(nonce => window.opener.postMessage({ type: 'madar:prompter:ready', nonce }, location.origin), nonce);
    await drainMessages(tab);
    await expect(open).toBeEnabled();
    await expect(tab.locator('output')).toHaveCount(0);
    await tab.close();
    await expect(modal.getByLabel('الفقرة المعروضة')).toHaveValue('3');
  } finally { await page.context().close(); }
});

test('the exported text preserves paragraph boundaries without markup or private annotations', async ({ browser }) => {
  const { page } = await signIn(browser, 'presenter@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.route('**/api/v1/data', async route => {
      const response = await route.fetch();
      const data = await response.json();
      const story = data.collections.bulletinStories.find((row: { id: string }) => row.id === 'bst-demo-1').d;
      story.script = '<p>صباح <b>الخير</b><br>أهلًا&nbsp;بكم</p><p>خبر اليوم</p><!-- تعليق -->' +
        '<span style="display:none">ملاحظة خاصة</span><span hidden>مخفي</span><span data-comment>للمحرر</span>';
      story.directorNotes = 'التوجيه السري';
      await route.fulfill({ response, json: data });
    });
    const { panel } = await openControls(page);
    const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: /تنزيل ملف النص/ }).click()]);
    const file = JSON.parse(await readFile(await download.path(), 'utf8'));
    expect(file.items[0].text).toEqual('صباح الخير\nأهلًا بكم\nخبر اليوم');
  } finally { await page.context().close(); }
});

test('an approved presenter note stays separate from the bulletin and web reading text', async ({ browser, baseURL }) => {
  const id = 'bul-presenter-note';
  const note = 'توقّف لحظة قبل الموعد';
  const text = 'تفتتح مكتبة الجوار قاعة جديدة للقراءة صباح الغد.';
  const origin = new URL(baseURL!).origin;
  const options = {
    serviceWorkers: 'block' as const,
    beforeNavigate: async (page: Page) => {
      await page.context().route(url => url.origin !== origin, route => route.abort());
    },
  };
  const editor = await signIn(browser, 'admin@akhbar.tv', options);
  try {
    const { page } = editor;
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const seed = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'bulletins', op: 'upsert', id, d: {
        ...collections.bulletins[0].d, id, title: 'نشرة المكتبات', status: 'PLANNING',
        approvalSteps: [{ id: 'editor', kind: 'BULLETIN_EDITOR' }],
      } }] },
    });
    expect((await seed.json()).results[0].ok).toBe(true);
    await page.goto(`/bulletins/${id}`);
    await page.getByRole('button', { name: 'قصة جديدة', exact: true }).click();
    await page.getByRole('menuitem', { name: /قراءة/ }).click();
    const form = page.getByTestId('story-editor');
    await form.locator('#story-slug').fill('مكتبة الجوار');
    await form.locator('#story-script').fill('تفتتح مكتبة الجوار [كاميرا [لقطة] خاصة] قاعة جديدة للقراءة صباح الغد. [تعليق مفتوح');
    await form.locator('#story-presenter-note').fill('توقّف لحظة [داخلي [ثانية] خاص] قبل الموعد');
    await form.getByLabel('ملاحظات للمخرج والكنترول').fill('تعليمات المخرج الخاصة');
    await form.getByRole('button', { name: 'حفظ واعتماد للهواء', exact: true }).click();
    await expect(page.getByText('اعتُمدت القصة للهواء', { exact: true })).toBeVisible();
  } finally { await editor.close(); }

  const { page } = await signIn(browser, 'presenter@akhbar.tv', options);
  try {
    await page.goto(`/bulletins/${id}`);
    await openBulletinTools(page);
    await page.getByRole('button', { name: 'الملقن', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'الملقّن', exact: true });
    const reading = modal.getByRole('region', { name: 'نص الملقّن' });
    await expect(reading).toContainText(text);
    await expect(reading).not.toContainText(/تعليمات المخرج|كاميرا|لقطة|تعليق مفتوح|توقّف|\[|\]/);
    const toggle = modal.getByRole('button', { name: 'ملاحظة للمذيع' });
    const cue = modal.getByText(note, { exact: true });
    await expect(cue).toBeHidden();
    await toggle.click();
    await expect(cue).toBeVisible();
    await expect(reading).not.toContainText(note);
    await toggle.click();
    await expect(cue).toBeHidden();
    await modal.getByRole('button', { name: 'تحكم القارئ' }).click();
    const [control] = await Promise.all([page.waitForEvent('popup'), modal.getByRole('button', { name: /فتح كنترول الويب/ }).click()]);
    await expect(control.locator('#noteText')).toHaveText(note);
    await expect(control.locator('#paper')).toHaveText(text);
    await control.locator('#hideNote').click();
    await expect(control.locator('#noteBar')).toBeHidden();
    await expect(control.locator('#paper')).toHaveText(text);
  } finally { await page.context().close(); }
});

test('a changed segment or closed reader cancels a pending handoff', async ({ browser }) => {
  const { page } = await signIn(browser, 'presenter@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { modal, panel, open } = await openControls(page);
    const first = await openReceiver(page, open);
    await modal.getByLabel('الفقرة المعروضة').selectOption('0');
    await first.tab.evaluate(nonce => window.opener.postMessage({ type: 'madar:prompter:ready', nonce }, location.origin), first.nonce);
    await drainMessages(first.tab);
    await expect(panel.getByRole('alert')).toContainText('تغيّرت');
    await expect(first.tab.locator('output')).toHaveCount(0);
    await first.tab.close();
    const second = await openReceiver(page, open);
    await modal.getByRole('button', { name: 'إغلاق الملقّن' }).click();
    await expect(modal).toBeHidden();
    await second.tab.evaluate(nonce => window.opener.postMessage({ type: 'madar:prompter:ready', nonce }, location.origin), second.nonce);
    await drainMessages(second.tab);
    await expect(second.tab.locator('output')).toHaveCount(0);
  } finally { await page.context().close(); }
});

test('the built web control opens the selected break and can import the same file locally', async ({ browser }, info) => {
  const { page } = await signIn(browser, 'presenter@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { panel, open, trigger } = await openControls(page);
    const [control] = await Promise.all([page.waitForEvent('popup'), open.click()]);
    await expect(control.locator('#program')).toContainText('نشرة الثامنة');
    await expect(control.locator('#title')).toHaveText('فاصل');
    await expect(control).toHaveURL(/\/prompter\/index\.html$/);
    expect(await control.evaluate(() => !window.opener)).toBe(true);
    await control.locator('#list').getByRole('button', { name: /العناوين/ }).click();
    await expect(control.locator('#paper')).toContainText('انطلاق أعمال القمة');
    await control.screenshot({ path: info.outputPath('received.png') });
    await control.close();
    await trigger.click();
    const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: /تنزيل ملف النص/ }).click()]);
    await trigger.click();
    const [blank] = await Promise.all([page.waitForEvent('popup'), panel.getByRole('link', { name: /فتح.*فارغ/ }).click()]);
    await blank.getByRole('button', { name: 'فتح ملف أو لصق نص' }).click();
    await blank.getByLabel('اختيار ملف الملقّن').setInputFiles({
      name: download.suggestedFilename(), mimeType: 'application/json', buffer: await readFile(await download.path()),
    });
    await blank.getByRole('button', { name: 'فتح للقراءة' }).click();
    await expect(blank.locator('#title')).toHaveText('فاصل');
    await expect(blank.locator('#count')).toHaveText('6');
  } finally { await page.context().close(); }
});

async function selectMadarShow(page: Page, kind: 'bulletin' | 'episode', date: string, id: string) {
  const catalog = page.locator('dialog#catalog');
  await expect(catalog).toBeVisible();
  await catalog.locator('#kind').selectOption(kind);
  await catalog.locator('#date').fill(date);
  await catalog.locator('#find').click();
  await catalog.locator('#shows').selectOption(id);
  return catalog;
}

test('Madar catalog opens the presenter copy of the demo bulletin and still accepts a local file', async ({ browser }) => {
  // The shared demo has no station binding. Scope only this fresh SQLite copy, keeping the presenter role intact.
  const instance = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  instance.app.use(express.static(browserBuildDir));
  const http = await listen(instance.app);
  const context = await browser.newContext({ baseURL: http.baseUrl, serviceWorkers: 'block' });
  try {
    const { db } = instance;
    const presenter = db.getRow('users', 'usr-5')!;
    const bulletin = db.getRow('bulletins', 'bul-demo-main')!;
    db.writeRow('users', presenter.id, { ...presenter.d, stationId: 'gaza' }, presenter.p, null);
    db.writeRow('bulletins', bulletin.id, { ...bulletin.d, stationId: 'gaza' }, bulletin.p, null);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const login = await context.request.post('/api/v1/auth/login', {
      headers: { 'X-NRCS-Client': 'web' }, data: { email: 'presenter@akhbar.tv', password: DEMO_PASSWORD },
    });
    expect(login.ok()).toBe(true);
    const date = await stationDay(page);
    await page.goto('/prompter/index.html');
    await page.locator('#madar').click();
    const catalog = await selectMadarShow(page, 'bulletin', date, 'bul-demo-main');
    await expect(catalog.locator('#shows option:checked')).toContainText('نشرة الثامنة');
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/prompter/script'),
      catalog.locator('#receive').click(),
    ]);
    expect(response.request().method()).toBe('GET');
    expect(Object.fromEntries(new URL(response.url()).searchParams)).toMatchObject({ date, kind: 'bulletin', id: 'bul-demo-main' });
    expect(response.ok()).toBe(true);
    const script = await response.json();
    expect(script).toMatchObject({ version: 1, active: 0, title: expect.stringContaining('نشرة الثامنة') });
    expect(script.items.map((item: { id: string }) => item.id)).toEqual(['bst-demo-1', 'bst-demo-2', 'bst-demo-3', 'bst-demo-4', 'bst-demo-5', 'bst-demo-7']);
    expect(script.items[2].text).toContain('بانتظار اعتماد');
    expect(JSON.stringify(script)).not.toMatch(/SNG-2|ننتقل إلى الزميلة|فيصل العتيبي|تقرير ليلى|غداً|أسعار النفط/);
    await expect(catalog).toBeHidden();
    await expect(page.locator('#program')).toHaveText(script.title);
    await expect(page.locator('#title')).toHaveText('العناوين');
    await expect(page.locator('#paper')).toContainText('انطلاق أعمال القمة');
    await page.locator('#chooseMadar').click();
    await catalog.locator('#useLocal').click();
    await page.locator('#file').setInputFiles({
      name: 'local.txt', mimeType: 'text/plain', buffer: Buffer.from('قراءة من ملف محلي'),
    });
    await page.locator('#editor button[type=submit]').click();
    await expect(page.locator('#paper')).toHaveText('قراءة من ملف محلي');
    await expect(page.locator('#count')).toHaveText('1');
    expect(errors).toEqual([]);
  } finally {
    await context.close();
    await http.close();
    instance.close();
  }
});

test('Madar catalog preserves the current local paragraph when an episode is refused and allows retry', async ({ browser }) => {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  try {
    await verifyEpisodeRetry(page);
  } finally { await page.close(); }
});

async function verifyEpisodeRetry(page: Page) {
  const date = '2030-07-16';
  const episode = { id: 'ep-demo-42', title: 'حلقة الميدان', time: '14:00' };
  let attempts = 0;
  await page.route('**/api/v1/prompter/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    const match = request.method() === 'GET' && url.searchParams.get('kind') === 'episode' && url.searchParams.get('date') === date;
    if (url.pathname === '/api/v1/prompter/catalog') return route.fulfill({ json: { items: match ? [episode] : [] } });
    if (!match || url.pathname !== '/api/v1/prompter/script' || url.searchParams.get('id') !== episode.id) return route.abort();
    if (++attempts === 1) return route.fulfill({ status: 403, json: { error: 'لا تملك صلاحية قراءة الحلقة' } });
    return route.fulfill({ json: {
      version: 1, active: 0, title: episode.title, items: [{ id: 'segment-1', title: 'المقدمة', text: 'مرحبًا بكم في الميدان' }],
    } });
  });
  await page.goto('/prompter/index.html');
  await page.locator('#import').click();
  await page.locator('#copy').fill('مقدمة محلية\n\nالفقرة المحلية الثانية');
  await page.locator('#editor button[type=submit]').click();
  await page.locator('#next').click();
  await expect(page.locator('#paper')).toHaveText('الفقرة المحلية الثانية');
  await page.locator('#chooseMadar').click();
  const catalog = await selectMadarShow(page, 'episode', date, episode.id);
  await expect(catalog.locator('#shows option:checked')).toHaveText(episode.time + ' · ' + episode.title);
  await catalog.locator('#receive').click();
  await expect(catalog.locator('#catalogNote')).toContainText('لا تسمح صلاحياتك بفتح هذا النص');
  await expect(page.locator('#paper')).toHaveText('الفقرة المحلية الثانية');
  await expect(page.locator('#count')).toHaveText('2');
  await catalog.locator('#receive').click();
  await expect(catalog).toBeHidden();
  await expect(page.locator('#program')).toHaveText(episode.title);
  await expect(page.locator('#paper')).toHaveText('مرحبًا بكم في الميدان');
  expect(attempts).toBe(2);
}

test('the reader follows the controller on different screens without showing control tools', async ({ page }) => {
  await page.goto('/prompter/index.html');
  await page.setViewportSize({ width: 320, height: 568 });
  await page.locator('#import').click();
  await page.locator('#copy').fill('[كاميرا] صباح الخير، هذا اختبار القراءة من شاشة مستقلة.\n\nالفقرة التالية');
  await page.locator('#editor button[type=submit]').click();
  const [display] = await Promise.all([page.waitForEvent('popup'), page.locator('#display').click()]);
  await display.setViewportSize({ width: 1366, height: 768 });
  await expect(display.locator('#paper')).toContainText('صباح الخير');
  await expect(display.locator('#paper')).not.toContainText('كاميرا');
  await expect(display.locator('footer')).toBeHidden();
  await expect(page.locator('#full')).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(320);
  await page.locator('#toggle').click();
  await expect(display.locator('body')).not.toHaveClass(/black/);
  await expect.poll(() => page.locator('#seek').inputValue()).not.toBe('0');
  await page.locator('#blank').click();
  await expect(display.locator('#paper')).toBeHidden();
  await expect(page.locator('#toggle')).toBeDisabled();
  await page.locator('#blank').click();
  await page.locator('#next').click();
  await expect(display.locator('#paper')).toHaveText('الفقرة التالية');
  await page.locator('#options').click();
  await page.locator('#mirror').check();
  await expect(display.locator('#viewport')).toHaveCSS('transform', /matrix\(-1,/);
  await display.reload();
  await expect(display.locator('#paper')).toHaveText('الفقرة التالية');
  await display.close();
});
