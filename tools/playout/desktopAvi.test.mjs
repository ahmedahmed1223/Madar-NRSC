// Pass a 32-second synthetic MJPEG AVI to the isolated, muted desktopHarness.
// Exercise the real protocol, decoder, SourceBuffer, preview and output deck.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

export default async function testAvi({desk}) {
  const run = code => desk.webContents.executeJavaScript(code,true);
  async function until(condition) {
    const until = Date.now()+16000;
    while (Date.now()<until) {
      if (await run(condition)) return;
      await wait(80);
    }
    throw Error('AVI readiness timeout: '+condition);
  }
  await run('window.p=document.getElementById("preview");desk.onReport(v=>window.s=v);void 0');
  await run('document.getElementById("emptyLocal").click()');
  await until('document.querySelector("#rows .status.ready") && p.videoWidth>0 && p.readyState>=2');
  assert.ok(await run('p.muted && p.src.startsWith("blob:") && Math.abs(p.duration-32)<.1'));
  for (const time of [16,2,29,1,17,2,30,0]) {
    await run('p.currentTime='+time+';void 0');
    await until('!p.seeking && p.readyState>=2 && Math.abs(p.currentTime-'+time+')<.2');
  }
  await run('document.getElementById("trim").click()');
  await run('for (const [id,value] of [["cutIn","16"],["cutOut","18"]]) {const field=document.getElementById(id);field.value=value;field.dispatchEvent(new Event("input"))} document.getElementById("cutApply").click()');
  await until('!p.seeking && p.readyState>=2 && Math.abs(p.currentTime-16)<.2');
  await run('document.getElementById("cue").click()');
  await until('!document.getElementById("take").disabled');
  await run('document.getElementById("take").click()');
  await until('window.s.state==="playing" && window.s.position>0.18');
  await until('window.s.state==="held"');
  await run('document.getElementById("stop").click()');
  await until('window.s.state==="idle"');
}
