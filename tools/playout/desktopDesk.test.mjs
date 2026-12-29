// Run via desktopHarness.test.mjs with video, still and audio fixtures in order.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
export default async function exercise({desk,dir}) {
  const run=js=>desk.webContents.executeJavaScript(js,true);
  const click=selector=>run('document.querySelector('+JSON.stringify(selector)+').click()');
  const errors=[];
  desk.webContents.on('console-message',(_e,d)=>{if(d.level==='error')errors.push(d.message);});
  const snap=async name=>{
    await desk.webContents.capturePage();
    await wait(450);
    await writeFile(join(dir,name+'.png'),(await desk.webContents.capturePage()).toPNG());
  };
  async function until(condition,limit=7000){
    const at=Date.now();
    while(Date.now()-at<limit){
      if(await run(condition))return;
      await wait(100);
    }
    await snap('failure');
    throw Error(condition+' '+(await run('document.body.innerText.slice(0,900)'))+' '+errors.join(','));
  }
  desk.setContentSize(1366,768);
  await until('document.getElementById("saveStatus").innerText!=="جارٍ استعادة القوائم"');
  await run('desk.onReport(s=>window.last=s);void 0');
  await click('#emptyLocal');
  await until('document.querySelectorAll("#rows tr").length===3',26000);
  await until('document.querySelectorAll("#rows .status.ready").length===3');
  await click('#itemEdit');
  await run('document.querySelector("#rowName").value="افتتاح النشرة · عنوان تجريبي";document.querySelector("#inPoint").value="0.25";');
  await click('#editor .primary');
  await run('const s=document.querySelector("#rows select");s.value="loop";s.dispatchEvent(new Event("change",{bubbles:true}));');
  await click('#cue');await until('!document.querySelector("#take").disabled');
  await click('#take');
  await until('last?.state==="playing"&&last.position>0.28');
  await click('#pause');await until('last.state==="paused"');
  await click('#pause');await until('last.state==="playing"');
  await click('#rows tr:nth-child(2) td:nth-child(2)');
  await snap('desk');
  await click('[data-view=mix]');
  await run('const field=document.getElementById("headline");field.value="نشرة تجريبية";field.dispatchEvent(new Event("input"));');
  await click('#overlay');
  await until('last.mix.overlay.visible');
  await run('const audio=document.querySelector("#bedList");audio.selectedIndex=1;audio.dispatchEvent(new Event("change"))');
  await click('#playBed');
  await until('!!last.mix.bedSrc');
  await snap('mix');
  await click('#sources button:nth-child(2)');await click('#direct');
  await until('last.state==="playing"&&document.querySelector("#current").textContent.endsWith(".png")');
  assert.equal(await run('last.mix.overlay.visible'),true);
  await click('#stop');
  await until('last.state==="idle"&&!last.mix.bedSrc&&!last.mix.overlay.visible');
  await click('[data-view=plan]');await click('#addEvent');
  await run('const t=new Date(Date.now()+3400);document.querySelector("#when").value=new Date(t-t.getTimezoneOffset()*60000).toISOString().slice(0,19);');
  await click('#eventForm .primary');await click('#arm');
  await until('document.querySelector("#armed").textContent.includes("●")');
  await snap('schedule');
  await until('last.state==="playing"&&document.querySelector("#armed").textContent===""');
  await click('#stop');
  await click('[data-view=list]');
  await click('#new');await click('#listForm .primary');
  await until('document.querySelector("#lists").options.length===2');
  await run('const l=document.querySelector("#lists");l.selectedIndex=0;l.dispatchEvent(new Event("change"))');
  await until('document.querySelector("#saveStatus").textContent==="محفوظ محليًا"');
  const saved=await run('desk.load()');
  assert.equal(saved.lists[0].rows[0].inSec,.25);
  assert.equal(saved.lists[0].rows[0].end,'loop');
  assert.equal(saved.lists[1].rows.length,0);
  assert.equal(saved.events.length,1);
  await click('#server');await until('!!document.querySelector("#login")');await click('#close');
  await click('#routes');await until('document.querySelector("#dest")?.value==="test"');
  await click('#send');
  await until('document.querySelector("#routeStatus").innerText.includes("إطار")',14000);
  await click('#endRoute');
  await until('document.querySelector("#endRoute").hidden');
  await click('#close');
  desk.setContentSize(1024,680);await snap('compact');
  assert.equal(await run('document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight'),true);
  assert.deepEqual(errors,[]);
}
