import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { buildRundownBundle } from '../../src/services/ografRundownBundle.ts';
import { startRehearsal } from '../../scripts/graphics-lab/rehearsal.ts';
import { loopingRundown, checkStateActions } from './ografState.browser.mjs';

if (!process.argv[2]) throw Error('Pass the path of the pinned OGraf Studio checkout');
const studio = resolve(process.argv[2]);
const player = join(studio, 'packages/ograf-web-player/ograf-player.js');
const sample = await readFile(join(studio, 'out/news-lower-third/realtime/news-lower-third-realtime.ograf.zip'));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = sha256(sample);
assert.equal(hash, '9bb2ffae20340dbb301bc8ffc0221475a32500de631387c175ad04eee5b9e956');
const reference = { candidateId: randomUUID(), revision: 3 };
const values = text => [{ key: 'liveTag', text: 'تجربة' }, { key: 'headline', text }, { key: 'location', text: 'القدس' }];
const bytes = await buildRundownBundle([{
  id: 'news', approvedOgraf: reference, approvedOgrafUsage: { mode: 'static', values: values('الظهور الأول') },
  ografInstances: [
    { id: randomUUID(), layer: 2, hidden: false, reference, values: values('الظهور الثاني') },
    { id: randomUUID(), layer: 2, hidden: false, reference, values: values('ظهور متعارض') },
  ],
}], new AbortController().signal, async () => ({ hash, bytes: sample }));
const root = await mkdtemp(join(tmpdir(), 'Madar OGraf rehearsal '));
const archive = join(root, 'madar-rehearsal.zip');
async function alphaCoverage(output) {
  const image = await output.screenshot({ omitBackground: true });
  return output.evaluate(async base64 => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: 'image/png' }));
    const surface = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = surface.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const { data } = context.getImageData(0, 0, surface.width, surface.height);
    let drawn = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]) drawn++;
    return drawn / (surface.width * surface.height);
  }, image.toString('base64'));
}
let server, browser, portable, independent;
try {
  await writeFile(archive, bytes);
  await assert.rejects(startRehearsal(archive, 'f'.repeat(64), player), /SHA-256/);
  server = await startRehearsal(archive, sha256(bytes), player);
  assert.equal(server.outputUrl, undefined);
  const payload = await loopingRundown(sample);
  const loop = join(root, 'loop.zip');
  await writeFile(loop, payload);
  portable = await startRehearsal(archive, sha256(bytes), player, { output: true,
    additional: [{ archive: loop, expected: sha256(payload) }] });
  independent = await startRehearsal(archive, sha256(bytes), player, { output: true, independentOutput: true });
  await rm(archive);
  const host = new URL(server.url);
  assert.equal(host.hostname, '127.0.0.1');
  assert.equal((await fetch(host.origin)).status, 404);
  assert.equal((await fetch(host, { method: 'POST' })).status, 403);
  const renderer = new URL((await (await fetch(new URL('rundown.json', host))).json()).cues[0].frame);
  assert.notEqual(renderer.origin, host.origin);
  assert.equal((await fetch(new URL('../main.js', renderer))).status, 404);
  assert.equal((await fetch(new URL('rundown.json', renderer))).status, 404);
  assert.equal((await fetch(new URL('main.js', host))).status, 404);
  const framePolicy = (await fetch(renderer)).headers.get('content-security-policy');
  assert.match(framePolicy, /sandbox allow-scripts;/);
  assert.ok(!framePolicy.includes('allow-same-origin'));
  const origins = new Set([host.origin, renderer.origin]);
  const errors = [], remote = [], loaded = [];
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 }, serviceWorkers: 'block' });
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (origins.has(url.origin)) {
      loaded.push(url.pathname);
      return route.continue();
    }
    remote.push(url.href);
    return route.abort();
  });
  const play = page.getByRole('button', { name: 'دخول', exact: true });
  const stop = page.getByRole('button', { name: 'خروج', exact: true });
  const update = page.getByRole('button', { name: 'تحديث النص', exact: true });
  const stage = page.frameLocator('iframe');
  const status = page.locator('#status');
  async function enter(text) {
    await play.click();
    await page.locator('#status[data-state=playing]').waitFor();
    await stage.getByText(text, { exact: true }).waitFor({ state: 'visible' });
    assert.equal(await page.locator('iframe').evaluate(el => el.contentDocument === null), true);
    assert.equal(await page.locator('#cue').isDisabled(), true);
  }
  async function exit() {
    await stop.click();
    await page.locator('#status[data-state=stopped]').waitFor();
    assert.equal(await page.locator('iframe').count(), 0);
  }
  try {
    await page.goto(host.href);
    const rows = page.locator('#fields tbody tr');
    const original = await rows.first().locator('input').first().inputValue();
    await page.locator('#row-copy').click();
    assert.equal(await rows.nth(1).locator('input').first().inputValue(), original);
    await rows.nth(1).locator('input').first().fill('مدخل مستقل');
    await rows.nth(1).locator('input').first().press('Enter');
    assert.equal(await rows.count(),3);
    await rows.first().locator('input').first().press('ArrowDown');
    assert.equal(await rows.nth(1).getAttribute('aria-selected'),'true');
    await page.locator('#row-remove').click();
    assert.equal(await rows.count(),2);
    await page.locator('#row-undo').click();
    assert.equal(await rows.nth(1).locator('input').first().inputValue(),'مدخل مستقل');
    assert.equal(await rows.first().locator('input').first().inputValue(),original);
    assert.equal(await page.locator('iframe').count(),0);
    await page.reload();
    console.log('PASS: editable cue table, arrow navigation, independent copies, insert and undo without output.');
    assert.equal(await page.getByRole('button', { name: 'عرض في المحاكاة' }).count(), 0);
    const search = page.locator('#find-cue');
    await search.fill('الظهور الاول');
    assert.equal(await page.locator('#queue button').count(), 1, 'Arabic query with a bare alef');
    await search.fill('');
    await page.getByLabel('Headline').fill('محفوظ في الجلسة');
    await page.locator('#queue [data-index="1"]').click();
    await page.locator('#queue [data-index="0"]').click();
    assert.equal(await page.getByLabel('Headline').inputValue(), 'محفوظ في الجلسة');
    await page.locator('#reset-fields').click();
    await page.getByLabel('Headline').press('F2');
    assert.equal(await page.locator('iframe').count(), 0, 'typing never triggers preview commands');
    await page.locator('#arrange').click();
    await page.locator('#locked').check();
    await page.locator('#split').press('ArrowLeft');
    assert.equal(await page.locator('#split').getAttribute('aria-valuenow'), '32');
    await page.locator('#undo-layout').click();
    assert.equal(await page.locator('#locked').isChecked(), false);
    await page.locator('#arrange').click();
    await enter('الظهور الأول');
    await page.getByLabel('Headline').fill('تعديل فوري');
    await update.click();
    await stage.getByText('تعديل فوري', { exact: true }).waitFor({ state: 'visible' });
    assert.equal(await stage.getByText('الظهور الأول', { exact: true }).count(), 0);
    await page.getByLabel('Headline').fill('');
    assert.equal(await update.isDisabled(), true);
    await exit();
    await page.locator('#cue').selectOption({ index: 1 });
    await enter('الظهور الثاني');
    await exit();
    await page.reload();
    await page.locator('#page-number').fill('٢');
    await page.locator('#page-number').press('Enter');
    await stage.getByText('الظهور الثاني', { exact:true }).waitFor();
    await page.locator('#cue-prev').click();
    await stage.getByText('الظهور الأول', { exact:true }).waitFor();
    await exit();
    await page.locator('#preview-start').selectOption('first');
    await play.click();
    await page.locator('#preview-next:enabled').click();
    await stage.getByText('الظهور الأول', {exact:true}).waitFor();
    await exit();
    await page.locator('#preview-start').selectOption('end');
    await enter('الظهور الأول');
    await exit();
    for (const width of [320, 390, 768, 1024, 1366, 1920, 1100]) {
      await page.setViewportSize({ width, height: 780 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    assert.ok(loaded.some(path => path.endsWith('/main.js')));
    assert.ok(loaded.some(path => path.includes('/assets/')));
    assert.deepEqual(remote, []);
    assert.deepEqual(errors, []);
    console.log('PASS: two real OGraf cues, isolated player, update, stop, local reload, no remote requests.');

    origins.add(new URL(portable.url).origin);
    origins.add(portable.rendererOrigin);
    const output = await page.context().newPage();
    await output.setViewportSize({ width: 1920, height: 1080 });
    output.on('pageerror', error => errors.push(error.message));
    const program = output.frameLocator('iframe');
    const command = name => page.getByRole('button', { name, exact: true });
    await page.goto(portable.url);
    await page.locator('#arrange').click();
    assert.equal(await page.locator('#confirmTakes').isChecked(),false);
    await page.locator('#confirmTakes').check();
    await page.locator('#arrange').click();
    await output.goto(portable.outputUrl);
    await output.locator('body[data-state=ready]').waitFor();
    assert.equal(await alphaCoverage(output), 0);
    await enter('الظهور الأول');
    assert.equal(await output.locator('iframe').count(), 0);
    await page.locator('#program [data-action="play"]:enabled').waitFor();
    await page.locator('#play').evaluate(element => element.blur());
    await page.keyboard.press('F5');
    await command('تأكيد الإرسال').waitFor();
    assert.equal(await page.locator('#review [data-action=cancel]').evaluate(button => button === document.activeElement), true);
    assert.equal(await output.locator('iframe').count(), 0);
    await command('تأكيد الإرسال').click();
    await output.locator('body[data-state=playing]').waitFor();
    await command('الخطوة التالية').click();
    await program.getByText('الظهور الأول', { exact: true }).waitFor();
    const coverage = await alphaCoverage(output);
    assert.ok(coverage > 0.001 && coverage < 0.85, 'graphic over transparent background');
    await page.locator('#fields tr.is-active').waitFor();
    await page.locator('#program-step').selectOption('0');
    await page.locator('#go-step').click();
    await page.locator('#program-state').filter({hasText:/الخطوة 1 من/}).waitFor();
    await page.locator('#program-step').selectOption('1');
    await page.locator('#go-step').click();
    await page.locator('#program-state').filter({hasText:/الخطوة 2 من/}).waitFor();
    await page.getByLabel('Headline').fill('نص معدل');
    await update.click();
    await stage.getByText('نص معدل', { exact: true }).waitFor();
    await program.getByText('الظهور الأول', { exact: true }).waitFor();
    await command('تحديث العرض').click();
    await program.getByText('نص معدل', { exact: true }).waitFor();
    await command('خروج تدريجي').click();
    await output.locator('body[data-state=stopped]').waitFor();
    assert.equal(await output.locator('iframe').count(), 0);
    assert.equal(await alphaCoverage(output), 0);
    const launchMode = page.locator('#take-mode');
    assert.equal(await launchMode.inputValue(), 'restart');
    assert.equal(await page.locator('#program-label').innerText(), 'محاكاة الهواء');
    assert.equal(await command('عرض على الهواء').count(), 0);
    await command('عرض في المحاكاة').click();
    assert.match(await page.locator('#review-message').innerText(), /تشغيل من البداية/);
    await launchMode.selectOption('preview');
    assert.equal(await page.locator('#review').isVisible(), false, 'mode change must invalidate the review');
    assert.equal(await output.locator('iframe').count(), 0);
    await command('عرض في المحاكاة').click();
    await page.getByLabel('Headline').fill('نسخة النقل');
    assert.equal(await page.locator('#review').isVisible(), false, 'editing the draft must invalidate the review');
    assert.equal(await command('عرض في المحاكاة').isDisabled(), true);
    await update.click();
    await stage.getByText('نسخة النقل', { exact:true }).waitFor();
    await command('عرض في المحاكاة').click();
    assert.match(await page.locator('#review-message').innerText(), /الخطوة 3/);
    await command('تأكيد الإرسال').click();
    await output.locator('body[data-state=playing]').waitFor();
    await page.locator('#program-state').filter({hasText:/الخطوة 3 من 3/}).waitFor();
    await program.getByText('نسخة النقل', { exact:true }).waitFor();
    assert.equal(await command('الخطوة التالية').isDisabled(), true);
    if (process.env.MADAR_GFX_EVIDENCE) {
      await page.screenshot({path:join(process.env.MADAR_GFX_EVIDENCE, 'preview-take.png')});
      await output.screenshot({path:join(process.env.MADAR_GFX_EVIDENCE, 'memory-pgm.png'),omitBackground:true});
    }
    await command('قطع فوري').click();
    await output.locator('body[data-state=stopped]').waitFor();
    assert.equal(await output.locator('iframe').count(), 0);
    assert.equal(await alphaCoverage(output), 0);
    await launchMode.selectOption('restart');
    await command('عرض في المحاكاة').click();
    await command('تأكيد الإرسال').click();
    await output.locator('body[data-state=playing]').waitFor();
    await page.locator('#program-state').filter({hasText:/الخطوة 1 من 3/}).waitFor();
    assert.equal(await command('الخطوة التالية').isEnabled(), true);
    console.log('PASS: TAKE keeps reviewed text and step 3, restart enters at step 1, stale mode and draft confirmations cancelled.');
    await page.reload();
    await output.locator('body[data-state=stopped]').waitFor();
    await output.reload();
    await output.locator('body[data-state=ready]').waitFor();
    assert.equal(await output.locator('iframe').count(), 0);
    assert.deepEqual(remote, []);
    assert.deepEqual(errors, []);
    console.log('PASS: explicit confirmed stage, acknowledged enter, next, independent update, stop, cut, idle on reload.');
    await page.locator('#arrange').click();
    await page.locator('#autoCue').check();
    await page.locator('#confirmTakes').uncheck();
    await page.locator('#arrange').click();
    await page.locator('#page-number').fill('1');
    await page.locator('#page-number').press('Enter');
    await page.locator('[data-action=play]:enabled').click();
    await output.locator('body[data-state=playing]').waitFor();
    await stage.getByText('الظهور الثاني', {exact:true}).waitFor();
    assert.equal(await page.locator('#review').isVisible(),false);
    assert.equal(await output.locator('iframe').count(),1,'preparing the next item should not play it');
    await command('قطع فوري').click();
    await output.locator('body[data-state=stopped]').waitFor();
    console.log('PASS: numeric recall, preview steps and auto-cue on successful direct TAKE only.');
    await page.locator('#playlist').selectOption({ index: 1 });
    await checkStateActions(page, output);

    origins.add(new URL(independent.url).origin);
    origins.add(independent.rendererOrigin);
    await page.goto(independent.url);
    await page.locator('#arrange').click();
    await page.locator('#confirmTakes').check();
    await page.locator('#arrange').click();
    await output.goto(independent.outputUrl);
    await page.locator('#cue').selectOption({ index: 1 });
    await enter('الظهور الثاني');
    await command('عرض في المحاكاة').click();
    await command('تأكيد الإرسال').click();
    await command('الخطوة التالية').click();
    await program.getByText('الظهور الثاني', { exact: true }).waitFor();
    await page.getByLabel('Headline').fill('بعد عودة التحكم');
    await update.click();
    await command('تحديث العرض').click();
    await program.getByText('بعد عودة التحكم', { exact: true }).waitFor();
    const mounted = await output.locator('iframe').elementHandle();
    const modules = () => loaded.filter(path => path.endsWith('/main.js')).length;
    const before = modules();
    const recovered = async control => {
      await control.locator('#program-state').filter({ hasText: 'الخطوة 2 من 3' }).waitFor();
      assert.equal(await control.locator('#cue').inputValue(), '1');
      assert.equal(await control.getByLabel('Headline').inputValue(), 'بعد عودة التحكم');
      assert.equal(await control.locator('iframe').count(), 0);
      assert.equal(await control.locator('[data-action=play]').isDisabled(), true);
      assert.equal(await control.locator('[data-action=update]').isDisabled(), true);
      assert.equal(await mounted.evaluate(frame => frame.isConnected), true);
      assert.equal(modules(), before, 'recovery must not mount or replay the graphic');
    };
    await page.reload();
    await recovered(page);
    const layer = n => output.locator('.output-layer[data-layer="' + n + '"]');
    const liveText = (n, text) => layer(n).frameLocator('iframe').getByText(text, { exact: true });
    const layerSelector = page.locator('#active-layer');
    await page.locator('#cue').selectOption('0');
    await enter('الظهور الأول');
    assert.equal(await command('عرض في المحاكاة').isEnabled(), true, 'another layer can be armed');
    await command('عرض في المحاكاة').click();
    await command('تأكيد الإرسال').click();
    await command('الخطوة التالية').click();
    await liveText(0, 'الظهور الأول').waitFor();
    await liveText(2, 'بعد عودة التحكم').waitFor();
    assert.equal(await layerSelector.inputValue(), '0');
    assert.deepEqual(await output.locator('.output-layer').evaluateAll(nodes =>
      nodes.map(node => [node.dataset.layer, getComputedStyle(node).zIndex])), [['0', '0'], ['2', '2']]);
    assert.equal(await mounted.evaluate(frame => frame.isConnected), true);
    assert.equal(await command('عرض في المحاكاة').isDisabled(), true);
    await exit();
    await page.locator('#cue').selectOption('2');
    await enter('ظهور متعارض');
    assert.equal(await command('عرض في المحاكاة').isDisabled(), true, 'occupied layer must not be replaced');
    assert.match(await page.locator('#program-state').innerText(), /الطبقة 2 مشغولة/);
    await layerSelector.selectOption('2');
    assert.equal(await command('تحديث العرض').isDisabled(), true);
    assert.equal(await page.locator('#layer-strip [data-layer="2"] [data-layer-action="update"]').isDisabled(), true,
      'A conflicting cue on the same layer must not update it');
    await command('فحص الطبقة').click();
    assert.equal(await page.locator('#cue').inputValue(), '1');
    assert.equal(await page.getByLabel('Headline').inputValue(), 'بعد عودة التحكم');
    await enter('بعد عودة التحكم');
    await page.getByLabel('Headline').fill('تحديث الطبقة الثانية');
    await update.click();
    await command('تحديث العرض').click();
    await liveText(2, 'تحديث الطبقة الثانية').waitFor();
    await liveText(0, 'الظهور الأول').waitFor();
    const lower = await layer(0).locator('iframe').elementHandle();
    const twoModules = modules();
    console.log('PASS: two layers in reverse launch order, conflict prevented, selected inspection and update.');
    const cdp = await context.newCDPSession(page);
    // Headless Chromium keeps pages visible, so lifecycle "frozen" alone does not pause timers.
    // Halt the controller's clock only. The actual stage and the replacement keep running.
    await cdp.send('Emulation.setVirtualTimePolicy', { policy: 'pause' });
    await new Promise(done => setTimeout(done, 7100)); // Beyond the previous controller lease.
    await liveText(2, 'تحديث الطبقة الثانية').waitFor();
    await liveText(0, 'الظهور الأول').waitFor();
    const replacement = await context.newPage();
    await replacement.goto(independent.url);
    const active = replacement.locator('#active-layer');
    const action = name => replacement.locator('[data-action="' + name + '"]');
    await replacement.locator('#program-state').filter({ hasText: 'الخطوة 2 من 3' }).waitFor();
    assert.equal(await active.inputValue(), '2');
    assert.equal(await active.locator('option').count(), 2);
    assert.equal(await replacement.getByLabel('Headline').inputValue(), 'تحديث الطبقة الثانية');
    assert.equal(await replacement.locator('iframe').count(), 0);
    assert.equal(await lower.evaluate(frame => frame.isConnected), true);
    assert.equal(await mounted.evaluate(frame => frame.isConnected), true);
    assert.equal(modules(), twoModules, 'recovery must not replay either layer');
    await page.close();
    await active.selectOption('0');
    await action('stop').click();
    await layer(0).waitFor({ state: 'detached' });
    await liveText(2, 'تحديث الطبقة الثانية').waitFor();
    await output.locator('body[data-state=playing]').waitFor();
    const addLower = async () => {
      await action('play').click();
      await action('confirm').click();
      await layer(0).locator('iframe').waitFor();
      await action('next').click();
      await liveText(0, 'الظهور الأول').waitFor();
    };
    await replacement.locator('#cue').selectOption('0');
    await replacement.locator('#play').click();
    // A failed import on a new layer must not clear existing verified frames.
    await output.route('**/main.js', route => route.abort(), { times: 1 });
    await action('play').click();
    await action('confirm').click();
    await replacement.locator('#program-state').filter({ hasText: 'تعذّر تأكيد الأمر' }).waitFor();
    assert.equal(await layer(0).count(), 0);
    await liveText(2, 'تحديث الطبقة الثانية').waitFor();
    assert.equal(await mounted.evaluate(frame => frame.isConnected), true);
    assert.equal(await output.locator('body').getAttribute('data-state'), 'playing');
    // Cut a pending transition. A late import must not resurrect it.
    let unpause;
    const pause = new Promise(resolve => { unpause = resolve; });
    await output.route('**/main.js', async route => { await pause; await route.continue(); }, { times: 1 });
    const loading = output.waitForRequest('**/main.js');
    await action('play').click();
    await action('confirm').click();
    await loading;
    assert.equal(await active.inputValue(), '0', 'a pending cut must clearly target the incoming layer');
    assert.equal(await active.isDisabled(), true);
    assert.equal(await action('cut-all').isDisabled(), true);
    await action('cut').click();
    unpause();
    await layer(0).waitFor({ state: 'detached' });
    await liveText(2, 'تحديث الطبقة الثانية').waitFor();
    console.log('PASS: failed and interrupted layer imports preserve the running layer.');
    await addLower();
    await action('cut').click();
    await layer(0).waitFor({ state: 'detached' });
    await liveText(2, 'تحديث الطبقة الثانية').waitFor();
    await addLower();

    // The replacement controller has a confirmed preview of cue 0 and two
    // running layers. Exercise the row shortcuts independently of global focus.
    const strip = replacement.locator('#layer-strip');
    const shortcut = (n, op) => strip.locator('[data-layer="' + n + '"] [data-layer-action="' + op + '"]');
    const previewText = text => replacement.frameLocator('iframe').getByText(text, { exact:true });
    const guestRows = replacement.locator('#fields tbody tr');
    const guest = row => guestRows.nth(row).locator('input[data-key="headline"]');
    const topPlayer = await layer(2).frameLocator('iframe').locator('.ograf-web-player-stage > *').elementHandle();
    const firstPlayer = await layer(0).frameLocator('iframe').locator('.ograf-web-player-stage > *').elementHandle();
    const firstPreview = await replacement.locator('iframe').elementHandle();
    const verifyUpper = async () => {
      assert.equal(await mounted.evaluate(el => el.isConnected), true, 'Second layer iframe was replaced');
      assert.equal(await topPlayer.evaluate(el => el.isConnected), true, 'Second layer player was replayed');
      await liveText(2, 'تحديث الطبقة الثانية').waitFor();
    };
    const evidence = async name => {
      if (process.env.MADAR_GFX_EVIDENCE) {
        await strip.scrollIntoViewIfNeeded();
        await replacement.screenshot({path:join(process.env.MADAR_GFX_EVIDENCE, name + '.png')});
      }
    };
    const focusUpper = async () => {
      await shortcut(2, 'select').click();
      assert.equal(await active.inputValue(), '2');
      assert.equal(await replacement.locator('#cue').inputValue(), '0', 'Selecting PGM must not recall it into PVW');
    };
    await shortcut(0, 'select').waitFor();
    for (const n of [0, 2]) {
      for (const op of ['select','prepare','update','stop','cut']) assert.equal(await shortcut(n, op).count(), 1);
    }
    assert.equal(await strip.locator('[data-action]').count(), 0, 'Global shortcuts must stay unambiguous');
    await focusUpper();
    assert.equal(await firstPreview.evaluate(el => el.isConnected), true, 'Selection replaced the preview');
    await previewText('الظهور الأول').waitFor();
    assert.equal(await shortcut(2, 'update').isDisabled(), true, 'Cannot update a different cue from the current PVW');
    const originalSize = replacement.viewportSize();
    for (const [width, height] of [[1366,768],[768,1024]]) {
      await replacement.setViewportSize({width,height});
      assert.equal(await strip.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth),
        true, 'Layer shortcuts overflow horizontally at ' + width);
      await evidence('layers-' + width);
    }
    await replacement.setViewportSize(originalSize);
    await guest(0).fill('أحمد مروان');
    assert.equal(await shortcut(0, 'update').isDisabled(), true, 'Unreviewed copy must not reach the layer');
    await replacement.locator('#update').click();
    await previewText('أحمد مروان').waitFor();
    await liveText(0, 'الظهور الأول').waitFor();
    await shortcut(0, 'update').click();
    await liveText(0, 'أحمد مروان').waitFor();
    await verifyUpper();
    await focusUpper();
    await guest(0).fill('مسودة تحرير محلية');
    await shortcut(0, 'prepare').click();
    assert.equal(await active.inputValue(), '2', 'Preparing the next guest must not retarget global controls');
    assert.equal(await replacement.locator('iframe').count(), 0, 'A prepared row requires a fresh local preview');
    assert.equal(await guestRows.count(), 2);
    assert.equal(await guest(0).inputValue(), 'مسودة تحرير محلية', 'Preparing a guest overwrote the existing draft');
    assert.equal(await guest(1).inputValue(), 'أحمد مروان', 'The new row must use the acknowledged PGM values');
    assert.equal(await guestRows.nth(1).getAttribute('aria-selected'), 'true');
    assert.equal(await guest(1).isEditable(), true);
    await guest(1).fill('نور الحسن');
    assert.equal(await shortcut(0, 'update').isDisabled(), true);
    await liveText(0, 'أحمد مروان').waitFor();
    await verifyUpper();
    await replacement.locator('#play').click();
    await replacement.locator('#status[data-state=playing]').waitFor();
    await previewText('نور الحسن').waitFor();
    await focusUpper();
    await liveText(0, 'أحمد مروان').waitFor();
    await evidence('guest-prepared');
    await shortcut(0, 'update').click();
    await liveText(0, 'نور الحسن').waitFor();
    await replacement.locator('#fields tbody tr:nth-child(2).is-active').waitFor();
    assert.equal(await firstPlayer.evaluate(el => el.isConnected), true, 'UPDATE restarted the first layer');
    await verifyUpper();
    await evidence('guest-applied');

    const takeGuest = async () => {
      await replacement.locator('#take-mode').selectOption('preview');
      await action('play').click();
      assert.equal(await layer(0).count(), 0, 'Layer shortcuts must not bypass review');
      await action('confirm').click();
      await liveText(0, 'نور الحسن').waitFor();
    };
    for (const op of ['stop', 'cut']) {
      await focusUpper();
      await shortcut(0, op).click();
      await layer(0).waitFor({state:'detached'});
      await shortcut(0, 'select').waitFor({state:'detached'});
      await verifyUpper();
      assert.equal(await active.inputValue(), '2');
      await previewText('نور الحسن').waitFor();
      await evidence('layer-' + op);
      await takeGuest();
    }
    await verifyUpper();
    console.log('PASS: layer selection leaves preview intact, prepare clones confirmed values, UPDATE, OUT and CUT target the clicked layer only.');
    await action('cut-all').click();
    assert.equal(await output.locator('iframe').count(), 2, 'all layers wait for a separate confirmation');
    assert.equal(await strip.locator('[data-layer-action]:enabled').count(), 0, 'Layer actions must respect a pending cut-all review');
    await action('cancel').click();
    assert.equal(await output.locator('iframe').count(), 2);
    assert.equal(await shortcut(2, 'select').isEnabled(), true);
    await action('cut-all').click();
    await action('confirm').click();
    await output.locator('body[data-state=stopped]').waitFor();
    assert.equal(await output.locator('iframe').count(), 0);
    await strip.waitFor({state:'hidden'});
    assert.equal(await alphaCoverage(output), 0);
    assert.deepEqual(remote, []);
    assert.deepEqual(errors, []);
    console.log('PASS: preserved both layers over control freeze and replacement without replay, selective stop/cut and confirmed cut-all.');
  } catch (error) {
    console.error({ status: page.isClosed() ? 'closed' : await status.textContent(), errors, remote, loaded: loaded.slice(-8) });
    throw error;
  }
} finally {
  await browser?.close();
  server?.close();
  portable?.close();
  independent?.close();
  await rm(root, { recursive: true, force: true });
}
