// Run via desktopHarness with a small still frame. Hidden windows only.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
export default async function exercise({desk,engine,dir}){
  const run=js=>desk.webContents.executeJavaScript(js,true);
  const errors=[];
  for(const w of [desk,engine]) w.webContents.on('console-message',(_e,d)=>{if(d.level==='error') errors.push(d.message);});
  const click=selector=>run('document.querySelector('+JSON.stringify(selector)+').click()');
  const snap=async name=>{
    await desk.webContents.capturePage();await delay(300);
    await writeFile(join(dir,name+'.png'),(await desk.webContents.capturePage()).toPNG());
  };
  const until=async(condition)=>{
    for(let i=0;i<60;++i){if(await run(condition))return;await delay(100);}
    await snap('fail-mix');
    throw Error(condition+' '+await run('document.body.innerText.slice(-680)')+errors.join(','));
  };
  desk.setContentSize(1366,768);
  await run('window.desk.onReport(s=>window.qaReport=s);true');
  await until('window.qaReport?.mixer?.revision===0');
  await click('#open');
  await until('document.querySelector("#rows tr") && !document.querySelector("#cue").disabled');
  await click('[data-view="mix"]');
  await click('[data-page="scenes"]');
  await until('!document.querySelector("#linkScene").disabled');
  await click('#linkScene');
  await until('document.querySelector("#rows tr .fxTag")?.innerText==="DVE"');
  await click('[data-view="list"]');
  await click('#transitionTool');
  await run('document.querySelector("#itemFx select").value="dissolve"; document.querySelector("#fxApply").click()');
  await until('document.querySelector("#transitionTool").textContent==="MIX"');
  await click('#cue');
  await until('window.qaReport?.cueToken');
  await click('#take');
  await until('window.qaReport?.currentId && window.qaReport.mixer.owned');
  const take=await run('window.qaReport.studioTake');
  await click('[data-view="mix"]');
  for(const tab of ['inputs','audio','scenes']){
    await click('[data-page="'+tab+'"]');
    if(tab==='audio')await until('window.qaReport?.audioDesk?.channels?.length>=2');
    if(tab==='scenes')await until('document.querySelector("#cutScene")?.disabled===false');
    await snap('desk-'+tab);
    assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'),true);
    assert.equal(await run('window.qaReport.studioTake'),take);
  }
  // Cancelling a T-bar move must return authority to the linked playlist row.
  // A matching picture alone is insufficient: manualOwner blocks automation.
  const linked=await run('window.qaReport.mixer.revision');
  assert.equal(await run('window.qaReport.mixer.manualOwner'),false);
  const lever=value=>run(`{
    const el=document.querySelector('#sceneLever');
    if(el.disabled)throw Error('T-bar unavailable');
    el.value=${value};el.dispatchEvent(new Event('input',{bubbles:true}));
  }`);
  await lever(50);
  await until('window.qaReport.mixer.manual && window.qaReport.mixer.progress===0.5');
  await lever(0);
  await until('!window.qaReport.mixer.moving && window.qaReport.mixer.revision>'+linked);
  assert.equal(await run('window.qaReport.mixer.owned && !window.qaReport.mixer.manualOwner'),true);
  assert.equal(await run('window.qaReport.studioTake'),take);
  const revision=await run('window.qaReport.mixer.revision');
  await click('#autoScene');
  await until('window.qaReport.mixer.owned && !window.qaReport.mixer.moving && window.qaReport.mixer.revision>'+revision);
  assert.equal(await run('window.qaReport.mixer.manualOwner'),true);
  await click('#mixBack');
  await until('!window.qaReport.mixer.owned && !window.qaReport.mixer.moving');
  assert.equal(await run('window.qaReport.studioTake'),take);
  await click('#language');
  await until('document.documentElement.lang==="en"');
  await click('#theme');
  desk.setContentSize(1024,680);
  await snap('desk-en');
  await click('[data-page="audio"]');
  await snap('desk-audio-en');
  assert.equal(await run('window.qaReport.studioTake'),take);
  await run('window.desk.command({type:"stop"})');
  await until('!window.qaReport.currentId');
  assert.deepEqual(errors,[]);
}
