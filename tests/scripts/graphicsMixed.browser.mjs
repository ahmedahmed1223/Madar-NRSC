import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { certifyNativeTemplate } from '../../src/server/graphicsBuiltinCertification.ts';
import { buildRundownBundle } from '../../src/services/ografRundownBundle.ts';
import { startRehearsal } from '../../scripts/graphics-lab/rehearsal.ts';

if (!process.argv[2]) throw Error('Pass the path of the pinned OGraf Studio checkout');
const studio = resolve(process.argv[2]);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const external = { candidateId: randomUUID(), revision: 2 };
const native = { candidateId: randomUUID(), revision: 5 };
const sample = await readFile(join(studio, 'out/news-lower-third/realtime/news-lower-third-realtime.ograf.zip'));
assert.equal(hash(sample), '9bb2ffae20340dbb301bc8ffc0221475a32500de631387c175ad04eee5b9e956');
const source = JSON.stringify({ schemaVersion: 1, name: 'شعار الاستوديو', aspectRatio: '16:9', layers: [
  { id: 'bar', kind: 'shape', x: 50, y: 50, width: 650, height: 100, color: '#08677f', opacity: 50,
    startMs: 0, endMs: 60000 },
  { id: 'city', kind: 'text', x: 80, y: 50, width: 590, height: 100, color: '#ffffff', fontSize: 50,
    direction: 'rtl', alignment: 'right', value: 'الموقع', field: 'city', fieldLabel: 'الموقع',
    startMs: 0, endMs: 60000, entrance: 'fade', entranceMs: 120, exit: 'slideUp', exitMs: 150 },
  { id: 'late', kind: 'text', x: 80, y: 160, width: 590, height: 100, color: '#ffffff', fontSize: 50,
    direction: 'rtl', alignment: 'right', value: 'بعد الدخول', startMs: 2200, endMs: 60000 },
] });
const { packageBytes } = await certifyNativeTemplate({ id: native.candidateId, revision: native.revision,
  source, sha256: hash(source) });
const bytes = await buildRundownBundle([{
  id: 'story', approvedOgraf: external,
  approvedOgrafUsage: { mode: 'static', values: [{ key: 'headline', text: 'خبر المساء' },
    { key: 'liveTag', text: 'تجربة' }, { key: 'location', text: 'القدس' }] },
  ografInstances: [{ id: randomUUID(), layer: 7, hidden: false, reference: native, values: [{ key: 'city', text: 'غزة' }] }],
}], new AbortController().signal, async ref => {
  const bytes = ref.candidateId === native.candidateId ? packageBytes : sample;
  return { bytes, hash: hash(bytes) };
});
const dir = await mkdtemp(join(tmpdir(), 'Madar mixed rehearsal '));
let server, browser;
try {
  const path = join(dir, 'mixed.zip');
  await writeFile(path, bytes);
  server = await startRehearsal(path, hash(bytes), join(studio, 'packages/ograf-web-player/ograf-player.js'),
    { output: true, independentOutput: true, requireDeviceStatus: true });
  const { cues, designs } = await (await fetch(new URL('rundown.json', server.url))).json();
  assert.deepEqual(cues.map(c => [c.kind, c.layer, c.revision]), [['ograf', 0, 2], ['madar', 7, 5]]);
  assert.equal(designs[cues[1].file].stepCount, 1);
  assert.equal(designs[cues[1].file].document, undefined);
  const policy = (await fetch(cues[1].frame)).headers.get('content-security-policy');
  assert.match(policy, /sandbox allow-scripts;/);
  assert.doesNotMatch(policy, /allow-same-origin|unsafe-eval/);
  for (const name of ['ograf-player.js', 'main.js', 'manifest.json', 'rundown.json']) {
    assert.equal((await fetch(new URL(name, cues[1].frame))).status, 404);
  }
  assert.equal((await fetch(new URL('template.json', cues[0].frame))).status, 404);
  assert.notEqual(cues[0].frame, cues[1].frame);
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block' });
  context.setDefaultTimeout(10000);
  const errors = [];
  const origins = new Set([new URL(server.url).origin, server.rendererOrigin]);
  await context.route('**/*', route => {
    if (origins.has(new URL(route.request().url()).origin)) return route.continue();
    errors.push('Non-local resource request');
    return route.abort();
  });
  const page = await context.newPage();
  const output = await context.newPage();
  // Stand in for only the trusted host's read-only telemetry. All rendering
  // is in these two headless browser pages, without a hardware helper.
  await output.addInitScript(() => {
    if (window === window.top) {
      window.testRoute = null;
      window.madarHistory = { route: () => window.testRoute, record() {} };
    }
  });
  for (const view of [page, output]) {
    view.on('pageerror', error => errors.push(error.message));
    view.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  }
  const action = name => page.locator('[data-action="' + name + '"]');
  const layer = number => output.locator('.output-layer[data-layer="' + number + '"]');
  const text = (number, value) => layer(number).frameLocator('iframe').getByText(value, { exact: true });
  const preview = async (index, value) => {
    await page.locator('#cue').selectOption(String(index));
    await page.locator('#play').click();
    await page.locator('#status[data-state=playing]').waitFor();
    await page.frameLocator('iframe').getByText(value, { exact: true }).waitFor();
    assert.equal(await layer(cues[index].layer).count(), 0, 'Preview must leave this output layer empty');
    await action('play').click();
    assert.equal(await layer(cues[index].layer).count(), 0, 'No output until confirmation');
    await action('confirm').click();
  };
  const pixel = async () => {
    const bytes = await output.screenshot({ omitBackground: true, clip: { x: 60, y: 65, width: 1, height: 1 } });
    return output.evaluate(async base64 => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(1, 1).getContext('2d');
      canvas.drawImage(bitmap, 0, 0);
      bitmap.close();
      return [...canvas.getImageData(0, 0, 1, 1).data];
    }, bytes.toString('base64'));
  };
  try {
    await page.goto(server.url);
    await page.locator('#arrange').click();
    assert.equal(await page.locator('#confirmTakes').isChecked(), false, 'Direct TAKE is the default');
    // This scenario verifies the optional review gate on both renderer types.
    await page.locator('#confirmTakes').check();
    await page.locator('#arrange').click();
    await output.goto(server.outputUrl);
    await output.locator('body[data-state=ready]').waitFor();
    await page.locator('#play').click();
    await page.locator('#status[data-state=playing]').waitFor();
    await page.locator('#program-state').filter({hasText:'نافذة العرض فارغة'}).waitFor();
    assert.equal(await action('play').isDisabled(), true, 'Missing device status must block a new entry');
    await output.evaluate(() => { window.testRoute = 'local:1:0'; });
    await page.getByRole('button', {name:'عرض في المحاكاة'}).click();
    await page.locator('#review').waitFor();
    await output.evaluate(() => { window.testRoute = 'live:1:1'; });
    await page.getByRole('button', {name:'عرض على الهواء'}).waitFor();
    assert.equal(await page.locator('#review').isVisible(), false, 'Re-arming must invalidate the previous review');
    assert.equal(await output.locator('iframe').count(), 0);
    await output.evaluate(() => { window.testRoute = 'local:1:1'; });
    await page.getByRole('button', {name:'عرض في المحاكاة'}).waitFor();
    await page.locator('#stop').click();
    await page.locator('#status[data-state=stopped]').waitFor();
    await preview(0, 'خبر المساء');
    await action('next').click();
    await text(0, 'خبر المساء').waitFor();
    const underlying = await layer(0).locator('iframe').elementHandle();
    assert.equal((await pixel())[3], 0);
    await page.locator('#stop').click();
    await page.locator('#status[data-state=stopped]').waitFor();
    await preview(1, 'غزة');
    await text(7, 'غزة').waitFor();
    await text(0, 'خبر المساء').waitFor();
    assert.equal(await output.locator('iframe').count(), 2);
    const mounted = await layer(7).locator('iframe').elementHandle();
    assert.equal(await mounted.evaluate(node => node.contentDocument === null), true);
    assert.deepEqual(await layer(7).frameLocator('iframe').getByRole('img').evaluate(el => [el.clientWidth, el.clientHeight]),
      [1920, 1080]);
    const [red, green, blue, alpha] = await pixel();
    assert.ok(Math.abs(alpha - 128) <= 1 && Math.abs(red - 8) <= 2 && Math.abs(green - 103) <= 2 &&
      Math.abs(blue - 127) <= 2, 'native shape must retain color and alpha');
    assert.equal(await action('next').isDisabled(), true);
    await page.getByLabel('الموقع').fill('يافا');
    await page.locator('#update').click();
    await page.frameLocator('iframe').getByText('يافا', { exact: true }).waitFor();
    await text(7, 'غزة').waitFor();
    await action('update').click();
    await text(7, 'يافا').waitFor();
    assert.equal(await mounted.evaluate(node => node.isConnected), true, 'update must not remount native graphic');
    await action('stop').click();
    await layer(7).waitFor({ state: 'detached' });
    await page.frameLocator('iframe').getByText('بعد الدخول', {exact:true}).waitFor();
    await page.locator('#take-mode').selectOption('preview');
    // Change the simulated route while a new layer is loading. The incoming
    // TAKE must remain hidden and be discarded, preserving the other layer.
    let resume;
    const pause = new Promise(resolve => { resume = resolve; });
    await output.route('**/template.json', async route => { await pause; await route.continue(); }, {times:1});
    const loading = output.waitForRequest('**/template.json');
    await action('play').click();
    await action('confirm').click();
    await loading;
    assert.equal(await layer(7).evaluate(node => getComputedStyle(node).visibility), 'hidden');
    await output.evaluate(() => { window.testRoute = 'local:2:2'; });
    resume();
    await layer(7).waitFor({ state:'detached' });
    await page.locator('#program-state').filter({hasText:'تعذّر تأكيد الأمر'}).waitFor();
    assert.equal(await underlying.evaluate(node => node.isConnected), true);
    await action('play').click();
    await action('confirm').click();
    await text(7, 'يافا').waitFor();
    assert.equal(await text(7, 'بعد الدخول').isVisible(), true, 'Native TAKE restarted the preview clock');
    await action('cut').click();
    await layer(7).waitFor({ state: 'detached' });
    await page.locator('#take-mode').selectOption('restart');
    await action('play').click();
    await action('confirm').click();
    await text(7, 'يافا').waitFor();
    assert.equal(await text(7, 'بعد الدخول').isVisible(), false, 'Restart skipped the entrance');
    await action('cut').click();
    await layer(7).waitFor({ state: 'detached' });
    assert.equal((await pixel())[3], 0);
    assert.equal(await underlying.evaluate(node => node.isConnected), true);
    await text(0, 'خبر المساء').waitFor();
    await action('cut').click();
    await output.locator('body[data-state=stopped]').waitFor();
    assert.equal(await output.locator('iframe').count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS mixed Madar + OGraf layers, independent confirmed output, native alpha and updates, selective exit, local-only sandbox.');
  } catch (error) {
    console.error({ errors, preview: await page.locator('#status').textContent(), output: await page.locator('#program-state').textContent() });
    throw error;
  }
} finally {
  await browser?.close();
  server?.close();
  await rm(dir, { recursive: true, force: true });
}
