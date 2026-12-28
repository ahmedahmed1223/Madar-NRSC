import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import JSZip from 'jszip';
import type { EntityRow } from '../../src/shared/collections';
import { openBulletinTools, openNav, signIn } from './helpers';
import { expectTextContrast } from './theme-contrast';

test('تنزيل ترتيب معتمد لبرنامج الكنترول المحلي والتحقق من ملف ويندوز', async ({ browser }, info) => {
  const headers = { 'X-NRCS-Client': 'web' };
  const sync = async (page: Page, ops: object[]) => {
    const response = await page.request.post('/api/v1/data/sync', { headers, data: { ops } });
    expect((await response.json()).results).toMatchObject(ops.map(() => ({ ok: true })));
  };
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
  const accounts = ['usr-2', 'usr-3'].map(id => collections.users.find((row: EntityRow) => row.id === id));
  try {
    await sync(admin.page, accounts.map((row, i) => ({ c: 'users', id: row.id, op: 'upsert', baseV: row.v,
      d: { ...row.d, stationId: 'gaza', departmentId: 'newsroom', role: 'EDITOR', customPermissions: i
        ? ['media.view', 'media.graphics_approve', 'bulletins.view', 'rundown.view', '!system.settings', '!onair.control']
        : ['media.view', 'media.upload', 'media.graphics_design', '!media.graphics_approve', '!system.settings', 'bulletins.view', 'bulletins.manage',
          'bulletins.edit', 'bulletins.approve', 'rundown.view', '!onair.control'] } })));
  } finally { await admin.close(); }
  const author = await signIn(browser, accounts[0].d.email, { serviceWorkers: 'block' });
  const reviewer = await signIn(browser, accounts[1].d.email, { serviceWorkers: 'block' });
  const { page } = author;
  try {
    const document = { schemaVersion: 1, name: 'ضيوف النشرة', aspectRatio: '16:9',
      layers: [{ id: 'name', kind: 'text', field: 'guest', value: 'اسم الضيف', color: '#ffffff',
        alignment: 'right', direction: 'rtl', fontSize: 72, width: 1600, height: 100, x: 100, y: 820, startMs: 0, endMs: 3000 }] };
    const api = '/api/v1/graphics-studio/drafts';
    const draft = api + '/portable-download';
    const saved = await page.request.put(draft, { headers, data: { revision: 0, source: JSON.stringify(document) } });
    expect(saved.ok(), await saved.text()).toBeTruthy();
    const staged = await page.request.post(draft + '/certification-candidates', { headers, data: { revision: 1 } });
    const { id } = await staged.json();
    const review = api + '/review/' + accounts[0].id + '/' + id;
    const { packageSha256 } = await (await reviewer.page.request.get(review)).json();
    const decision = await reviewer.page.request.post(review, { headers, data: { revision: 1, packageSha256 } });
    expect(decision.ok(), await decision.text()).toBeTruthy();
    const bulletinId = 'graf-control-test';
    const story = { id: 'graphic-control-story', bulletinId, type: 'READER', rank: 100, status: 'READY',
      slug: 'متابعة ميدانية', script: 'نص تجريبي لا يظهر في ملف الترتيب', ografInstances: ['مريم', 'ضيف مخفي', 'عمر'].map((text, index) => ({
        id: randomUUID(), layer: 3, hidden: index === 1, startMs: index * 3000, durationMs: 3000,
        reference: { candidateId: id, revision: 1 }, values: [{ key: 'guest', text }],
      })) };
    await sync(page, [
      { c: 'bulletins', id: bulletinId, op: 'upsert', d: { ...collections.bulletins[0].d, id: bulletinId, stationId: 'gaza',
        status: 'PLANNING', title: 'نشرة المساء', editorId: accounts[0].id, approvalSteps: [] } },
      { c: 'bulletinStories', id: story.id, op: 'upsert', d: story },
    ]);
    const current = (await (await page.request.get('/api/v1/data')).json()).collections.bulletinStories.find((r: EntityRow) => r.id === story.id);
    await sync(page, [{ c: 'bulletinStories', id: story.id, op: 'upsert', baseV: current.v, d: { ...current.d, status: 'APPROVED' } }]);
    await page.goto('/bulletins/' + bulletinId);
    await openBulletinTools(page);
    const group = page.getByRole('group', { name: 'تنزيلات كنترول الجرافيك' });
    await expect(group.getByRole('link', { name: 'كنترول OGraf لويندوز (64 بت)' })).toHaveAttribute('href',
      '/api/v1/graphics-control/ograf/installer');
    const download = group.getByRole('button', { name: 'تنزيل ملف الكنترول' });
    await expect(download).toBeEnabled();
    const details = page.locator('details').filter({ has: page.locator('summary', { hasText: 'مراجعة الترتيب' }) });
    await expect(details.locator('summary')).toContainText('مؤهّل مبدئيًا 2 · بانتظار الاعتماد 0 · مستبعد 0 · مخفي 1');
    await details.locator('summary').click();
    await expect(details).toContainText('ضيف مخفي');
    const requested = page.waitForRequest(request => request.url().includes('/ograf-rundown?version='));
    await details.getByRole('button', { name: 'تحقّق من ترتيب قائمة التشغيل' }).click();
    const previewRequest = await requested;
    expect(previewRequest.method()).toBe('GET');
    expect(previewRequest.url()).not.toContain('includeDocuments');
    const preview = details.getByRole('list', { name: 'ترتيب قائمة التشغيل المتحقق منه' });
    await expect(preview).toContainText('متابعة ميدانية');
    await expect(preview).toContainText('ضيوف النشرة');
    await expect(preview).toContainText(/مريم.*عمر/s);
    await expect(preview).not.toContainText('ضيف مخفي');
    await expect(preview).not.toContainText(story.script);
    const result = page.waitForEvent('download', { timeout: 10000 });
    await download.click();
    const artifact = await result;
    expect(artifact.suggestedFilename()).toBe('rundown-' + bulletinId + '.madar.json');
    const raw = await readFile(await artifact.path(), 'utf8');
    expect(raw).not.toContain(story.script);
    expect(raw).not.toContain('ضيف مخفي');
    expect(JSON.parse(raw)).toMatchObject({ bulletinId, schemaVersion: 1, purpose: 'REHEARSAL_ONLY', designs: [{ document }],
      rundown: [{ storyId: story.id, cues: [{ values: [{ text: 'مريم' }] }, { values: [{ text: 'عمر' }] }] }] });
    await artifact.saveAs(info.outputPath('rundown.madar.json'));
    const windows = group.getByRole('button', { name: 'برنامج الكنترول لويندوز' });
    const exe = join(process.env.E2E_DIST_DIR || 'dist', 'downloads', 'MadarGraphics.exe');
    if (existsSync(exe)) {
      const pending = page.waitForEvent('download', { timeout: 10000 });
      await windows.click();
      const app = await pending;
      expect(app.suggestedFilename()).toBe('MadarGraphics-Portable.zip');
      const bundle = await JSZip.loadAsync(await readFile(await app.path()));
      expect((await bundle.file('MadarGraphics.exe')!.async('nodebuffer')).equals(await readFile(exe))).toBe(true);
      expect(JSON.parse(await bundle.file('madar-origin.json')!.async('string'))).toEqual({ version: 1, origin: new URL(page.url()).origin });
    }
    await page.screenshot({ path: info.outputPath('desktop.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    if (!await group.isVisible()) await openBulletinTools(page);
    await group.scrollIntoViewIfNeeded();
    expect(await group.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(preview).toBeVisible();
    expect(await details.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath('mobile.png') });
    await page.route('**/ograf-rundown?*', async route => {
      const original = await route.fetch();
      const payload = await original.json();
      payload.data.rundown[0].cues.reverse();
      await route.fulfill({ json: payload });
    }, { times: 1 });
    await details.getByRole('button', { name: 'إعادة التحقق من الترتيب' }).click();
    await expect(details.getByRole('alert')).toContainText('تغيّر ترتيب الجرافيك');
    await expect(preview).toHaveCount(0);
    await details.getByRole('button', { name: 'إعادة التحقق من الترتيب' }).click();
    await expect(preview).toContainText(/مريم.*عمر/s);
    await page.route('**/downloads/MadarGraphics.exe', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<html/>' }));
    await windows.click();
    await expect(group.getByRole('alert')).toContainText('غير متاح');
    await page.setViewportSize({ width: 1366, height: 768 });
    const deviceRequests: string[] = [];
    page.on('request', req => { if (req.url().includes('/graphics-control/devices')) deviceRequests.push(req.url()); });
    await openNav(page, 'كنترول النشرات');
    await expect(page).toHaveURL(/\/media\/graphics-control$/);
    const section = page.locator('aside [data-nav-section="graphics"]');
    await expect(section).toHaveAttribute('aria-label', 'جرافيك مدار');
    await expect(section.locator('[aria-current="page"]')).toHaveText('كنترول النشرات');
    await expect(section.getByRole('button', { name: 'الجرافيك الآلي' })).toBeVisible();
    const control = page.getByRole('region', { name: 'كنترول جرافيك مدار' });
    await expect(control).toContainText('معاينة محلية خارج الهواء');
    await expect(group).toHaveCount(0);
    await control.getByRole('combobox', { name: 'نشرات المحطة' }).selectOption(bulletinId);
    await expect(download).toBeEnabled();
    const stories = control.getByRole('list', { name: 'القصص المعتمدة بجرافيك ظاهر' });
    await expect(stories).toContainText(story.slug);
    await expect(control.getByRole('region', { name: 'أجهزة كنترول الجرافيك' })).toHaveCount(0);
    expect(deviceRequests).toEqual([]);
    await page.screenshot({ path: info.outputPath('control-workspace.png') });
    const storyRow = stories.locator('summary', { hasText: story.slug });
    await storyRow.click();
    await expect(stories).toContainText(/مريم.*عمر/s);
    await expect(stories).not.toContainText('ضيف مخفي');
    await expect(stories.getByRole('button', { name: /معاينة الجرافيك/ })).toHaveCount(2);
    await group.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('control-story-downloads.png') });
    await storyRow.click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(download).toBeVisible();
    expect(await control.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath('control-workspace-mobile.png') });
    await storyRow.click();
    await group.scrollIntoViewIfNeeded();
    await expect(stories.getByRole('button', { name: 'معاينة الجرافيك 2' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('control-downloads-mobile.png') });
    await control.getByRole('combobox', { name: 'نشرات المحطة' }).selectOption('');
    await expect(group).toHaveCount(0);
    await checkGraphicsDevice(reviewer.page, bulletinId, info);
    expect(reviewer.errors).toEqual([]);
    expect(author.errors).toEqual([]);
  } finally { await author.close(); await reviewer.close(); }
});

async function checkControlAppearance(page: Page, info: TestInfo) {
  const control = page.getByRole('region', { name: 'كنترول جرافيك مدار' });
  const panel = control.getByRole('region', { name: 'أجهزة كنترول الجرافيك' });
  const station = control.getByRole('combobox', { name: 'نشرات المحطة' });
  const device = panel.getByRole('combobox', { name: 'جهاز الكنترول' });
  const assign = panel.getByRole('button', { name: 'تعيين النشرة للجهاز' });
  const downloads = control.getByRole('group', { name: 'تنزيلات كنترول الجرافيك' });
  const download = downloads.getByRole('button', { name: 'تنزيل ملف الكنترول' });
  const desktop = { width: 1366, height: 768 };
  const mobile = { width: 390, height: 844 };
  await expect(assign).toBeEnabled();
  await expect(control).toHaveCSS('direction', 'rtl');
  let darkSurface: string | undefined;
  for (const theme of ['dark', 'light'] as const) {
    await page.setViewportSize(desktop);
    await page.getByRole('button', { name: /^المظهر:/ }).click();
    const menu = page.getByRole('menu', { name: 'المظهر' });
    await menu.getByRole('menuitemradio', { name: theme === 'dark' ? /ليلي/ : /نهاري/ }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveCSS('color-scheme', theme === 'dark' ? 'dark' : 'normal');
    await expect(page.locator('html')).not.toHaveClass(/theme-transition/);
    const surface = await panel.evaluate(el => getComputedStyle(el).backgroundColor);
    await expect(downloads).toHaveCSS('background-color', surface);
    if (theme === 'dark') darkSurface = surface;
    else expect(surface).not.toBe(darkSurface);
    for (const viewport of [desktop, { width: 768, height: 1024 }, { width: 320, height: 740 }, mobile]) {
      await page.setViewportSize(viewport);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: info.outputPath(`control-device-${theme}-${viewport.width}.png`), animations: 'disabled' });
      const label = `${theme} ${viewport.width}px`;
      expect(await control.evaluate(el => Math.max(el.scrollWidth - el.clientWidth,
        document.documentElement.scrollWidth - window.innerWidth)), label).toBeLessThanOrEqual(1);
      for (const target of [station, device, assign, download]) {
        await expect(target).toBeVisible();
        await expectTextContrast(target);
        const box = (await target.boundingBox())!;
        expect(box.x, label).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, label).toBeLessThanOrEqual(viewport.width);
        if (viewport.width <= 390) expect(box.height, label).toBeGreaterThanOrEqual(44);
      }
      const field = await station.evaluate(el => getComputedStyle(el).backgroundColor);
      await expect(device).toHaveCSS('background-color', field);
      const selector = (await station.boundingBox())!;
      const devices = (await panel.boundingBox())!;
      if (viewport === desktop) {
        expect(devices.x + devices.width, label).toBeLessThanOrEqual(selector.x);
      } else {
        const handoff = (await downloads.boundingBox())!;
        expect(devices.y, label).toBeGreaterThanOrEqual(handoff.y + handoff.height);
      }
      if (viewport === mobile) {
        await panel.scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath(`control-device-${theme}-mobile-settings.png`), animations: 'disabled' });
      }
    }
  }
  await page.setViewportSize(desktop);
}

async function checkGraphicsDevice(page: Page, bulletinId: string, info: TestInfo) {
  const writes: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && /\/graphics-control\/devices|\/ograf-handoff/.test(req.url())) writes.push(new URL(req.url()).pathname);
  });
  await page.goto('/media/graphics-control');
  const panel = page.getByRole('region', { name: 'أجهزة كنترول الجرافيك' });
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute('aria-busy', 'false');
  const name = panel.getByLabel('اسم الجهاز');
  if (!await name.isVisible()) await panel.getByRole('button', { name: 'ربط جهاز جديد' }).click();
  await name.fill('كنترول الاختبار');
  await panel.getByLabel('نطاق الاتصال').selectOption('lan');
  await panel.getByLabel('البصمة العامة للجهاز').fill('abcd00');
  await expect(panel.getByRole('button',{name:'تسجيل الجهاز'})).toBeDisabled();
  await expect(panel.getByText('6/64')).toBeVisible();
  await panel.getByLabel('البصمة العامة للجهاز').fill((randomUUID() + randomUUID()).replaceAll('-', ''));
  await panel.getByRole('button', { name: 'تسجيل الجهاز' }).click();
  await expect(panel).toContainText('لم يتصل بعد');
  await page.getByRole('combobox', { name: 'نشرات المحطة' }).selectOption(bulletinId);
  await checkControlAppearance(page, info);
  const assign = panel.getByRole('button', { name: 'تعيين النشرة للجهاز' });
  const dialog = page.getByRole('alertdialog');
  await assign.click();
  await dialog.getByRole('button', { name: 'إلغاء', exact: true }).click();
  expect(writes).toEqual(['/api/v1/graphics-control/devices']);
  await assign.click();
  await dialog.getByRole('button', { name: 'تعيين النشرة', exact: true }).click();
  await expect(panel).toContainText('نشرة المساء');
  await page.reload();
  await expect(panel).toContainText('نشرة المساء');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const enable = panel.getByRole('button', { name: 'السماح بالتصفّح', exact: true });
  await enable.click();
  await dialog.getByRole('button', { name: 'إلغاء', exact: true }).click();
  expect(writes.map(path => path.split('/').at(-1))).toEqual(['devices', 'assign']);
  for (const action of ['السماح بالتصفّح', 'إيقاف التصفّح']) {
    await panel.getByRole('button', { name: action, exact: true }).click();
    await dialog.getByRole('button', { name: action, exact: true }).click();
    await expect(panel).toContainText(action === 'السماح بالتصفّح' ? 'يمكن الآن اختيار نشرة' : 'أُوقف تصفّح القوائم');
    await page.reload();
    await expect(panel).toContainText('نشرة المساء');
    await expect(panel).toContainText(action === 'السماح بالتصفّح' ? 'حسب التاريخ · مسموح' : 'حسب التاريخ · متوقّف');
  }
  for (const action of ['فك تعيين النشرة', 'إلغاء ربط الجهاز']) {
    await panel.getByRole('button', { name: action, exact: true }).click();
    await dialog.getByRole('button', { name: action, exact: true }).click();
    await expect(panel).toContainText(action === 'فك تعيين النشرة' ? 'فُكّ تعيين النشرة' : 'أُلغي ربط الجهاز');
  }
  expect(writes.map(path => path.split('/').at(-1))).toEqual(['devices', 'assign', 'catalog-access', 'catalog-access', 'assign', 'revoke']);
}
