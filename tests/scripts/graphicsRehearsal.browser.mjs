import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { buildRundownBundle } from '../../src/services/ografRundownBundle.ts';
import { startRehearsal } from '../../scripts/graphics-lab/rehearsal.ts';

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
  ografInstances: [{ id: randomUUID(), layer: 2, hidden: false, reference, values: values('الظهور الثاني') }],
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
  portable = await startRehearsal(archive, sha256(bytes), player, { output: true });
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
    assert.equal(await page.getByRole('button', { name: 'إرسال إلى نافذة الخرج' }).count(), 0);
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
    await enter('الظهور الأول');
    await exit();
    for (const width of [320, 390, 1100]) {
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
    await output.goto(portable.outputUrl);
    await output.locator('body[data-state=ready]').waitFor();
    assert.equal(await alphaCoverage(output), 0);
    await enter('الظهور الأول');
    assert.equal(await output.locator('iframe').count(), 0);
    await command('إرسال إلى نافذة الخرج').click();
    assert.equal(await output.locator('iframe').count(), 0);
    await command('تأكيد الإرسال').click();
    await output.locator('body[data-state=playing]').waitFor();
    await command('الخطوة التالية').click();
    await program.getByText('الظهور الأول', { exact: true }).waitFor();
    const coverage = await alphaCoverage(output);
    assert.ok(coverage > 0.001 && coverage < 0.85, 'graphic over transparent background');
    await page.getByLabel('Headline').fill('نص معدل');
    await update.click();
    await stage.getByText('نص معدل', { exact: true }).waitFor();
    await program.getByText('الظهور الأول', { exact: true }).waitFor();
    await command('تحديث الخرج').click();
    await program.getByText('نص معدل', { exact: true }).waitFor();
    await command('خروج تدريجي').click();
    await output.locator('body[data-state=stopped]').waitFor();
    assert.equal(await output.locator('iframe').count(), 0);
    assert.equal(await alphaCoverage(output), 0);
    await command('إرسال إلى نافذة الخرج').click();
    await command('تأكيد الإرسال').click();
    await output.locator('body[data-state=playing]').waitFor();
    await command('قطع فوري').click();
    await output.locator('body[data-state=stopped]').waitFor();
    assert.equal(await output.locator('iframe').count(), 0);
    assert.equal(await alphaCoverage(output), 0);
    await command('إرسال إلى نافذة الخرج').click();
    await command('تأكيد الإرسال').click();
    await output.locator('body[data-state=playing]').waitFor();
    await page.reload();
    await output.locator('body[data-state=stopped]').waitFor();
    await output.reload();
    await output.locator('body[data-state=ready]').waitFor();
    assert.equal(await output.locator('iframe').count(), 0);
    assert.deepEqual(remote, []);
    assert.deepEqual(errors, []);
    console.log('PASS: explicit confirmed stage, acknowledged enter, next, independent update, stop, cut, idle on reload.');

    origins.add(new URL(independent.url).origin);
    origins.add(independent.rendererOrigin);
    await page.goto(independent.url);
    await output.goto(independent.outputUrl);
    await page.locator('#cue').selectOption({ index: 1 });
    await enter('الظهور الثاني');
    await command('إرسال إلى نافذة الخرج').click();
    await command('تأكيد الإرسال').click();
    await command('الخطوة التالية').click();
    await program.getByText('الظهور الثاني', { exact: true }).waitFor();
    await page.getByLabel('Headline').fill('بعد عودة التحكم');
    await update.click();
    await command('تحديث الخرج').click();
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
    const cdp = await context.newCDPSession(page);
    // Headless Chromium keeps pages visible, so lifecycle "frozen" alone does not pause timers.
    // Halt the controller's clock only. The actual stage and the replacement keep running.
    await cdp.send('Emulation.setVirtualTimePolicy', { policy: 'pause' });
    await new Promise(done => setTimeout(done, 7100)); // Beyond the previous controller lease.
    await program.getByText('بعد عودة التحكم', { exact: true }).waitFor();
    const replacement = await context.newPage();
    await replacement.goto(independent.url);
    await recovered(replacement);
    await page.close();
    await program.getByText('بعد عودة التحكم', { exact: true }).waitFor();
    await replacement.locator('[data-action=stop]').click();
    await output.locator('body[data-state=stopped]').waitFor();
    assert.equal(await alphaCoverage(output), 0);
    assert.deepEqual(remote, []);
    assert.deepEqual(errors, []);
    console.log('PASS: independent output survives control reload, freeze beyond lease and replacement without replay.');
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
