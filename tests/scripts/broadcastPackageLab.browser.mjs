import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { chromium } from 'playwright';

const trustedDemo = process.argv[2];
if (!trustedDemo) throw new Error('Usage: node tests/scripts/broadcastPackageLab.browser.mjs <installed-ograf-demo-dir>');
const port = Number(process.env.OGRAF_TEST_PORT ?? 4288);
const base = 'http://127.0.0.1:' + port + '/';
const root = await mkdtemp(join(tmpdir(), 'madar-ograf-browser-'));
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

function startServer() {
  server = spawn(process.execPath, ['scripts/graphics-lab/server.mjs', source, cache, trustedDemo, String(port)], { stdio: 'inherit' });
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

  await rename(source, join(root, 'source-offline'));
  await stopServer();
  await page.reload({ waitUntil: 'commit' }).then(() => assert.fail('Preview app unexpectedly survived process stop'), () => {});
  startServer();
  await waitForRevision(2);
  await open(2);
  await seek(1.5, true, 'تصحيح العنوان');
  await seek(3.5, false);
  assert.deepEqual(remote, []);
  assert.deepEqual(errors, []);
  console.log('PASS: timed Arabic OGraf over video, playback and seek, correction pins open revision, cache survives source loss and restart, no network destinations.');
} finally {
  await browser?.close();
  await stopServer();
  await rm(root, { recursive: true, force: true });
}
