// node --test tools/playout/deskCue.test.mjs
// Exercise the operator page with a controllable IPC bridge and no output engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { freshState } from './model.mjs';

async function openDesk(t, kind = 'image') {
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
    id, title:id, kind, src:kind === 'image' ? '/synthetic.png' : '/synthetic.mp4', inSec:0, outSec:10, duration:10, end:'next',
  }));
  await page.addInitScript(data => {
    window.sent = [];
    window.desk = {
      training: () => false, language: lang => lang || 'ar',
      layouts: () => ({ preferred:'factory', custom:[] }), load: () => window.saved || data,
      save: async state => { window.saves = (window.saves || 0) + 1; window.saved = structuredClone(state); return true; },
      playlistStorage: async (action,id) => {
        (window.storageCalls ||= []).push([action,id]);
        return { folder:action === 'pick' ? 'Studio backup' : '', backups:[{id:'local',at:1700000000000}] };
      },
      onReport: fn => { window.emit = fn; },
      onTransport() {}, onOutput() {}, onSchedule: fn => { window.showPlan = fn; }, onCache() {},
      command: async cmd => {
        window.sent.push(cmd);
        if (window.rejectNext === 'throw') throw Error('dispatch rejected');
        if (window.rejectNext === 'delay') return new Promise(resolve => { window.finish = resolve; });
        return !window.rejectNext;
      },
    };
  }, state);
  await page.goto('https://madar.test/index.html');
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true', undefined, { timeout:3000 });
  return { page, errors };
}

test('clock reflects AUTO and guards recovery while active or armed, including an already open dialog',async t=>{
  const {page, errors} = await openDesk(t);
  page.setDefaultTimeout(3000);
  await page.setViewportSize({width:900,height:580});
  await page.locator('#rows tr:last-child td:nth-child(2)').click();
  await page.evaluate(()=>window.emit({state:'playing',currentId:'first',position:3,cueId:'same',
    cueState:'ready',cueToken:'ready',autoTake:true}));
  await page.waitForSelector('#timing[data-mode=start]');
  assert.match(await page.locator('#timing').getAttribute('title'),/other/);
  await page.locator('#playlistBackups').click();
  assert.equal(await page.locator('#backupPanel').count(),0);
  const before = await page.evaluate(()=>window.saves);
  await page.keyboard.press('Control+s');
  assert.equal(await page.evaluate(()=>window.saves),before);
  await page.evaluate(()=>window.emit({state:'idle'}));
  await page.locator('#playlistBackups').click();
  await page.locator('#backupPick').click();
  assert.match(await page.locator('#backupLocation').textContent(),/Studio backup/);
  const priorSave = await page.evaluate(()=>window.saves);
  await page.locator('#saveNow').click();
  await page.waitForFunction(n=>window.saves===n+1,priorSave);
  await page.evaluate(()=>window.showPlan({armed:true,events:[],recent:[]}));
  await page.locator('[data-recover=local]').click();
  assert.match(await page.locator('#problem').textContent(), /الجدولة/);
  assert.equal(await page.evaluate(()=>window.storageCalls.some(([action])=>action==='recover')),false);
  await page.locator('#close').click();
  await page.locator('#language').click();
  await page.locator('#playlistBackups').click();
  assert.equal(await page.locator('#backupPanel').count(),0);
  await page.evaluate(()=>window.showPlan({armed:false,events:[],recent:[]}));
  await page.locator('#playlistBackups').click();
  assert.equal(await page.locator('#title').textContent(),'Autosave and recovery');
  await page.locator('[data-recover=local]').click();
  assert.deepEqual(await page.evaluate(()=>window.storageCalls.at(-1)),['recover','local']);
  assert.deepEqual(errors,[]);
});

test('the selected video editor fits the small laptop display and all actions remain reachable in both languages', async t => {
  const { page, errors } = await openDesk(t, 'video');
  await page.setViewportSize({ width:900, height:580 });
  for (const lang of ['ar','en']) {
    if (lang === 'en') await page.locator('#language').click();
    await page.locator('#itemEdit').click();
    const geometry = await page.locator('#modal').evaluate(dialog => {
      const rect = dialog.getBoundingClientRect();
      return {
        inside:rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth,
        canScroll:['auto','scroll'].includes(getComputedStyle(dialog).overflowY),
        fits:dialog.scrollWidth <= dialog.clientWidth + 1,
      };
    });
    assert.deepEqual(geometry, {inside:true, canScroll:true, fits:true},lang + ' ' + JSON.stringify(geometry));
    for (const selector of ['#row-group','#row-category','#markIn','#prepare','#deleteRow','#editor .primary']) {
      await page.locator(selector).click({trial:true, timeout:2000});
    }
    await page.locator('#close').click();
  }
  assert.deepEqual(await page.evaluate(() => window.sent), []);
  assert.deepEqual(errors, []);
});

test('selected item controls track the visible row, preserve its source on skip and remove only the playlist reference', async t => {
  const { page, errors } = await openDesk(t);
  const click = selector => page.locator(selector).click({ timeout:3000 });
  const saved = () => page.evaluate(() => window.saved.lists[0].rows.map(({id,disabled,src}) => [id,!!disabled,src]));
  const checkWidth = async () => {
    for (const [width,height] of [[900,620],[1024,700],[1366,768]]) {
      await page.setViewportSize({width,height});
      assert.equal(await page.locator('#itemTools').evaluate(el => el.scrollWidth <= el.clientWidth + 1),true);
      assert.ok(await page.locator('#itemTitle').evaluate(el => el.clientWidth > 0));
    }
  };
  await checkWidth();
  assert.equal(await page.locator('#itemTitle').textContent(), 'first');
  await click('#itemDown');
  assert.equal(await page.locator('#itemNumber').textContent(), '02');
  assert.equal(await page.locator('#rows tr:nth-child(2)').getAttribute('aria-selected'),'true');
  await click('#itemToggle');
  assert.deepEqual((await saved())[1], ['first',true,'/synthetic.png']);
  assert.equal(await page.locator('#rows tr.skipped .status').textContent(), 'معطّلة');
  assert.equal(await page.locator('#cue').isDisabled(),true);
  assert.equal(await page.locator('#rows tr.skipped [data-act=cue]').isDisabled(),true);
  assert.equal(await page.locator('#itemToggle').textContent(), 'إعادة التفعيل');
  await click('#language');
  await checkWidth();
  assert.equal(await page.locator('#itemToggle').textContent(), 'Re-enable');
  await click('#itemToggle');
  assert.deepEqual((await saved())[1], ['first',false,'/synthetic.png']);
  await click('#itemEdit');
  assert.equal(await page.locator('#rowName').inputValue(), 'first');
  await click('#close');
  await page.locator('#query').fill('same');
  assert.equal(await page.locator('#itemTools button:enabled').count(), 0);
  assert.equal(await page.locator('#itemTitle').textContent(), 'Select an item in the results');
  await click('#rows tr td:nth-child(2)');
  assert.equal(await page.locator('#itemTitle').textContent(), 'same');
  assert.equal(await page.locator('#itemDown').isDisabled(), true);
  await click('#itemRemove');
  assert.deepEqual(await saved(), [['first',false,'/synthetic.png'],['other',false,'/synthetic.png']]);
  assert.equal(await page.locator('#itemTools button:enabled').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.sent), []);
  assert.deepEqual(errors, []);
});

test('group and category suggestions, exact filters and search keep Arabic labels, safe rendering and rundown order', async t => {
  const { page, errors } = await openDesk(t);
  const click = selector => page.locator(selector).click({ timeout:3000 });
  const ids = () => page.locator('#rows tr').evaluateAll(rows => rows.map(row => row.dataset.id));
  const group = 'نشرة المساء', category = '<b>News</b>';
  assert.equal(await page.locator('#itemFilter').isVisible(), false);
  await click('#itemEdit');
  assert.match(await page.locator('#editor').textContent(), /المجموعة/);
  await page.locator('#row-group').fill('  ' + group + ' ');
  await page.locator('#row-category').fill(category);
  await click('#editor .primary');
  assert.deepEqual(await page.locator('#rows .rowTag').allTextContents(), [group, category]);
  assert.equal(await page.locator('#rows .rowTag b').count(), 0);
  await click('#rows tr:nth-child(2) [data-act=edit]');
  assert.equal(await page.locator('#options-group option').getAttribute('value'), group);
  assert.equal(await page.locator('#options-category option').getAttribute('value'), category);
  await page.locator('#row-group').fill(group);
  await page.locator('#row-category').fill('Sport');
  await click('#editor .primary');
  await click('#language');
  await click('#itemFilter');
  assert.match(await page.locator('#title').textContent(), /Filter by group and category/);
  assert.equal(await page.locator('#filter-group option').count(), 2);
  await page.locator('#filter-group').selectOption(group);
  await click('#filterForm .primary');
  assert.deepEqual(await ids(), ['first','same']);
  assert.equal(await page.locator('#itemUp').isDisabled(), true);
  await click('#itemFilter');
  await page.locator('#filter-category').selectOption(category);
  await click('#filterForm .primary');
  assert.deepEqual(await ids(), ['first']);
  assert.equal(await page.locator('#itemTools button:enabled').count(),0);
  await click('#itemFilter');
  await click('#clearTags');
  assert.deepEqual(await ids(), ['first','same','other']);
  await page.locator('#query').fill('sport');
  assert.deepEqual(await ids(), ['same']);
  await page.locator('#query').fill('نَشرة');
  assert.deepEqual(await ids(), ['first','same']);
  const rows = await page.evaluate(() => window.saved.lists[0].rows);
  assert.deepEqual(rows.map(r => r.id), ['first','same','other']);
  assert.equal(rows[0].group, group);
  assert.equal(rows[0].category, category);
  assert.deepEqual(await page.evaluate(() => window.sent), []);
  assert.deepEqual(errors, []);
});

test('selected controls lock on pending CUE, staged, live and scheduled items and reject stale pointer actions', async t => {
  const { page, errors } = await openDesk(t);
  const count = () => page.locator('#itemTools button:enabled').count();
  await page.evaluate(() => {
    document.querySelector('#itemRemove').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
    document.querySelector('#rows tr:nth-child(2) td').click();
    document.querySelector('#itemRemove').dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}));
  });
  assert.equal(await page.locator('#rows tr').count(),3);
  await page.locator('#cue').click();
  assert.equal(await count(), 0);
  await page.evaluate(() => window.emit({state:'playing',currentId:'first',position:0,cueId:'same',cueToken:'ready-1',cueState:'ready'}));
  assert.equal(await count(), 0);
  assert.equal(await page.locator('#take').isEnabled(),true);
  await page.locator('#rows tr:first-child td:nth-child(2)').click();
  assert.equal(await count(), 0);
  assert.equal(await page.locator('#itemState').textContent(),'ON AIR');
  await page.locator('#rows tr:last-child td:nth-child(2)').click();
  assert.equal(await page.locator('#itemRemove').isEnabled(),true);
  assert.equal(await page.locator('#itemUp').isDisabled(),true);
  await page.evaluate(async () => window.showPlan({armed:true,recent:[],events:[{listId:(await window.desk.load()).activeId}]}));
  assert.equal(await count(), 0);
  assert.deepEqual(await page.evaluate(() => window.sent.map(c=>c.type)),['cue']);
  assert.deepEqual(errors, []);
});

test('picker distinguishes cancellation from inaccessible files and protects the editor on failure', async t => {
  const { page, errors } = await openDesk(t);
  const message = () => page.locator('#message').textContent();
  const before = await message();
  await page.evaluate(async () => {
    window.desk.openFiles = async withCount => withCount ? { files:[], selected:0 } : [];
    await document.getElementById('open').onclick();
  });
  assert.equal(await message(), before);
  await page.evaluate(async () => {
    window.desk.openFiles = async withCount => withCount ? { files:[], selected:2 } : [];
    await document.getElementById('open').onclick();
  });
  assert.match(await message(), /اتصال قرص الشبكة/);
  await page.locator('#language').click();
  await page.evaluate(async () => {
    window.desk.dropFiles = async () => { throw Error('sensitive-path'); };
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['x'], 'sample.mp4'));
    await document.ondrop({ dataTransfer, target:document.body, preventDefault() {} });
  });
  assert.match(await message(), /network drive connection/);
  assert.doesNotMatch(await message(), /sensitive-path/);
  await page.locator('#rows tr:first-child [data-act=edit]').click();
  await page.locator('#rowName').fill('Uncommitted changes');
  await page.locator('#replace').click();
  assert.match(await page.locator('#problem').textContent(), /Could not open/);
  assert.equal(await page.locator('#rowName').inputValue(), 'Uncommitted changes');
  assert.equal(await page.locator('#rows tr').count(), 3);
  assert.deepEqual(errors, []);
});

test('partial selection, decode error and timeout are distinct. Transcode is manual and never takes a clip', async t => {
  const { page, errors } = await openDesk(t);
  await page.locator('#language').click();
  await page.evaluate(async () => {
    window.cacheJobs = [];
    window.desk.cache = async request => {
      window.cacheJobs.push(request);
      return { ok:false, error:'يلزم تثبيت FFmpeg لتهيئة هذا الملف.' };
    };
    const originalCreate = document.createElement.bind(document);
    const originalTimeout = window.setTimeout;
    window.setTimeout = (callback, ms, ...args) => originalTimeout(callback, ms === 8000 ? 20 : ms, ...args);
    document.createElement = (...args) => {
      const element = originalCreate(...args);
      if (args[0] === 'video') Object.defineProperty(element, 'src', { set(value) {
        if (value === 'unsupported') queueMicrotask(() => element.onerror());
      } });
      return element;
    };
    window.pick = async (src, selected) => {
      window.desk.openFiles = async () => ({ files:[{ src, kind:'video', title:'item' }], selected });
      await document.getElementById('open').onclick();
    };
    await window.pick('unsupported', 2);
  });
  const message = () => page.locator('#message').textContent();
  assert.match(await message(), /Files skipped: 1/);
  assert.match(await message(), /Could not decode/);
  assert.equal(await page.locator('#rows tr').count(), 4);
  assert.deepEqual(await page.evaluate(() => window.cacheJobs), []);
  const prepare = page.locator('#rows tr:last-child [data-act=prepare]');
  assert.match(await prepare.getAttribute('title'), /Transcode a local copy/);
  await prepare.click();
  assert.match(await message(), /Install FFmpeg/);
  assert.deepEqual(await page.evaluate(() => window.cacheJobs.map(j => [j.action,j.src])), [['prepare','unsupported']]);
  await page.evaluate(() => window.pick('slow', 1));
  assert.match(await message(), /timed out/);
  assert.equal(await page.evaluate(() => window.cacheJobs.length), 1);
  assert.deepEqual(await page.evaluate(() => window.sent), []);
  assert.deepEqual(errors, []);
});

test('manual CUE locks AUTO and TAKE until a new preparation or rejection', async t => {
  const { page, errors } = await openDesk(t);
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
