// Use the real portable sample kit through the same buttons the operator sees.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';

export default async function trial({desk,dir}) {
  const js=expr=>desk.webContents.executeJavaScript(expr,true);
  const click=selector=>js('document.querySelector('+JSON.stringify(selector)+').click()');
  const until=async(expr,limit=6000)=>{
    const deadline=Date.now()+limit;
    while(!await js(expr)){
      if(Date.now()>=deadline)throw Error(expr+' '+await js('document.body.innerText.slice(0,650)'));
      await wait(100);
    }
  };
  const capture=async name=>{
    await desk.webContents.capturePage();await wait(650);
    await writeFile(join(dir,name+'.png'),(await desk.webContents.capturePage()).toPNG());
  };
  desk.setContentSize(1366,768);
  assert.equal(await js('desk.training()'),true);
  await js('document.dispatchEvent(new KeyboardEvent("keydown",{code:"F1",key:"F1"}))');
  await until('document.querySelector("#content img")?.naturalWidth > 0');
  assert.match(await js('document.getElementById("title").textContent'), /Madar Playout.*\d+\.\d+\.\d+/);
  await click('#close');
  await until('document.querySelector("#server").disabled&&document.querySelectorAll("#rows tr").length===2');
  assert.equal((await js('desk.madar("catalog",{})')).ok,false);
  assert.equal((await js('desk.cache({action:"fetch"})')).ok,false);
  const caps=await js('desk.transport({action:"inspect"})');
  assert.equal(caps.srt||caps.ndi||!!caps.devices.length,false);
  // Never send a destination, receiver address, device or credentials in this test.
  assert.match((await js('desk.transport({action:"start",mode:"blocked"})')).message,/التدريب/);
  await js('desk.onReport(s=>window.last=s);void 0');
  await until('last?.state==="idle"');
  assert.equal(await js('last.muted'),true);
  assert.equal(await js('document.querySelector("#take").disabled'),true);
  await click('#cue');await until('last.cueState==="ready"');
  await click('#take');await until('last.state==="playing"&&last.position>0.5&&last.cueState==="ready"');
  await until('document.querySelector("#previewTitle").textContent==="خلفية الفقرة"');
  await capture('playlist');
  await until('document.querySelector("#current").textContent==="خلفية الفقرة"&&last.state==="playing"',18500);
  assert.equal(await js('document.getElementById("take").disabled'),true);
  await click('[data-view=mix]');await click('#overlay');await click('#playBed');
  await until('last.mix.overlay.visible && last.mix.bedSrc');
  await capture('mixer');
  await click('#stop');await until('last.state==="idle"&&!last.cueId&&!last.mix.overlay.visible&&!last.mix.bedSrc');
  assert.equal((await js('desk.transport({action:"status"})')).state,'off');
  assert.equal((await js('desk.schedule()')).armed,false);
}
