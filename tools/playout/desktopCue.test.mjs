// Pass Demo/opening.mp4, background.png and silence.wav to desktopHarness.test.mjs.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

export default async function exercise({desk,dir}) {
  const js=script=>desk.webContents.executeJavaScript(script,true);
  const click=selector=>js('document.querySelector('+JSON.stringify(selector)+').click()');
  async function until(condition) {
    const start = Date.now();
    while (!await js(condition)) {
      if (Date.now()-start>12000) throw Error(condition+' '+await js('document.body.innerText.slice(0,750)'));
      await wait(50);
    }
  }
  async function snap(name) {
    await desk.webContents.capturePage();
    await wait(180);
    await writeFile(join(dir,name+'.png'),(await desk.webContents.capturePage()).toPNG());
  }
  desk.setContentSize(1366,768);
  await until('document.querySelector("#saveStatus").textContent==="قائمة محلية"');
  await js('desk.onReport(s=>window.last=s);void 0');
  await click('#emptyLocal');
  await until('document.querySelectorAll("#rows .status.ready").length===3');
  await click('#rows tr:first-child [data-act=edit]');
  await js('document.getElementById("outPoint").value="4"');
  await click('#editor .primary');
  await js('const end=document.querySelector("#rows select");end.value="cue";end.dispatchEvent(new Event("change",{bubbles:true}));');
  await until('desk.load().then(s=>s.lists[0].rows[0].end==="cue")');
  await click('#rows tr:first-child [data-act=cue]');
  await until('!document.querySelector("#take").disabled');
  await click('#take');
  await until('last.state==="playing" && last.cueAuto && last.autoTake');
  await click('#rows tr:last-child [data-act=cue]');
  await until('last.autoTake && !last.cueAuto && last.mayOverrideEnd');
  const cued=await js('last.cueId');
  assert.equal(await js('document.querySelector("#rows .status.running").textContent'),'ON AIR');
  await click('#autoTake');
  await until('!last.autoTake && document.querySelector("#autoTake").getAttribute("aria-pressed")==="false"');
  await click('#autoTake');
  await until('last.autoTake && document.querySelector("#rows .status.prepared").textContent==="CUE → AUTO"');
  await snap('cue-ar');
  desk.setContentSize(1024,680);
  await click('#language');
  await until('document.documentElement.lang==="en"');
  await snap('cue-en');
  assert(await js('[...document.querySelectorAll("#rows .status, #autoTake, .controls")].every(el=>el.scrollWidth<=el.clientWidth+1)'));
  await until('last.currentId==='+JSON.stringify(cued));
  assert.equal(await js('last.autoTake'),false);
  await click('#stop');
  await until('last.state==="idle" && !last.cueId');
}
