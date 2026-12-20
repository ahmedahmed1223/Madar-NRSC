// Lab only: runs one pinned synthetic Studio output. Never use a user package here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import JSZip from 'jszip';
import { chromium } from 'playwright';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const [receiptPath, screenshotsDir] = process.argv.slice(2);
assert.ok(receiptPath && screenshotsDir, 'Supply the synthetic receipt and a scratch screenshots directory');
const input = await readFile(new URL('./arabic-two-items.ogs', import.meta.url));
const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
assert.equal(hash(input), receipt.projectSha256);
assert.deepEqual(receipt.checks, ['project', 'manifest', 'package', 'module', 'lifecycle']);
const archive = Buffer.from(receipt.packageBase64, 'base64');
assert.equal(archive.length, receipt.packageBytes);
assert.ok(archive.length < 512 * 1024);
assert.equal(hash(archive), receipt.packageSha256);
const zip = await JSZip.loadAsync(archive, { checkCRC32: true });
const renderer = await zip.file('main.js').async('nodebuffer');
assert.equal(hash(renderer), '6d1049308f5f7580210704ce48a86e8ec323ae38ad07a9229bca7930fad0b640');
await mkdir(screenshotsDir, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.MADAR_CHROME_BIN || undefined });
try {
  const context = await browser.newContext({
    offline: true, serviceWorkers: 'block', viewport: { width: 1920, height: 1080 },
  });
  let requests = 0;
  await context.route(/^https?:/, route => { requests++; return route.abort(); });
  const page = await context.newPage();
  await page.setContent(`<meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; script-src blob:; style-src 'unsafe-inline'; img-src blob: data:;
    connect-src 'none'; font-src data: blob:">
    <style>html,body{margin:0;background:transparent} aside{display:block;position:absolute;inset:0}
    aside[hidden]{display:none} ograf-qa-receiver{display:block;width:1920px;height:1080px}</style>`);
  await page.evaluate(async ({ code, baseline }) => {
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const { default: Graphic } = await import(url);
    customElements.define('ograf-qa-receiver', Graphic);
    const viewport = { width: 1920, height: 1080 };
    let pending = null;
    let loading = null;
    let active = null;
    let expiryTimer;
    let releaseStop = null;
    let cleanup = null;
    let failLoad;
    let failedPlayCalls = 0;
    let blockedResult;
    const detach = instance => { if (instance) instance.layer.remove(); };
    const dispose = instance => { if (instance) void Promise.resolve().then(() => instance.graphic.dispose()).catch(() => {}); };
    window.qa = {
      async stage(data, id, delayedFailure = false) {
        const layer = document.createElement('aside');
        layer.hidden = !baseline;
        const graphic = document.createElement('ograf-qa-receiver');
        layer.append(graphic);
        document.body.append(layer);
        const item = { layer, graphic, id };
        if (delayedFailure) {
          graphic.load = () => new Promise(resolve => { failLoad = resolve; });
          graphic.playAction = async () => { failedPlayCalls++; return { statusCode: 200 }; };
        }
        detach(loading);
        dispose(loading);
        loading = item;
        try {
          const answer = await graphic.load({
            renderType: 'realtime',
            renderCharacteristics: { resolution: viewport, frameRate: 25, accessToPublicInternet: false },
            data,
          });
          if (answer.statusCode !== 200 || loading !== item) throw new Error('Staging failed or was cancelled');
        } catch (error) {
          if (loading === item) {
            loading = null;
            detach(item);
            dispose(item);
          }
          throw error;
        }
        const priorReady = pending;
        loading = null;
        pending = item;
        detach(priorReady);
        dispose(priorReady);
      },
      async take(id, durationMs) {
        if (durationMs !== undefined && (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > 60000)) {
          throw new Error('Invalid rehearsal duration');
        }
        const item = pending;
        if (!item || item.id !== id) throw new Error('Not ready: no staged item matches Take');
        const answer = await item.graphic.playAction({ goto: 0 });
        if (answer.statusCode !== 200 || pending !== item) throw new Error('Take failed or was cancelled');
        const old = active;
        detach(old);
        active = item;
        pending = null;
        active.layer.hidden = false;
        clearTimeout(expiryTimer);
        expiryTimer = durationMs === undefined ? undefined : setTimeout(() => {
          if (active !== item) return;
          active = null;
          expiryTimer = undefined;
          detach(item);
          void Promise.resolve().then(() => item.graphic.stopAction({})).catch(() => {}).finally(() => dispose(item));
        }, durationMs);
        dispose(old);
      },
      startFailingStage(data, id) {
        blockedResult = this.stage(data, id, true).then(() => 'unexpected success', error => error.message);
      },
      finishFailingStage() {
        if (!failLoad) throw new Error('No pending failure');
        failLoad({ statusCode: 500 });
        return blockedResult;
      },
      playCount() { return failedPlayCalls; },
      // The receiver must remove the active layer without waiting for a renderer ACK.
      clearWithFailedStop() {
        const old = active;
        const staged = pending;
        const inFlight = loading;
        if (!old) throw new Error('No active layer');
        old.graphic.stopAction = () => new Promise(resolve => { releaseStop = resolve; });
        clearTimeout(expiryTimer);
        expiryTimer = undefined;
        active = null;
        pending = null;
        loading = null;
        detach(old);
        detach(staged);
        dispose(staged);
        detach(inFlight);
        dispose(inFlight);
        cleanup = old.graphic.stopAction({}).finally(() => dispose(old));
      },
      finishFailedStop() {
        releaseStop({ statusCode: 500 });
        return cleanup;
      },
    };
  }, { code: renderer.toString('utf8'), baseline: process.env.MADAR_QA_UNSAFE_BASELINE === '1' });

  async function capture(name) {
    const bytes = await page.screenshot({ omitBackground: true });
    await writeFile(join(screenshotsDir, name + '.png'), bytes);
    const { guestAlpha, ...counts } = await page.evaluate(async encoded => {
      const raw = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([raw], { type: 'image/png' }));
      const { width, height } = bitmap;
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      const { data } = context.getImageData(0, 0, width, height);
      let guest = 0;
      let role = 0;
      const guestAlpha = [];
      for (let n = 0, i = 3; i < data.length; n++, i += 4) {
        const alpha = data[i];
        const y = Math.floor(n / width);
        if (y >= 718) role += Number(alpha !== 0);
        else guest += Number(alpha !== 0);
        if (alpha && y >= 570 && y < 718) guestAlpha.push(n, alpha);
      }
      return { guest, role, guestAlpha };
    }, bytes.toString('base64'));
    return { ...counts, guestHash: hash(JSON.stringify(guestAlpha)) };
  }

  const first = { guest: 'مريم أمين', role: 'مراسلة' };
  const second = { guest: 'سليم نادر' };
  await page.evaluate(data => window.qa.stage(data, 'A'), first);
  const before = await capture('before-take');
  assert.equal(before.guest + before.role, 0, 'A staged graphic must not appear before Take');
  await page.evaluate(() => window.qa.take('A'));
  const onA = await capture('item-a');
  assert.ok(onA.guest > 0 && onA.role > 0);

  await page.evaluate(data => window.qa.stage(data, 'B'), second);
  const stagedB = await capture('staged-b');
  assert.deepEqual(stagedB, onA, 'Staging another item must not alter active output');
  await page.evaluate(() => window.qa.startFailingStage({ guest: 'لا تعرض هذا الاسم' }, 'C'));
  await assert.rejects(page.evaluate(() => window.qa.take('C')), /No staged item|Not ready/);
  assert.equal(await page.evaluate(() => window.qa.playCount()), 0, 'Do not call play while the item is loading');
  assert.deepEqual(await capture('while-c-load-pending'), onA);
  assert.match(await page.evaluate(() => window.qa.finishFailingStage()), /Staging failed/);
  await assert.rejects(page.evaluate(() => window.qa.take('C')), /No staged item|Not ready/);
  assert.equal(await page.evaluate(() => window.qa.playCount()), 0, 'Do not call play following a failed load');
  assert.deepEqual(await capture('after-c-load-failed'), onA);
  await page.evaluate(() => window.qa.take('B'));
  const onB = await capture('item-b');
  assert.ok(onB.guest > 0);
  assert.notEqual(onB.guestHash, onA.guestHash);
  assert.equal(onB.role, 0, 'The first item role must not carry into the second item');
  await page.evaluate(() => window.qa.clearWithFailedStop());
  const awaitingStop = await capture('cleared-before-stop-response');
  assert.equal(awaitingStop.guest + awaitingStop.role, 0, 'Clear must not wait for a Stop response');
  const failed = await page.evaluate(() => window.qa.finishFailedStop());
  assert.equal(failed.statusCode, 500);
  const cleared = await capture('cleared-after-failed-stop');
  assert.deepEqual(cleared, awaitingStop, 'A failed Stop must not restore visible output');
  await page.evaluate(data => window.qa.stage(data, 'A'), first);
  const restaged = await capture('restaged-without-take');
  assert.equal(restaged.guest + restaged.role, 0, 'Restaging after Clear must not resume visible output');
  // Use the receiver's actual timer while the browser is offline. Wait on
  // visibility transitions instead of asserting at a wall-clock boundary.
  await page.evaluate(() => window.qa.take('A', 2000));
  assert.deepEqual(await capture('timed-a-visible'), onA);
  await page.waitForFunction(() => !document.querySelector('aside:not([hidden])'),
    null, { timeout: 4500 });
  const timedAExpired = await capture('timed-a-expired-offline');
  assert.deepEqual(timedAExpired, awaitingStop,
    'A must clear at its local deadline without contacting Madar');

  const replacement = await page.evaluate(async ({ first, second }) => {
    await window.qa.stage(first, 'A');
    await window.qa.take('A', 2000);
    const aTaken = performance.now();
    await window.qa.stage(second, 'B');
    await window.qa.take('B', 6000);
    return performance.now() - aTaken;
  }, { first, second });
  assert.ok(replacement < 1500, 'B must replace A before its deadline');
  await page.waitForTimeout(2200);
  const timedBSurvived = await capture('timed-b-survives-a-expiry');
  assert.deepEqual(timedBSurvived, onB,
    'An expired timer belonging to A must not clear B');
  await page.waitForFunction(() => !document.querySelector('aside:not([hidden])'),
    null, { timeout: 6500 });
  const timedBExpired = await capture('timed-b-expired');
  assert.deepEqual(timedBExpired, awaitingStop);
  assert.equal(requests, 0);
  console.log(JSON.stringify({ before, onA, stagedB, onB, cleared, restaged, timedAExpired, timedBSurvived, timedBExpired, requests }));
} finally {
  await browser.close();
}
