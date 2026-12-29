// Run with desktopHarness.test.mjs and the three packaged Demo media files.
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

export default async function ({desk}) {
  const js = code => desk.webContents.executeJavaScript(code,true);
  const click = sel => js('document.querySelector('+JSON.stringify(sel)+').click()');
  const until = async cond => {
    const start = Date.now();
    while (!(await js(cond))) {
      if(Date.now()-start>12000) throw Error(cond+' '+await js('document.body.innerText.slice(-430)'));
      await wait(60);
    }
  };
  const sample = JSON.parse(await readFile(new URL('./studio.madar.json',import.meta.url),'utf8'));
  const load = data => js('(()=>{const input=document.querySelector("#manifest");const d=new DataTransfer();d.items.add(new File(['+
    JSON.stringify(JSON.stringify(data))+'],"local.madar.json",{type:"application/json"}));input.files=d.files;input.dispatchEvent(new Event("change"));})()');
  await until('document.querySelector("#saveStatus").textContent==="قائمة محلية"');
  await click('#emptyRundown');
  await load({title:'bad',playout:[{title:'bad',mediaName:'../bad.mp4',duration:1,kind:'video'}]});
  await until('!!document.querySelector("#problem").textContent');
  assert(await js('document.querySelector("#localReview").hidden'));
  await load(sample);
  await until('!document.querySelector("#localReview").hidden');
  await click('#pickMedia');
  await until('!document.querySelector("#pickMedia").disabled');
  await click('#localForm .primary');
  await until('document.querySelectorAll("#rows tr").length===4');
  await until('document.querySelector("#saveStatus").textContent==="محفوظ محليًا"');
  const saved=await js('desk.load()');
  assert.equal(saved.lists.length,2);
  const {rows}=saved.lists.find(l=>l.id===saved.activeId);
  assert.deepEqual(rows.map(r=>r.itemId),sample.playout.map(r=>r.id));
  assert.equal(rows.filter(r=>r.src&&!r.error).length,3);
  assert.equal(rows[1].outSec,10);
  assert.equal(rows[3].src,'');
  assert.equal(rows[0].end,'next');
  assert(!rows.some(r=>r.source||r.downloadable));
  assert.equal((await js('desk.schedule()')).armed,false);
  assert(await js('document.querySelector("#rows tr:last-child [data-act=cue]").disabled'));
  await click('[data-view=mix]');
  await js('const search=document.querySelector("#query");search.value="MISSING";search.dispatchEvent(new Event("input"));void 0');
  assert(await js('document.querySelector("#direct").disabled && document.querySelector("#cue").disabled'));
  await js('search.value="";search.dispatchEvent(new Event("input"));void 0');
  assert(await js('!document.querySelector("#direct").disabled'));
  assert.equal(await js('desk.transport({action:"status"}).then(s=>s.state)'),'off');
}
