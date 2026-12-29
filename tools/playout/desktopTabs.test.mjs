// Silent fixture. The private harness hides both windows and mutes device audio.
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
export default async function tabs({desk,engine}) {
  assert.ok(!desk.isVisible() && !engine.isVisible());
  const js=code=>desk.webContents.executeJavaScript(code,true);
  const click=selector=>js('document.querySelector('+JSON.stringify(selector)+').click()');
  async function until(condition) {
    const deadline=Date.now()+9500;
    while (Date.now()<deadline) {
      if (await js(condition)) return;
      await wait(50);
    }
    throw Error(condition+' / '+await js('document.body.innerText.slice(0,1600)'));
  }
  await js('desk.onReport(s=>window.last=s);void 0');
  await click('#emptyLocal');
  await until('document.querySelector("#rows .ready") && !document.getElementById("open").disabled');
  await click('#open');
  await until('document.querySelectorAll("#rows tr.ready").length===2');
  // Even a station running in "play CUE at OUT" must not take a separate
  // bulletin without an explicit decision to leave the station.
  await js('const end=document.querySelector("#rows select");end.value="cue";end.dispatchEvent(new Event("change",{bubbles:true}));');
  await until('desk.load().then(s=>s.lists[0].rows[0].end==="cue")');
  await click('#rows tr:first-child td[data-field=title]');
  await click('#cue');
  await until('window.last?.cueState==="ready"');
  await click('#take');
  await until('last.state==="playing" && last.cueState==="ready" && last.autoTake');
  await click('#pause');
  await until('last.state==="paused"');
  const read=()=>js('[last.studioTake,last.currentId,last.cueToken,last.cueId]');
  const initial=await read();
  assert.ok(initial.every(Boolean));
  await click('#addBulletin');
  await js('document.getElementById("name").value="نشرة مسائية"');
  await click('#listForm .primary');
  await until('document.querySelectorAll("#listTabs button").length===2');
  await until('!document.querySelector("#modal").open && !document.getElementById("empty").hidden && !document.getElementById("open").disabled');
  await click('#emptyLocal');
  await until('document.querySelectorAll("#rows tr.ready").length===1');
  await click('#listTabs button:first-child');
  await until('document.querySelectorAll("#rows tr").length===2');
  await click('#pause');
  await until('last.state==="playing"');
  await click('#listTabs button:last-child');
  await wait(250);
  assert.deepEqual(await read(),initial);
  assert.equal(await js('last.state'),'playing');
  await click('#cue');
  await until('last.cueState==="ready" && last.cueToken!=='+JSON.stringify(initial[2]));
  const prepared=await read();
  assert.notEqual(prepared[3],initial[3]);
  assert.equal(prepared[1],initial[1]);
  assert.equal(await js('last.autoTake'),false,'bulletin must require a manual TAKE');
  await until('last.state==="held"');
  assert.deepEqual(await read(),prepared);
  await click('#take');
  await until('last.state==="playing" && last.studioTake>'+initial[0]);
  assert.equal((await read())[1],prepared[3]);
  await click('#listTabs button:first-child');
  await wait(250);
  assert.equal((await read())[1],prepared[3]);
  await click('#stop');
  await until('last.state==="idle"');
}
