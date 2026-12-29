// node --test tools/playout/deskCue.test.mjs
// Exercise the operator page with a controllable IPC bridge and no output engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { freshState } from './model.mjs';

async function openDesk(t, kind = 'image', overrides = [], withFonts = false) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const font=withFonts && /^assets\/ibm-(400|600)\.woff2$/.exec(path);
    if (font) return route.fulfill({
      contentType:'font/woff2',
      body:await readFile(new URL('../../node_modules/@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-'+font[1]+'-normal.woff2',import.meta.url)),
    });
    if (!/^[\w-]+\.(html|css|mjs)$/.test(path)) return route.abort();
    await route.fulfill({
      contentType: path.endsWith('.mjs') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html',
      body: await readFile(new URL(path, import.meta.url)),
    });
  });
  const state = freshState();
  const ids = ['first','same','other'];
  state.lists[0].rows = Array.from({length:Math.max(ids.length,overrides.length)},(_,index) => {
    const id = ids[index] ?? 'item-'+index;
    return {id, title:id, kind, src:kind === 'image' ? '/synthetic.png' : '/synthetic.mp4',
      inSec:0, outSec:10, duration:10, end:'next', ...overrides[index]};
  });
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

test('multiple playlist selection moves runs with arrows, packs in list order on drop and clears without a transport action', async t => {
  const { page, errors } = await openDesk(t,'image',Array.from({length:7},(_,i)=>({id:String(i+1)})));
  page.setDefaultTimeout(4000);
  await page.setViewportSize({width:900,height:580});
  const ids = (suffix='') => page.locator('#rows tr'+suffix).evaluateAll(rows=>rows.map(el=>el.dataset.id));
  const picked = () => ids('[aria-selected=true]');
  const title = id => page.locator('#rows tr[data-id="'+id+'"] td[data-field=title]');
  await title(2).click();
  await title(4).click({modifiers:['Shift']});
  assert.deepEqual(await picked(),['2','3','4']);
  await page.keyboard.press('Shift+ArrowUp');
  assert.deepEqual(await picked(),['2','3']);
  await page.keyboard.press('Shift+ArrowDown');
  assert.deepEqual(await picked(),['2','3','4']);
  assert.equal(await page.locator('#batchCount').textContent(),'3');
  for (const id of ['cue','trim','itemEdit','itemLink','itemToggle','itemRemove','itemEnd']) {
    assert.equal(await page.locator('#'+id).isDisabled(),true,id);
  }
  await page.locator('#itemUp').click();
  assert.deepEqual(await ids(),['2','3','4','1','5','6','7']);
  assert.equal(await page.locator('#itemUp').isDisabled(),true);
  await page.locator('#itemDown').click();
  assert.deepEqual(await ids(),['1','2','3','4','5','6','7']);
  await title(3).click({modifiers:['Control']});
  assert.deepEqual(await picked(),['2','4']);
  await page.locator('#itemDown').click();
  assert.deepEqual(await ids(),['1','3','2','5','4','6','7']);
  await page.locator('#itemUp').click();
  for (const lang of ['ar','en']) {
    if (lang==='en') await page.locator('#language').click();
    assert.equal(await page.locator('#makeLoop').textContent(),lang==='en'?'Loop range':'تكرار المجموعة');
    for (const [width,height] of [[1366,768],[900,580]]) {
      await page.setViewportSize({width,height});
      assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('#batchTools,#itemTools,#quickBar')]
        .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.id)),[],lang+' '+width);
      await page.locator('#clearBatch').click({trial:true});
      await page.locator('#itemDown').click({trial:true});
    }
  }
  // Pick the later item first. The drop must preserve the order in the rundown.
  await title(4).click();
  await title(2).click({modifiers:['Control']});
  await title(4).dragTo(title(5), {targetPosition:{x:10,y:3}});
  assert.deepEqual(await ids(),['1','3','2','4','5','6','7']);
  assert.deepEqual(await picked(),['2','4']);
  await page.waitForFunction(()=>window.saved?.lists[0].rows[2].id==='2' && window.saved.lists[0].rows[3].id==='4');
  await page.locator('#clearBatch').click();
  assert.deepEqual(await picked(),['2']);
  assert.equal(await page.locator('#batchTools').isHidden(),true);
  await page.locator('#rows tr[data-id="5"]').focus();
  await page.keyboard.press('Control+Space');
  assert.deepEqual(await picked(),['2','5']);
  await page.keyboard.press('Escape');
  assert.deepEqual(await picked(),['5']);
  assert.equal(await page.locator('#itemEdit').isEnabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('multiple playlist selection respects filters and cannot reorder through prepared, live or scheduled rows',async t=>{
  const {page,errors}=await openDesk(t,'image',Array.from({length:7},(_,i)=>({id:String(i+1),title:'item '+(i+1)})));
  page.setDefaultTimeout(4000);
  const title = id => page.locator('#rows tr[data-id="'+id+'"] td[data-field=title]');
  const count = () => page.locator('#rows tr[aria-selected=true]').count();
  const blocked = async () => {
    assert.equal(await page.locator('#itemUp').isDisabled(),true);
    assert.equal(await page.locator('#itemDown').isDisabled(),true);
  };
  await title(4).click();
  await title(5).click({modifiers:['Shift']});
  await page.locator('#query').fill('item');
  assert.equal(await page.locator('#batchTools').isHidden(),true);
  assert.equal(await count(),1);
  await title(6).click({modifiers:['Control']});
  assert.equal(await count(),1);
  await blocked();
  await page.locator('#query').clear();
  assert.equal(await count(),1);
  await title(4).click();
  await title(5).click({modifiers:['Shift']});
  await page.evaluate(()=>window.emit({state:'playing',position:0,currentId:'3',cueId:'6',cueState:'ready',cueToken:'protected'}));
  assert.equal(await count(),2);
  await blocked();
  await title(4).dragTo(title(2));
  await title(5).dragTo(title(7));
  await title(3).click({modifiers:['Control']});
  await title(6).click({modifiers:['Shift']});
  assert.equal(await count(),2);
  await page.evaluate(async()=>{
    window.emit({state:'idle'});
    window.showPlan({armed:true,recent:[],events:[{listId:(await window.desk.load()).activeId}]});
  });
  await blocked();
  assert.equal(await page.locator('#rows tr[draggable=true]').count(),0);
  assert.deepEqual(await page.locator('#rows tr').evaluateAll(items=>items.map(r=>r.dataset.id)),['1','2','3','4','5','6','7']);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('multiple playlist selection keeps a loop intact and freezes movement during an active range in both languages',async t=>{
  const {page,errors}=await openDesk(t,'image',Array.from({length:7},(_,i)=>({id:String(i+1),title:'item '+(i+1)})));
  page.setDefaultTimeout(4000);
  await page.setViewportSize({width:900,height:580});
  const title = id => page.locator('#rows tr[data-id="'+id+'"] td[data-field=title]');
  await title(2).click();
  await title(4).click({modifiers:['Shift']});
  await page.locator('#makeLoop').click();
  assert.equal(await page.locator('#rangeStart').inputValue(),'2');
  assert.equal(await page.locator('#rangeEnd').inputValue(),'4');
  await page.locator('#rangeInfinite').check();
  await page.locator('#saveRange').click();
  await page.waitForFunction(()=>window.saved?.lists[0].loops?.length===1);
  assert.equal(await page.locator('#batchTools').isHidden(),true);
  await title(3).click();
  assert.equal(await page.locator('#itemUp').isDisabled(),true);
  assert.equal(await page.locator('#itemDown').isDisabled(),true);
  await title(4).click({modifiers:['Shift']});
  assert.equal(await page.locator('#itemUp').isDisabled(),true);
  assert.equal(await page.locator('#itemDown').isDisabled(),true);
  await title(2).click({modifiers:['Control']});
  await page.locator('#itemDown').click();
  await page.waitForFunction(()=>window.saved?.lists[0].rows[1].id==='5');
  const loop = await page.evaluate(()=>window.saved.lists[0].loops[0]);
  assert.deepEqual(loop.rowIds,['2','3','4']);
  await page.evaluate(range=>window.emit({state:'playing',position:1,currentId:'2',currentRange:{...range,pass:1}}),loop);
  for (const lang of ['ar','en']) {
    if (lang==='en') await page.locator('#language').click();
    for (const [width,height] of [[1366,768],[900,580]]) {
      await page.setViewportSize({width,height});
      assert.equal(await page.locator('#itemUp').isDisabled(),true);
      assert.equal(await page.locator('#itemDown').isDisabled(),true);
      await page.locator('#exitLoop').click({trial:true});
      assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('#quickBar,#itemTools,#batchTools')]
        .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.id)),[],lang+' '+width);
    }
    if (lang==='ar') await page.locator('#clearBatch').click();
  }
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('loop controls store one range, validate overlap, expose passes and exit without cutting the live item',async t=>{
  const {page,errors}=await openDesk(t);
  page.setDefaultTimeout(3500);
  const find=id=>page.locator('#'+id);
  const click=id=>find(id).click();
  await page.setViewportSize({width:900,height:580});
  await click('loops');
  await find('rangeCount').fill('3');
  await find('rangeAfter').selectOption('next');
  assert.match(await find('rangeSummary').innerText(),/01:00/);
  await click('saveRange');
  await page.waitForFunction(()=>window.saved?.lists[0].loops?.length===1);
  const loop=await page.evaluate(()=>window.saved.lists[0].loops[0]);
  assert.deepEqual(loop.rowIds,['first','same']);
  assert.equal(loop.count,3);
  assert.equal(await find('itemToggle').isDisabled(),true);
  assert.equal(await find('itemRemove').isDisabled(),true);
  assert.match(await find('counts').textContent(),/01:10/);
  await click('loops');
  await find('rangePreset').selectOption('');
  await find('rangeStart').selectOption('same');
  await find('rangeEnd').selectOption('other');
  assert(await find('saveRange').isDisabled());
  assert.match(await find('problem').innerText(),/يتداخل/);
  await click('close');
  await click('cue');
  const cmd=await page.evaluate(()=>window.sent.at(-1));
  assert.equal(cmd.row.range.id,loop.id);
  assert.equal(cmd.following.length,2);
  assert.equal(cmd.following[0].range.index,1);
  const playing={state:'playing',currentId:'first',position:3,currentEnd:'next',cueId:'same',cueState:'ready',cueAuto:true,
    currentRange:{...cmd.row.range,pass:2},cueRange:{...cmd.following[0].range,pass:2}};
  await page.evaluate(value=>window.emit(value),playing);
  assert.match(await find('loops').textContent(),/2\/3/);
  await click('exitLoop');
  assert.deepEqual(await page.evaluate(()=>window.sent.at(-1)),{type:'exitRange',id:loop.id,pass:2});
  await page.evaluate(()=>window.emit({state:'idle'}));
  await click('loops');
  await click('unlinkRange');
  await page.waitForFunction(()=>window.saved.lists[0].loops.length===0);
  assert.equal(await find('itemRemove').isEnabled(),true);
  assert.equal(await page.evaluate(()=>window.sent.some(c=>c.type==='take'||c.type==='switch')),false);
  assert.deepEqual(errors,[]);
});

async function savedLoopDesk(t,kind='image') {
  const desk=await openDesk(t,kind);
  const {page}=desk;
  page.setDefaultTimeout(4000);
  await page.locator('#loops').click();
  await page.locator('#rangeAfter').selectOption('next');
  await page.locator('#saveRange').click();
  await page.waitForFunction(()=>window.saved?.lists[0].loops?.length===1);
  return desk;
}

test('loop reservation protects every cut during pending CUE and unlocks after rejection or stop',async t=>{
  const {page,errors}=await savedLoopDesk(t);
  await page.evaluate(()=>{window.rejectNext='delay';});
  await page.locator('#cue').click();
  await page.waitForFunction(()=>!!window.finish);
  await page.locator('#rows tr:nth-child(2) td[data-field=title]').click();
  for (const id of ['itemEdit','trim','open','downloads']) assert.equal(await page.locator('#'+id).isDisabled(),true,id);
  assert.equal(await page.locator('#rows [data-act=edit]').count(),0);
  await page.evaluate(()=>{window.finish(false);window.rejectNext=false;});
  await page.waitForFunction(()=>!document.getElementById('itemEdit').disabled);
  await page.locator('#rows tr:first-child [data-act=cue]').click();
  await page.evaluate(()=>window.emit({state:'idle',cueId:'first',cueState:'ready',cueToken:'ok',cueRange:window.sent.at(-1).row.range}));
  assert.equal(await page.locator('#open').isDisabled(),true);
  assert.equal(await page.locator('#take').isEnabled(),true);
  await page.evaluate(()=>window.emit({state:'idle',cueId:null,cueState:'empty'}));
  assert.equal(await page.locator('#open').isEnabled(),true);
  assert.equal(await page.locator('#itemEdit').isEnabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.sent.map(c=>c.type)),['cue','cue']);
  assert.deepEqual(errors,[]);
});

test('loop reservation prevents a late file inspection from appending an unqueued row to the playlist',async t=>{
  const {page,errors}=await savedLoopDesk(t);
  await page.evaluate(()=>{
    const create=document.createElement.bind(document);
    document.createElement=(tag,...args)=>{
      const el=create(tag,...args);
      if (tag==='img') Object.defineProperty(el,'src',{set(){window.finishInspect=()=>el.onload();}});
      return el;
    };
    window.desk.openFiles=async()=>({selected:1,files:[{title:'late.png',kind:'image',src:'/late.png'}]});
    window.addDone=document.getElementById('open').onclick();
  });
  await page.waitForFunction(()=>!!window.finishInspect);
  await page.locator('#cue').click();
  await page.evaluate(async()=>{
    const cmd=window.sent.at(-1);
    window.emit({state:'playing',position:5,currentId:'first',currentEnd:'next',currentRange:cmd.row.range,
      cueId:'same',cueAuto:true,cueState:'ready',cueToken:'B',cueRange:cmd.following[0].range,autoTake:true,cueEnd:'next'});
    window.finishInspect();
    await window.addDone;
  });
  assert.equal(await page.locator('#open').isDisabled(),true);
  assert.equal(await page.locator('#rows tr').count(),3);
  assert.deepEqual(await page.evaluate(()=>window.saved.lists[0].rows.map(r=>r.id)),['first','same','other']);
  assert.deepEqual(await page.evaluate(()=>window.sent.map(c=>c.type)),['cue']);
  assert.deepEqual(errors,[]);
});

test('loop reservation discards a conversion finishing after CUE without replacing or cancelling the prepared cut',async t=>{
  const {page,errors}=await savedLoopDesk(t,'video');
  await page.evaluate(()=>{
    // The mocked IPC paths are not browser media. Don't let a delayed 404
    // from the independent preview overwrite the conversion status.
    const preview=document.getElementById('preview');
    preview.removeAttribute('src');
    preview.load();
    Object.defineProperty(preview,'src',{set(){}});
    window.desk.cache=()=>new Promise(resolve=>{
      window.finishCache=()=>resolve({ok:true,item:{src:'/transcoded.mp4',kind:'video',title:'new'},digest:'test'});
    });
    const create=document.createElement.bind(document);
    document.createElement=(tag,...args)=>{
      const el=create(tag,...args);
      if (tag==='video') Object.defineProperties(el,{
        src:{set(){queueMicrotask(()=>el.onloadeddata());}},duration:{value:8},videoWidth:{value:1920},
      });
      return el;
    };
  });
  await page.locator('#rows tr:nth-child(2) td[data-field=title]').click();
  await page.locator('#itemPrepare').click();
  await page.waitForFunction(()=>!!window.finishCache);
  await page.locator('#rows tr:first-child [data-act=cue]').click();
  await page.evaluate(()=>{
    const cmd=window.sent.at(-1);
    window.emit({state:'idle',cueId:'first',cueState:'ready',cueToken:'A',cueRange:cmd.row.range});
    window.finishCache();
  });
  await page.waitForSelector('#cancelJob',{state:'hidden'});
  const [sent,saved]=await page.evaluate(()=>[window.sent[0].following[0],window.saved.lists[0].rows[1]]);
  assert.deepEqual([saved.src,saved.inSec,saved.outSec],[sent.src,sent.inSec,sent.outSec]);
  assert.match(await page.locator('#message').textContent(),/محجوزة/);
  assert.equal(await page.locator('#take').isEnabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.sent.map(c=>c.type)),['cue']);
  assert.deepEqual(errors,[]);
});

test('shared end action targets only the selected available item and long timers stay inside the desk',async t=>{
  const {page,errors}=await openDesk(t,'image',[{duration:7215,outSec:7215}]);
  const control=page.locator('#itemEnd');
  await control.focus();
  await control.selectOption('loop');
  await page.waitForFunction(()=>window.saved?.lists[0].rows[0].end==='loop');
  assert.deepEqual(await page.evaluate(()=>window.saved.lists[0].rows.map(r=>r.end)),['loop','next','next']);
  await page.evaluate(()=>window.emit({state:'playing',currentId:'first',position:0,cueId:'same',cueState:'ready'}));
  assert.equal(await control.isDisabled(),true);
  assert.equal(await page.locator('#remaining').innerText(),'02:00:15.0');
  for (const [width,height] of [[900,580],[1366,768],[1920,1000]]) {
    await page.setViewportSize({width,height});
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll(
      '#quickBar,#itemTools,#deviceClock,.controls,.pgm-bar,td.hours'
    )].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.id||el.className)),[],String(width));
  }
  await page.locator('#rows tr:nth-child(2) td[data-field=title]').click();
  assert.equal(await control.isDisabled(),true);
  await page.locator('#rows tr:last-child td[data-field=title]').click();
  assert.equal(await control.isEnabled(),true);
  await control.focus();
  await control.selectOption('hold');
  await page.waitForFunction(()=>window.saved.lists[0].rows[2].end==='hold');
  assert.deepEqual(await page.evaluate(()=>window.saved.lists[0].rows.map(r=>r.end)),['loop','next','hold']);
  assert.deepEqual(errors,[]);
});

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

test('playlist search matches numbers, source names and Arabic labels, and Enter only locates a result', async t=>{
  const {page,errors}=await openDesk(t,'image',[
    {title:'تمهيد'},
    {title:'أخبـارُ النَّشرة',fileName:'نشرة_أخبار_۱۲٣.MOV',group:'التَّقارير',category:'مَحَلِّيَّة'},
    {title:'نشرة مسائية',mediaName:'other.mp4'},
  ]);
  await page.setViewportSize({width:900,height:580});
  const search=page.locator('#query');
  const result=()=>page.locator('#rows tr').evaluateAll(rows=>rows.map(r=>r.dataset.id));
  await page.keyboard.press('Control+f');
  assert(await search.evaluate(el=>document.activeElement===el));
  for (const term of ['#٠٢','۰۲','اخبار النشره','التقارير','محليه','اخبار_123.mov']) {
    await search.fill(term);
    assert.deepEqual(await result(),['same'],term);
    assert.equal(await page.locator('#searchCount').innerText(),'1/3');
  }
  await search.fill('نشره');
  assert.deepEqual(await result(),['same','other']);
  assert.equal(await page.locator('#searchCount').innerText(),'2/3');
  await search.press('Enter');
  assert.equal(await page.locator('#rows tr.located').getAttribute('data-id'),'same');
  assert(await search.evaluate(el=>document.activeElement===el));
  await search.press('Escape');
  assert.deepEqual(await result(),['first','same','other']);
  assert.equal(await page.locator('#searchCount').isVisible(),false);
  await search.fill('unmatched');
  await search.press('Enter');
  assert.equal(await page.locator('#searchCount').innerText(),'0/3');
  await page.locator('#clearSearch').click();
  assert.equal(await search.inputValue(),'');
  assert.equal(await page.locator('#rows tr[aria-selected=true]').getAttribute('data-id'),'same');
  await page.locator('#language').click();
  await search.fill('OTHER.MP4');
  assert.deepEqual(await result(),['other']);
  await page.evaluate(()=>{
    document.getElementById('exitLoop').hidden=false;
    document.getElementById('downloads').hidden=false;
  });
  for (const selector of ['#find','.toolbar','#itemTools','#quickBar'])
    assert(await page.locator(selector).evaluate(el=>el.scrollWidth<=el.clientWidth+1),selector);
  assert(await search.evaluate(input=>input.clientWidth>=46));
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('reveal sends only the selected list and row IDs, explains missing files and labels cache copies',async t=>{
  const {page,errors}=await openDesk(t,'image',[
    {digest:'proxy',originalSrc:'opaque-original',missing:true},
    {digest:'local-copy',originalCached:true},
    {src:''},
  ]);
  await page.evaluate(()=>{
    window.reveals=[];
    window.desk.reveal=async (...args)=>{window.reveals.push(args);return 'offline';};
  });
  const button=page.locator('#itemReveal');
  await page.locator('#language').click();
  assert.match(await button.getAttribute('aria-label'),/original file/i);
  await button.click();
  assert.match(await page.locator('#message').textContent(),/mapped drive/i);
  assert.deepEqual(await page.evaluate(()=>window.reveals),[[await page.evaluate(async()=>(await desk.load()).activeId),'first']]);
  await page.locator('#rows tr:nth-child(2) td[data-field=title]').click();
  assert.match(await button.getAttribute('title'),/local copy/i);
  await page.locator('#rows tr:nth-child(3) td[data-field=title]').click();
  assert(await button.isDisabled());
  assert.match(await button.getAttribute('title'),/link/i);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('group and category suggestions, exact filters and search keep Arabic labels, safe rendering and rundown order', async t => {
  const { page, errors } = await openDesk(t);
  const click = selector => page.locator(selector).click({ timeout:3000 });
  const ids = () => page.locator('#rows tr').evaluateAll(rows => rows.map(row => row.dataset.id));
  const group = 'نشرة المساء', category = '<b>News</b>';
  assert.equal(await page.locator('#itemFilter').isVisible(), true);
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
  assert.match(await page.locator('#title').textContent(), /Groups and filters/);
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

test('grouping visible items preserves playback order, excludes skipped durations and adds files at the exact group boundary', async t => {
  const { page, errors } = await openDesk(t, 'image', [{inSec:1.5, outSec:8},{disabled:true}]);
  page.setDefaultTimeout(3000);
  await page.setViewportSize({width:900,height:580});
  await page.clock.setFixedTime(new Date(2026,11,29,18,0,0));
  const click = selector => page.locator(selector).click();
  const group = 'تقارير & فواصل';
  await click('#itemFilter');
  await page.locator('#groupName').fill(group);
  await click('#groupMembers input[value="0"]');
  await click('#groupMembers input[value="1"]');
  await click('#assignGroup');
  const saved = () => page.evaluate(() => window.saved.lists[0].rows.map(r=>[r.title,r.group]));
  assert.deepEqual(await saved(), [['first',group],['same',group],['other',undefined]]);
  await click('#itemFilter');
  assert.match(await page.locator('.groupOverview').textContent(), /المواد 2.*معطّلة 1/);
  assert.equal(await page.locator('.groupDuration').textContent(),'00:06.5');
  assert.match(await page.locator('.groupTime').textContent(), /18:00:00.*18:00:06/);
  await click('.groupOverview');
  assert.equal(await page.locator('#rows tr').count(),2);
  assert.equal(await page.locator('#itemDown').isDisabled(),true);
  await click('#language');
  await click('#itemFilter');
  await page.evaluate(() => {
    window.desk.openFiles = async () => ({
      selected:1, files:[{title:'new file',kind:'image',src:'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='}],
    });
  });
  await click('.groupCard [data-add]');
  await page.waitForFunction(() => window.saved.lists[0].rows.length===4);
  assert.deepEqual(await saved(), [['first',group],['same',group],['new file',group],['other',undefined]]);
  await click('#itemFilter');
  assert.match(await page.locator('.groupOverview').textContent(), /Items 3.*Skipped 1/);
  assert.equal(await page.locator('.groupDuration').textContent(),'00:11.5');
  await click('#groupPick summary');
  await page.waitForSelector('#groupMembers input');
  assert.equal(await page.locator('#groupMembers input').count(),3);
  await click('#checkMembers');
  await click('#ungroup');
  assert.deepEqual((await saved()).map(pair=>pair[1]), [undefined,undefined,undefined,undefined]);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('groups surface incomplete material, omit disjoint times and reject a lock gained during bulk selection', async t => {
  const { page, errors } = await openDesk(t, 'image', [{group:'A'},{group:'B',missing:true},{group:'A'}]);
  page.setDefaultTimeout(3000);
  await page.locator('#language').click();
  await page.locator('#itemFilter').click();
  assert.equal(await page.locator('[data-group="A"] .groupTime').textContent(),'');
  assert.match(await page.locator('[data-group="B"] .incomplete').textContent(), /Incomplete duration/);
  await page.locator('#groupPick summary').click();
  await page.locator('#groupName').fill('new');
  await page.locator('#checkMembers').check();
  await page.evaluate(()=>window.emit({state:'playing',currentId:'first',cueId:'same',position:1,cueState:'ready',cueToken:'ok'}));
  await page.locator('#assignGroup').click();
  assert.match(await page.locator('#problem').textContent(),/availability changed/);
  assert.deepEqual(await page.evaluate(()=>window.saved.lists[0].rows.map(r=>r.group)),['A','B','A']);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('locate live, cued and selected items only scrolls and flashes the target, preserving selection and filters', async t => {
  const { page, errors } = await openDesk(t,'image',Array.from({length:36},()=>({})));
  page.setDefaultTimeout(6000);
  await page.setViewportSize({width:900,height:580});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('#rows tr[data-id="item-17"] td[data-field="title"]').click();
  await page.evaluate(()=>window.emit({state:'playing',currentId:'first',position:3,cueId:'item-35',
    cueState:'ready',cueToken:'test-token',cueAuto:false,autoTake:false,mayOverrideEnd:true}));
  const nav = [['findLive','first'],['findCued','item-35'],['findSelected','item-17']];
  const snapshot = () => page.evaluate(()=>({
    preview:document.getElementById('previewTitle').textContent,
    ready:document.getElementById('ready').textContent,
    takeEnabled:!document.getElementById('take').disabled,
    saves:window.saves, commands:window.sent,
  }));
  const baseline = await snapshot();
  assert.equal(baseline.preview,'item-17');
  assert.ok(baseline.takeEnabled);
  assert.deepEqual(baseline.commands,[]);
  for (const [control,id] of nav) {
    await page.locator('#'+control).click();
    await page.waitForFunction(id=>{
      const row = document.querySelector('#rows tr.located');
      if (row?.dataset.id !== id) return false;
      const list = document.getElementById('list').getBoundingClientRect();
      const headerBottom = Math.max(...Array.from(document.querySelectorAll('#grid th'),th=>th.getBoundingClientRect().bottom));
      const rect = row.getBoundingClientRect();
      return rect.top >= Math.max(list.top,headerBottom)-1 && rect.bottom <= list.bottom+1;
    },id);
    assert.equal(await page.locator('#rows tr[aria-selected=true]').getAttribute('data-id'),'item-17');
    assert.deepEqual(await snapshot(),baseline);
  }
  await page.waitForSelector('#rows tr.located',{state:'detached',timeout:4500});
  await page.locator('#query').fill('other');
  for (const [control] of nav) {
    await page.evaluate(()=>{document.getElementById('message').textContent='';});
    await page.locator('#'+control).click();
    assert.ok((await page.locator('#message').textContent()).trim(),'show why '+control+' is hidden');
    assert.equal(await page.locator('#query').inputValue(),'other');
    assert.equal(await page.locator('#rows tr').getAttribute('data-id'),'other');
    assert.equal(await page.locator('#rows tr.located').count(),0);
    assert.deepEqual(await snapshot(),baseline);
  }
  await page.locator('#query').clear();
  assert.equal(await page.locator('#rows tr[aria-selected=true]').getAttribute('data-id'),'item-17');
  assert.deepEqual(errors,[]);
});

test('group controls, membership and active filters survive row scaling and RTL/LTR changes', async t => {
  const {page, errors} = await openDesk(t,'image',[{group:'A'},{group:'A'},{group:'B'}]);
  page.setDefaultTimeout(6000);
  await page.setViewportSize({width:900,height:580});
  const click = selector => page.locator(selector).click();
  await click('#itemFilter');
  await click('[data-group="A"]');
  for (const [control,density] of [['largerRows','compact'],['largerRows','normal'],['largerRows','large'],
    ['smallerRows','normal'],['smallerRows','compact'],['smallerRows','studio']]) {
    if (density==='large') await click('#language');
    await click('#'+control);
    assert.equal(await page.locator('html').getAttribute('data-density'),density);
    assert.deepEqual(await page.locator('#rows tr').evaluateAll(rows=>rows.map(r=>r.dataset.id)),['first','same']);
    assert.equal(await page.locator('#rows tr[aria-selected=true]').getAttribute('data-id'),'first');
    assert.equal(await page.locator('#itemDown').isDisabled(),true);
    await click('#itemFilter');
    assert.equal(await page.locator('#filter-group').inputValue(),'A');
    assert.equal(await page.locator('[data-group="A"] .groupDuration').textContent(),'00:20.0');
    await page.locator('[data-add="A"]').click({trial:true});
    await click('#groupPick summary');
    await page.waitForSelector('#groupMembers input');
    assert.equal(await page.locator('#groupMembers input').count(),2);
    await click('#close');
  }
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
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

test('CUE accents follow the engine, preserve selection and stay distinct from ON AIR at 24px', async t => {
  const {page,errors}=await openDesk(t,'image',[
    {title:'افتتاح النشرة'}, {title:'تقرير المراسل'}, {title:'حالة الطقس'}, {title:'News break'},
  ],true);
  await page.setViewportSize({width:1050,height:650});
  const cue=page.locator('#rows tr[data-id=same]');
  const report=(cueState,autoTake=false,cueId='same')=>page.evaluate(s=>window.emit({
    state:'playing',currentId:'first',position:1,...s,
  }),{cueId,cueState,autoTake,cueAuto:autoTake,cueToken:cueState==='ready'?'prepared':null});
  await cue.locator('[data-field=title]').click();
  await page.locator('#rows tr[data-id=other] [data-field=title]').click({modifiers:['Control']});
  for (const lang of ['ar','en']) {
    if (lang==='en') await page.locator('#language').click();
    for (const theme of ['night','day']) {
      if (await page.locator('html').getAttribute('data-theme')!==theme) await page.locator('#theme').click();
      const badges=new Set();
      for (const state of ['loading','ready','auto','error']) {
        const expected=state==='auto'?'ready':state;
        await report(expected,state==='auto');
        assert.equal(await cue.getAttribute('data-cue'),expected);
        assert.match(await cue.getAttribute('aria-description'),/CUE/);
        assert.equal(await page.locator('#rows tr.batch[aria-selected=true]').count(),2);
        assert.equal(await page.locator('#rows tr.running:not([data-cue]) .status').textContent(),'ON AIR');
        if (expected==='ready') assert.equal(await cue.locator('.status').textContent(),state==='auto'?'CUE → AUTO':'CUE');
        const style=await cue.evaluate(row=>{
          const badge=row.querySelector('.status'), live=document.querySelector('#rows .running');
          return {
            badge:getComputedStyle(badge).backgroundColor, text:getComputedStyle(badge).color,
            fill:getComputedStyle(row).backgroundColor, live:getComputedStyle(live).backgroundColor,
            height:row.offsetHeight, clipped:badge.scrollWidth>badge.clientWidth,
          };
        });
        assert.equal(style.height,24);
        assert.equal(style.clipped,false,lang+' '+state);
        assert.notEqual(style.live,style.fill);
        assert.notEqual(style.text,style.badge);
        badges.add(style.badge);
        if (process.env.MADAR_CUE_SNAPSHOTS) await page.locator('#grid').screenshot({
          path:'artifacts/studio1060/cue/'+lang+'-'+theme+'-'+state+'.png',
        });
        assert.deepEqual(await cue.evaluate(row=>{
          const th=document.querySelector('#grid th[data-field=status]'), badge=row.querySelector('.status');
          const overflow=[];
          th.style.width='82px';
          for (const density of ['studio','normal']) {
            document.documentElement.dataset.density=density;
            if (badge.scrollWidth>badge.clientWidth) overflow.push(density);
          }
          document.documentElement.dataset.density='studio';
          th.style.width='';
          return overflow;
        }),[],lang+' '+state+' at minimum width');
      }
      assert.equal(badges.size,3);
      assert.match(await cue.evaluate(row=>{
        row.querySelector('[data-field=status]').hidden=true;
        return getComputedStyle(row.querySelector('[data-field=title] i'),'::before').content;
      }),/CUE !/);
    }
  }
  await report('ready',false,'first');
  assert.equal(await page.locator('#rows tr[data-cue]').count(),0,'playing the same item keeps ON AIR precedence');
  await report('empty',false,null);
  assert.equal(await page.locator('#rows tr[data-cue]').count(),0);
  assert.deepEqual(errors,[]);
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

async function openTrimDesk(t) {
  const desk=await openDesk(t,'video');
  const {page}=desk;
  page.setDefaultTimeout(6000);
  // The controller uses an independent PVW decoder. Simulate its clock and
  // transport only, keeping the real trim UI, pointer events and IPC boundary.
  await page.locator('#preview').evaluate(video=>{
    video.removeAttribute('src');
    video.load();
    let paused=true, position=0;
    Object.defineProperties(video,{
      src:{set(){}}, duration:{value:10}, readyState:{value:4}, error:{value:null},
      currentTime:{get:()=>position,set:value=>{position=value;}},
      paused:{get:()=>paused},
      play:{value:async()=>{paused=false; video.dispatchEvent(new Event('play'));}},
      pause:{value:()=>{paused=true; video.dispatchEvent(new Event('pause'));}},
    });
  });
  const report=changes=>page.evaluate(diff=>window.emit({
    state:'playing',currentId:'first',studioTake:3,mayTrimLive:true,currentIn:0,currentOut:10,position:2,...diff,
  }),changes);
  return {...desk,report};
}

test('inline trim: pointer marks, preview rates and numeric edits save just the selected clip without cueing it',async t=>{
  const {page,errors}=await openTrimDesk(t);
  const at=id=>page.locator('#'+id);
  assert.equal(await at('trimPanel').isHidden(),true);
  await at('trim').click();
  assert.equal(await at('trimPanel').isVisible(),true);
  assert.equal(await page.locator('dialog[open]').count(),0);
  for (const [width,height] of [[900,580],[1366,768]]) {
    await page.setViewportSize({width,height});
    assert.ok(await at('trimPanel').evaluate(el=>el.scrollWidth<=el.clientWidth+1),String(width));
    for (const id of ['cutRail','cutApply','cutCancel']) {
      const box=await at(id).boundingBox();
      assert.ok(box && box.x>=-1 && box.y>=-1 && box.x+box.width<=width+1 && box.y+box.height<=height+1,id+' '+width);
    }
  }
  for (const rate of ['2','4']) {
    await at('cutRate').selectOption(rate);
    assert.equal(await at('preview').evaluate(video=>video.playbackRate),Number(rate));
  }
  const rail=await at('cutRail').boundingBox();
  for (const [mark,seconds] of [['In',2],['Out',8]]) {
    const handle=await at('cutHandle'+mark).boundingBox();
    await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);
    await page.mouse.down();
    await page.mouse.move(rail.x+rail.width*seconds/10,rail.y+rail.height/2,{steps:6});
    await page.mouse.up();
    const value=Number(await at('cut'+mark).inputValue());
    assert.ok(Math.abs(value-seconds)<0.25,mark+' dragged to '+value);
  }
  await at('cutIn').fill('1.2');
  await at('cutOut').fill('8.4');
  await at('cutOut').blur();
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  await at('cutApply').click();
  await page.waitForFunction(()=>window.saved?.lists[0].rows[0].outSec===8.4);
  assert.equal(await at('trimPanel').isHidden(),true);
  assert.deepEqual(await page.evaluate(()=>window.saved.lists[0].rows.map(r=>[r.inSec,r.outSec])),[[1.2,8.4],[0,10],[0,10]]);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('inline trim: I, O and Space target the preview while another clip is running, Escape and Cancel discard marks',async t=>{
  const {page,report,errors}=await openTrimDesk(t);
  await report({currentId:'other'});
  const saves=await page.evaluate(()=>window.saves||0);
  await page.locator('#trim').click();
  await page.locator('#cutHead').focus();
  for (const [key,mark,seconds] of [['KeyI','In',2],['KeyO','Out',7]]) {
    await page.locator('#preview').evaluate((video,value)=>{
      video.currentTime=value;
      video.dispatchEvent(new Event('timeupdate'));
    },seconds);
    await page.keyboard.press(key);
    assert.equal(Number(await page.locator('#cut'+mark).inputValue()),seconds);
  }
  for (const paused of [false,true]) {
    await page.keyboard.press('Space');
    assert.equal(await page.locator('#preview').evaluate(video=>video.paused),paused);
  }
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#trimPanel').isHidden(),true);
  await page.locator('#trim').click();
  assert.equal(Number(await page.locator('#cutIn').inputValue()),0);
  assert.equal(Number(await page.locator('#cutOut').inputValue()),10);
  await page.locator('#cutOut').fill('6');
  await page.locator('#cutCancel').click();
  assert.equal(await page.locator('#trimPanel').isHidden(),true);
  assert.equal(await page.evaluate(()=>window.saves||0),saves);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('inline trim: live OUT is an explicit per-take request, closes on matching confirmation and never saves the list',async t=>{
  const {page,report,errors}=await openTrimDesk(t);
  await report({});
  const snapshot=()=>page.evaluate(()=>({saves:window.saves||0,rows:window.saved?.lists[0].rows}));
  const before=await snapshot();
  await page.locator('#trimLive').click();
  const panel=page.locator('#trimPanel'), apply=page.locator('#cutApply');
  const start=page.locator('#cutIn'), end=page.locator('#cutOut');
  assert.ok(await start.isHidden() || !await start.isEditable());
  await end.fill('2.4');
  await end.blur();
  assert.equal(await apply.isDisabled(),true);
  await end.fill('6');
  await end.blur();
  assert.equal(await apply.isEnabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  await apply.click();
  const commands=await page.evaluate(()=>window.sent);
  const requestId=commands[0]?.requestId;
  assert.ok(typeof requestId==='string' && requestId.trim());
  assert.deepEqual(commands,[{type:'trimLive',id:'first',take:3,expectedOut:10,outSec:6,requestId}]);
  assert.equal(await panel.isVisible(),true);
  assert.equal(await apply.isDisabled(),true);
  await report({trimResult:{ok:true,requestId:'different-operation'}});
  assert.equal(await panel.isVisible(),true);
  await report({currentOut:6,trimResult:{ok:true,requestId}});
  await panel.waitFor({state:'hidden'});
  assert.deepEqual(await snapshot(),before);
  assert.deepEqual(await page.evaluate(()=>window.sent),commands);
  assert.deepEqual(errors,[]);
});

test('inline trim: advancing within half a second, changed TAKE or changed OUT block stale live requests',async t=>{
  const {page,report,errors}=await openTrimDesk(t);
  for (const change of [{position:5.6},{studioTake:4},{currentOut:9}]) {
    await report({});
    await page.locator('#trimLive').click();
    await page.locator('#cutOut').fill('6');
    await page.locator('#cutOut').blur();
    assert.equal(await page.locator('#cutApply').isEnabled(),true);
    await report(change);
    assert.equal(await page.locator('#cutApply').isDisabled(),true,JSON.stringify(change));
    await page.locator('#cutCancel').click();
  }
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('bulletin tabs restore preview and filters, preserve CUE and never take or arm automatically',async t=>{
  const {page,report,errors}=await openTrimDesk(t);
  await report({cueId:'same',cueState:'ready',cueToken:'station',cueAuto:true,autoTake:true});
  await page.locator('#rows tr:last-child td[data-field=title]').click();
  await page.locator('#query').fill('other');
  await page.locator('#preview').evaluate(el=>el.currentTime=3.25);
  await page.locator('#addBulletin').click();
  await page.locator('#name').fill('نشرة يدوية');
  await page.locator('#listForm .primary').click();
  const tabs=page.getByRole('tab');
  assert.equal(await tabs.count(),2);
  assert.match(await tabs.first().innerText(),/PGM/);
  assert.match(await tabs.first().innerText(),/CUE/);
  assert.equal(await page.locator('#query').inputValue(),'');
  assert.equal(await page.locator('#rows tr').count(),0);
  assert.equal(await page.locator('#take').isEnabled(),true);
  await tabs.first().click();
  assert.equal(await page.locator('#query').inputValue(),'other');
  assert.equal(await page.locator('#rows tr[aria-selected=true]').getAttribute('data-id'),'other');
  assert.equal(await page.locator('#preview').evaluate(el=>el.currentTime),3.25);
  await tabs.first().press('ArrowLeft');
  assert.equal(await tabs.last().getAttribute('aria-selected'),'true');
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  await page.addInitScript(saved=>{ window.saved=saved; },await page.evaluate(()=>window.saved));
  await page.reload();
  await page.waitForSelector('html[data-ready=true]');
  assert.equal(await tabs.count(),2);
  assert.match(await tabs.last().innerText(),/نشرة يدوية/);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('a late network file picker cannot redirect bulletin media into the station playlist',async t=>{
  const {page,report,errors}=await openTrimDesk(t);
  await report({cueState:'empty'});
  const tabs=page.getByRole('tab');
  await page.locator('#addBulletin').click();
  await page.locator('#listForm .primary').click();
  await page.evaluate(()=>{ window.desk.openFiles=()=>new Promise(resolve=>{window.picked=resolve;}); });
  await page.locator('#emptyLocal').click();
  await tabs.first().click();
  const count=await page.locator('#rows tr').count();
  await page.evaluate(async()=>{
    window.picked({selected:1,files:[{kind:'image',title:'bulletin.png',src:'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='}]});
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  await page.getByText('تغيّر التبويب. لم تُضف الملفات. أعد اختيارها في القائمة المطلوبة.',{exact:true}).waitFor({timeout:2000});
  assert.equal(await page.locator('#rows tr').count(),count);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('item notes survive reload, are searchable, seek only PVW and stay out of the CUE command',async t=>{
  const {page,errors}=await openTrimDesk(t);
  await page.setViewportSize({width:900,height:580});
  await page.evaluate(()=>{
    const video=document.getElementById('preview');
    video.setAttribute('src','/synthetic.mp4');
    video.currentTime=3.25;
  });
  await page.locator('#itemNotes').click();
  const text=page.locator('#noteText');
  const title='ملاحظة المحرّر <تنبيه داخلي>';
  await text.fill(title);
  await page.locator('#noteStamp').check();
  await page.locator('#noteSave').click();
  await page.locator('.noteText').waitFor();
  assert.equal(await page.locator('.noteText').textContent(),title);
  const record=await page.evaluate(()=>window.saved.lists[0].rows[0].notes[0]);
  assert.equal(record.at,3.25);
  await page.locator('#preview').evaluate(el=>el.currentTime=0);
  await page.locator('.noteSeek').click();
  assert.equal(await page.locator('#preview').evaluate(el=>el.currentTime),3.25);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  await page.addInitScript(saved=>{ window.saved=saved; },await page.evaluate(()=>window.saved));
  await page.reload();
  await page.waitForSelector('html[data-ready=true]');
  await page.locator('#query').fill('المحرر');
  assert.equal(await page.locator('#rows tr').count(),1);
  await page.locator('#rows [data-act=notes]').click();
  await page.locator('.noteEdit').click();
  await text.fill('تعديل خاص');
  await page.locator('#noteSave').click();
  await page.locator('#close').click();
  await page.locator('#query').fill('');
  await page.locator('#cue').click();
  const commands=await page.evaluate(()=>window.sent);
  assert.deepEqual(commands.map(c=>c.type),['cue']);
  assert.ok(!JSON.stringify(commands).includes('خاص') && !('notes' in commands[0].row));
  await page.locator('#itemNotes').click();
  await page.locator('.noteDelete').click();
  await page.locator('#noteConfirmDelete').click();
  assert.equal(await page.locator('.noteText').count(),0);
  assert.deepEqual(errors,[]);
});

test('scale controls center PVW in both directions and apply only to the saved row',async t=>{
  const {page,errors}=await openTrimDesk(t);
  await page.locator('#preview').evaluate(el=>{
    Object.defineProperties(el,{videoWidth:{value:1280},videoHeight:{value:720}});
    el.dispatchEvent(new Event('loadedmetadata'));
  });
  const verify=async ratio=>{
    const [centerX,centerY,scale]=await page.evaluate(()=>{
      const rect=id=>document.getElementById(id).getBoundingClientRect();
      const a=rect('previewFrame'),b=rect('preview');
      return [a.x+a.width/2-b.x-b.width/2,a.y+a.height/2-b.y-b.height/2,b.width/a.width];
    });
    assert.ok(Math.abs(centerX)<1 && Math.abs(centerY)<1 && Math.abs(scale-ratio)<.01,[centerX,centerY,scale].join(' '));
  };
  for (const width of [900,1366]) {
    await page.setViewportSize({width,height:width===900?580:768});
    await page.locator('#frameTool').click();
    await page.locator('#scaleAmount').fill('50');
    await verify(.5);
    await page.locator('#scaleMode').selectOption('native');
    await page.locator('#scaleAmount').fill('200');
    await verify(4/3);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    assert.equal(await page.locator('#cue').isDisabled(),true);
    await page.locator('#scaleAmount').fill('401');
    assert.equal(await page.locator('#scaleSave').isDisabled(),true);
    await page.locator('#scaleCancel').click();
    await verify(1);
    await page.locator('#language').click();
  }
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  await page.locator('#frameTool').click();
  await page.locator('#scaleMode').selectOption('fill');
  await page.locator('#scaleAmount').fill('160');
  await page.locator('#scaleSave').click();
  const rows=await page.evaluate(()=>window.saved.lists[0].rows);
  assert.equal(rows[0].scaleMode,'fill');
  assert.equal(rows[0].scalePercent,160);
  assert.equal(rows[1].scalePercent,undefined);
  await page.locator('#cue').click();
  assert.equal(await page.evaluate(()=>window.sent[0].row.scalePercent),160);
  assert.deepEqual(errors,[]);
});

test('stable repeated program reports preserve the monitor controls and list nodes',async t=>{
  const {page,errors}=await openDesk(t);
  const result=await page.evaluate(()=>{
    const s={state:'playing',currentId:'first',currentIn:0,currentOut:10,position:2,
      cueId:'same',cueState:'ready',cueToken:'stable',studioTake:1,muted:true};
    window.emit(s);
    const keep=['#rows tr','#pause svg','#mute svg','#listTabs button','#ready','#current','#pgmFlag','#pgmStatus'];
    const nodes=keep.map(k=>document.querySelector(k).firstChild);
    for (let i=0;i<1000;i++) window.emit({...s,position:2+i*.001});
    return {preserved:keep.every((k,i)=>document.querySelector(k).firstChild===nodes[i]),
      remaining:document.getElementById('remaining').textContent,sent:window.sent};
  });
  assert.deepEqual(result,{preserved:true,remaining:'00:07.0',sent:[]});
  assert.deepEqual(errors,[]);
});
