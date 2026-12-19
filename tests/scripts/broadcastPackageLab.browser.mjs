import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { chromium } from 'playwright';

const trustedDemo = process.argv[2] ? resolve(process.argv[2]) : null;
if (!trustedDemo) throw new Error('Usage: node tests/scripts/broadcastPackageLab.browser.mjs <installed-ograf-demo-dir>');
const port = Number(process.env.OGRAF_TEST_PORT ?? 4288);
const base = 'http://127.0.0.1:' + port + '/';
const root = await mkdtemp(join(tmpdir(), 'Madar OGraf - browser run '));
const source = join(root, 'source');
const cache = join(root, 'cache');
const fixture = new URL('../../scripts/graphics-lab/fixture/', import.meta.url);
const errors = [];
const remote = [];
let server;
let browser;

async function waitForRevision(revision) {
  for (let i = 0; i < 60; i++) {
    const result = await fetch(base + 'package.json').catch(() => null);
    if (result?.ok && (await result.json()).revision === revision) return;
    if (server.exitCode !== null) throw new Error('Laboratory server exited: ' + server.exitCode);
    await setTimeout(100);
  }
  throw new Error('Timed out waiting for revision ' + revision);
}

function startServer(cachedOnly = false, withStudio = true) {
  const mode = cachedOnly ? ['--cached-only'] : ['--source', source];
  server = spawn(process.execPath, [
    'scripts/graphics-lab/launch-local.mjs', ...mode, '--cache', cache, ...(withStudio ? ['--ograf', trustedDemo] : []), '--port', String(port),
  ], { stdio: 'inherit' });
}

async function stopServer() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const stop = once(server, 'exit');
  server.kill();
  await stop;
}

try {
  await cp(fixture, source, { recursive: true });
  startServer();
  await waitForRevision(1);
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined,
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (route.request().url().startsWith(base)) return route.continue();
    remote.push(route.request().url());
    return route.abort();
  });
  const player = page.locator('video');
  const graphic = page.locator('#graphic');

  async function open(revision) {
    await page.goto(base);
    await page.waitForFunction(value => document.querySelector('#status').textContent.endsWith(': ' + value), revision);
    await player.evaluate(async media => {
      if (media.readyState < HTMLMediaElement.HAVE_METADATA) {
        await new Promise(resolve => media.addEventListener('loadedmetadata', resolve, { once: true }));
      }
      if (media.error) throw new Error('Cached video failed');
    });
  }

  async function seek(time, visible, expected) {
    await player.evaluate((media, target) => { media.currentTime = target; }, time);
    await graphic.waitFor({ state: visible ? 'visible' : 'hidden', timeout: 5000 });
    if (expected) await graphic.getByText(expected, { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
  }

  await open(1);
  assert.equal(await page.locator('#template').inputValue(), 'madar.person.v1');
  const playback = page.getByRole('button', { name: 'تشغيل', exact: true });
  const scrubber = page.getByRole('slider', { name: 'موضع المعاينة', exact: true });
  await playback.click();
  await page.getByRole('button', { name: 'إيقاف مؤقت', exact: true }).click();
  await scrubber.fill('1.5');
  await graphic.getByText('بلدية المدينة', { exact: true }).waitFor({ state: 'visible' });
  assert.equal(await player.getAttribute('controls'), null, 'controls do not cover the graphic');
  for (const width of [320, 390, 1024]) {
    await page.setViewportSize({ width, height: 780 });
    const layout = await page.evaluate(() => ({
      noOverflow: document.documentElement.scrollWidth <= innerWidth,
      pickerHeight: document.querySelector('#template').getBoundingClientRect().height,
      videoWidth: document.querySelector('video').getBoundingClientRect().width,
      status: document.querySelector('#status').dataset.state,
    }));
    assert.equal(layout.noOverflow, true, 'no horizontal overflow at ' + width);
    assert.ok(layout.pickerHeight >= 44, 'template picker keeps a mobile touch target');
    assert.ok(layout.videoWidth >= 240, 'preview stays usable at ' + width);
    assert.equal(layout.status, 'ready');
    if (process.env.OGRAF_SCREENSHOT_DIR) {
      await page.screenshot({ path: join(process.env.OGRAF_SCREENSHOT_DIR, 'preview-' + width + '.png'), fullPage: true });
    }
  }
  for (const template of ['madar.place.v1', 'madar.intro.v1', 'madar.notice.v1', 'ogs.example', 'madar.person.v1']) {
    await Promise.all([
      page.waitForURL(url => url.searchParams.get('previewTemplate') === template),
      page.locator('#template').selectOption(template),
    ]);
    await page.waitForFunction(() => document.querySelector('video').readyState >= HTMLMediaElement.HAVE_METADATA);
    await seek(1.5, true, 'بلدية المدينة');
    if (template === 'madar.notice.v1') await graphic.getByText('تنويه', { exact: true }).waitFor({ state: 'visible' });
    await seek(3.5, false);
  }
  await seek(0.5, false);
  await seek(1.5, true, 'بلدية المدينة');
  await graphic.getByText('غزة', { exact: true }).waitFor({ state: 'visible' });
  await seek(3.5, false);
  await seek(1.5, true, 'بلدية المدينة');
  await player.evaluate(async media => { media.muted = true; await media.play(); });
  await graphic.waitFor({ state: 'hidden', timeout: 5000 });
  await player.evaluate(media => media.pause());
  await seek(1.5, true, 'بلدية المدينة');
  if (process.env.OGRAF_SCREENSHOT) await page.screenshot({ path: process.env.OGRAF_SCREENSHOT });

  const next = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
  next.revision = 2;
  next.cues[0].title = 'تصحيح العنوان';
  await writeFile(join(source, 'incoming.json'), JSON.stringify(next));
  await rename(join(source, 'incoming.json'), join(source, 'package.json'));
  await waitForRevision(2);
  await seek(1.6, true, 'بلدية المدينة');
  await open(2);
  await seek(1.5, true, 'تصحيح العنوان');

  const mp4 = await readFile(join(source, 'video.mp4'));
  next.revision = 3;
  next.video = { bytes: mp4.length, sha256: createHash('sha256').update(mp4).digest('hex'), mimeType: 'video/mp4' };
  await writeFile(join(source, 'incoming.json'), JSON.stringify(next));
  await rename(join(source, 'incoming.json'), join(source, 'package.json'));
  await waitForRevision(3);
  await seek(1.6, true, 'تصحيح العنوان');
  assert.equal(new URL(await player.evaluate(media => media.currentSrc)).pathname, '/video/2');

  await rename(source, join(root, 'source-offline'));
  await stopServer();
  await page.reload({ waitUntil: 'commit' }).then(() => assert.fail('Preview app unexpectedly survived process stop'), () => {});
  startServer(true, false);
  await waitForRevision(3);
  await open(3);
  const range = await fetch(base + 'video/3', { headers: { Range: 'bytes=0-31' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-type'), 'video/mp4');
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), mp4.subarray(0, 32));
  assert.equal((await fetch(base + 'video/1', { method: 'HEAD' })).headers.get('content-type'), 'video/webm');
  assert.equal(await page.locator('#template option').count(), 4, 'built-in mode runs without Studio files');
  await seek(1.5, true, 'تصحيح العنوان');
  await seek(3.5, false);
  assert.deepEqual(remote, []);
  assert.deepEqual(errors, []);
  console.log('PASS: four Madar default OGraf templates and Studio sample, timed Arabic OGraf over video, playback and seek, correction pins open revision, legacy WebM stays pinned while MP4 syncs; MP4 seek and Range work after cache-only restart and source loss, no external destinations.');
} finally {
  await browser?.close();
  await stopServer();
  await rm(root, { recursive: true, force: true });
}
