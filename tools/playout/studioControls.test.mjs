// The operator UI uses an in-memory bridge. No sender, desktop app or shared folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { chromium } from 'playwright';
import { createLibrary } from './desktop.mjs';
import { freshState, block, scheduleSelection, scheduledItems, slot } from './model.mjs';
import { parseRundown } from './rundown.mjs';

test('the preload only allows a status read, three fixed modes or retry, never a user-supplied path', async () => {
  const calls = [];
  let desk, emit;
  const electron = {
    contextBridge:{exposeInMainWorld:(name,value)=>{if(name==='desk')desk=value;}},
    ipcRenderer:{
      invoke:async (...args)=>{calls.push(args);},
      on:(channel,fn)=>{assert.equal(channel,'studio-sync-state'); emit=fn;},
      removeListener:(channel,fn)=>{assert.equal(fn,emit);emit=null;},
    },
  };
  runInNewContext(await readFile(new URL('./preload.cjs',import.meta.url),'utf8'),{require:()=>electron});
  for(const value of [null,{},'path',{mode:'network',directory:'custom'},{action:'retry',mode:'local'},{mode:'invalid'}])
    await assert.rejects(desk.studioSync(value));
  await desk.studioSync();
  for(const mode of ['local','network','off']) await desk.studioSync({mode});
  await desk.studioSync({action:'retry'});
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[
    ['studio-sync'], ['studio-sync',{mode:'local'}], ['studio-sync',{mode:'network'}],
    ['studio-sync',{mode:'off'}], ['studio-sync',{action:'retry'}],
  ]);
  const messages=[];
  const cancel=desk.onStudioSync((...args)=>messages.push(args));
  emit('private event',{mode:'local',state:'busy'});
  assert.deepEqual(messages,[[{mode:'local',state:'busy'}]]);
  cancel();
  assert.equal(emit,null);
});

test('local story identity survives library save, restart, relink, CUE and bounded schedules', async t => {
  const dir = await mkdtemp(join(tmpdir(),'madar-sync-test-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const open = () => createLibrary(join(dir,'playlist.json'),{
    encryptString:s=>Buffer.from(s), decryptString:b=>b.toString(),
  });
  const sample = await readFile(new URL('./studio.madar.json',import.meta.url),'utf8');
  const state = freshState();
  state.lists[0].rows = parseRundown(sample).rows.map((r,i)=>({...r,id:'local-'+i,src:'',inSec:0,outSec:r.duration}));
  assert(await (await open()).save(state));
  const [list] = (await (await open()).load()).lists;
  const original = JSON.parse(sample);
  assert.deepEqual(list.rows.map(r=>r.sync),original.playout.map(item=>({showId:original.bulletinId,storyId:item.id})));
  list.rows = list.rows.map(r=>slot(r,{src:'synthetic',duration:15,kind:'video'}));
  const [a,b] = list.rows;
  const event = {id:'schedule',...scheduleSelection(list,'range',a.id,b.id)};
  assert.deepEqual(scheduledItems(list,event).rows.map(r=>r.sync),[a.sync,b.sync]);
  assert.deepEqual(block(list,a.id).map(r=>r.sync),list.rows.map(r=>r.sync));
});

test('studio leader is opt-in, bilingual, and isolated from playback, media paths and training', async t => {
  const browser = await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1024,height:680}});
  page.setDefaultTimeout(3000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const path = new URL(route.request().url()).pathname.slice(1);
    if(!/^[\w-]+\.(html|css|mjs)$/.test(path))return route.abort();
    await route.fulfill({body:await readFile(new URL(path,import.meta.url)),
      contentType:path.endsWith('.mjs')?'text/javascript':path.endsWith('.css')?'text/css':'text/html'});
  });
  await page.addInitScript(()=>{
    window.actions=[];
    window.desk={
      training:()=>location.search==='?training', language:value=>value||'ar',
      layouts:()=>({preferred:'factory',custom:[]}), load:()=>null,
      save:async state=>{window.saved=structuredClone(state);return true;},
      onReport(){},onTransport(){},onOutput(){},onSchedule(){},onCache(){},
      command:async()=>{throw Error('Unexpected playback command');},
      onStudioSync:fn=>{window.publish=fn;},
      studioSync:async payload=>{
        window.actions.push(payload||'status');
        if(window.cancelPicker && payload?.mode==='network')return {mode:'local',state:'cancelled'};
        if(payload?.action==='retry'){
          window.publish({mode:'network',state:'waiting'});
          return {mode:'network',state:'busy'}; // stale response cannot supersede a newer push
        }
        if(payload?.mode==='network')return {mode:'network',state:'sending',directory:'\\\\server\\news <b>test</b>'};
        if(payload?.mode==='local')return {mode:'local',state:'unlinked'};
        return {mode:'off',state:'off'};
      },
    };
  });
  await page.goto('https://madar.test/index.html');
  const button=page.locator('#studioSync');
  await button.click();
  const status=page.locator('#studioStatus');
  assert.match(await status.textContent(),/متوقفة/);
  await page.locator('#studioLocal').click();
  await page.waitForSelector('#studioSync[data-state="unlinked"]');
  await page.locator('#close').click();
  await page.locator('#language').click();
  await button.click();
  assert.match(await page.locator('#title').textContent(),/Studio sync/i);
  await page.evaluate(()=>{window.cancelPicker=true;});
  await page.locator('#studioNetwork').click();
  await page.waitForSelector('#problem:not(:empty)');
  assert.match(await page.locator('#problem').textContent(),/cancelled/i);
  assert.equal(await button.getAttribute('data-state'),'unlinked');
  assert.equal(await page.locator('#studioLocal').getAttribute('aria-pressed'),'true');
  await page.evaluate(()=>{window.cancelPicker=false;});
  await page.locator('#studioNetwork').click();
  await page.waitForSelector('#studioSync[data-state="sending"]');
  assert.match(await page.locator('#studioDirectory').textContent(),/<b>test<\/b>/);
  assert.equal(await page.locator('#studioDirectory b').count(),0);
  await page.evaluate(()=>window.publish({mode:'network',state:'failed'}));
  assert.match(await status.textContent(),/failed/i);
  assert(await page.locator('#studioRetry').isEnabled());
  await page.evaluate(()=>window.publish({mode:'network',state:'busy'}));
  assert.match(await status.textContent(),/another|busy/i);
  await page.locator('#studioRetry').click();
  await page.waitForSelector('#studioSync[data-state="waiting"]');
  await page.locator('#studioOff').click();
  await page.waitForSelector('#studioSync[data-state="off"]');
  assert.deepEqual(await page.evaluate(()=>window.actions),['status',{mode:'local'},{mode:'network'},{mode:'network'},{action:'retry'},{mode:'off'}]);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('#close').click();
  await page.locator('#emptyRundown').click();
  await page.locator('#manifest').setInputFiles({
    name:'local.madar.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({title:'News',bulletinId:'edition',playout:[
      {title:'Report',id:'item-1'}, {title:'Report'},
    ]})),
  });
  await page.locator('#localForm .primary').click();
  await page.waitForFunction(()=>window.saved?.lists.length===2);
  const imported=await page.evaluate(()=>window.saved.lists.find(list=>list.id===window.saved.activeId).rows);
  assert.deepEqual(imported[0].sync,{showId:'edition',storyId:'item-1'});
  assert.equal(imported[1].sync,undefined);
  assert.equal(await page.evaluate(()=>window.actions.length),6);
  await page.goto('https://madar.test/index.html?training');
  await page.waitForFunction(()=>document.querySelector('#server').disabled);
  assert(await button.isDisabled());
  assert.deepEqual(await page.evaluate(()=>window.actions),[]);
  assert.deepEqual(errors,[]);
});
