// node --test tools/playout/deskCue.test.mjs
// Exercise the operator page with a controllable IPC bridge and no output engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { freshState } from './model.mjs';

test('manual CUE locks AUTO and TAKE until a new preparation or rejection', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (!/^[\w-]+\.(html|css|mjs)$/.test(path)) return route.abort();
    await route.fulfill({
      contentType: path.endsWith('.mjs') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html',
      body: await readFile(new URL(path, import.meta.url)),
    });
  });
  const state = freshState();
  state.lists[0].rows = ['first','same','other'].map(id => ({
    id, title:id, kind:'image', src:'/synthetic.png', inSec:0, outSec:10, duration:10, end:'next',
  }));
  await page.addInitScript(data => {
    window.sent = [];
    window.desk = {
      training: () => false, language: lang => lang || 'ar',
      layouts: () => ({ preferred:'factory', custom:[] }), load: () => data, save: async () => true,
      onReport: fn => { window.emit = fn; },
      onTransport() {}, onOutput() {}, onSchedule() {}, onCache() {},
      command: async cmd => {
        window.sent.push(cmd);
        if (window.rejectNext === 'throw') throw Error('dispatch rejected');
        if (window.rejectNext === 'delay') return new Promise(resolve => { window.finish = resolve; });
        return !window.rejectNext;
      },
    };
  }, state);
  await page.goto('https://madar.test/index.html');
  await page.waitForFunction(() => typeof window.emit === 'function', undefined, { timeout:3000 });
  const report = changes => page.evaluate(changes => window.emit({
    state:'playing', currentId:'first', position:1, cueId:'same', cueAuto:false, cueState:'ready',
    cueToken:'original', mayOverrideEnd:true, autoTake:false, meters:[0,0], ...changes,
  }), changes);
  const cue = (index = 2, reject = false) => page.evaluate(([index, reject]) => {
    window.rejectNext = reject;
    document.querySelector('#rows tr:nth-child(' + index + ') [data-act=cue]').click();
    const locked = document.querySelector('#autoTake').disabled && document.querySelector('#take').disabled;
    document.querySelector('#autoTake').click();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { code:'F9', bubbles:true }));
    return locked;
  }, [index, reject]);
  const locks = () => page.evaluate(() => ['autoTake', 'take'].map(id => document.getElementById(id).disabled));
  await report({ cueAuto:true, autoTake:true });
  assert.equal(await cue(), true, 'same turn as manual CUE');
  await report({ cueAuto:true, autoTake:true });
  assert.deepEqual(await locks(), [true,true], 'in-flight old snapshot');
  await page.locator('#language').click();
  assert.deepEqual(await locks(), [true,true], 'language changes are not engine acknowledgements');
  assert.match(await page.locator('#ready').textContent(), /Preparing/);
  await report({ cueToken:null, cueState:'loading', mayOverrideEnd:false });
  assert.deepEqual(await locks(), [true,true]);
  await report({ cueToken:'replacement' });
  assert.deepEqual(await locks(), [false,false]);
  assert.deepEqual(await page.evaluate(() => window.sent.map(c => c.type)), ['cue'], 'no automatic retries');
  await page.evaluate(() => document.getElementById('autoTake').click());
  assert.deepEqual(await page.evaluate(() => window.sent.at(-1)), { type:'autoTake', cueToken:'replacement', enabled:true });
  for (const rejection of [true, 'throw']) {
    assert.equal(await cue(2, rejection), true);
    assert.deepEqual(await locks(), [false,false], 'dispatch failed, original report remains current');
  }
  await cue(2, 'delay');
  await cue(3);
  await page.evaluate(() => window.finish(false));
  assert.deepEqual(await locks(), [true,true], 'late rejection cannot unlock a newer request');
  await report({ cueToken:'prior-in-flight' });
  assert.deepEqual(await locks(), [true,true], 'earlier preparation cannot release a later request for another row');
  await report({ cueId:'other', cueState:'error', cueToken:null, mayOverrideEnd:false });
  assert.deepEqual(await locks(), [true,true]);
  await report({ cueToken:'recovered', mayOverrideEnd:false });
  assert.deepEqual(await locks(), [true,false], 'recovered under engine AUTO restrictions');
  await cue(3);
  await report({ state:'idle', currentId:null, cueId:null, cueState:'empty', cueToken:null, mayOverrideEnd:false });
  await report({ cueToken:'auto-after-stop', cueAuto:true });
  assert.deepEqual(await locks(), [false,false], 'stop cleared pending CUE');
  await report({ cueToken:'scheduled', cueAuto:true, scheduledTail:true, mayOverrideEnd:false });
  await cue(3);
  await report({ cueToken:'scheduled', cueAuto:true, scheduledTail:true, mayOverrideEnd:false });
  assert.deepEqual(await locks(), [true,true], 'old scheduled snapshot cannot unlock TAKE');
  await report({ cueToken:'next-slot', cueAuto:true, scheduledTail:true, mayOverrideEnd:false });
  assert.deepEqual(await locks(), [true,false], 'new scheduled cue uses normal engine restrictions');
  assert.ok((await page.evaluate(() => window.sent.slice(2))).every(c => c.type === 'cue'));
  assert.deepEqual(errors, []);
});
