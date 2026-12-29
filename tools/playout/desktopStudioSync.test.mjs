// Run through desktopHarness.test.mjs with the default WAV fixture.
// The only mocked native action is selecting a private temporary studio folder.
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {dialog} from 'electron';

export default async function exercise({desk,dir}) {
  const studio=join(dir,'studio');
  await mkdir(studio);
  const js=expr=>desk.webContents.executeJavaScript(expr,true);
  const click=selector=>js('document.querySelector('+JSON.stringify(selector)+').click()');
  const frame=async()=>JSON.parse(await readFile(join(studio,'MadarStudio.clock.json'),'utf8'));
  async function expectSoon(fn) {
    for(let i=0;i<110;i++){
      try{if(await fn()) return;}catch(e){if(e.code!=='ENOENT')throw e;}
      await wait(60);
    }
    throw Error('Timed out: '+fn+' '+JSON.stringify(await js('desk.studioSync()')));
  }
  await expectSoon(()=>js('!document.querySelector("#studioSync").disabled && document.querySelector("#saveStatus").textContent==="قائمة محلية"'));
  const doc={title:'اختبار الساعة',bulletinId:'studio-b1',playout:[
    {id:'first',title:'الافتتاح',mediaName:'sample.wav',kind:'audio',duration:5,end:'hold'},
    {id:'second',title:'التقرير',mediaName:'sample.wav',kind:'audio',duration:5,end:'hold'},
  ]};
  await click('#emptyRundown');
  await js('(()=>{const input=document.querySelector("#manifest"),d=new DataTransfer();d.items.add(new File(['+JSON.stringify(JSON.stringify(doc))+'],"demo.madar.json"));input.files=d.files;input.dispatchEvent(new Event("change"));})()');
  await expectSoon(()=>js('!document.querySelector("#localReview").hidden'));
  await click('#pickMedia');
  await expectSoon(()=>js('!document.querySelector("#pickMedia").disabled'));
  await click('#localForm .primary');
  await expectSoon(()=>js('document.querySelectorAll("#rows .status.ready").length===2'));
  const picker=dialog.showOpenDialog;
  try {
    dialog.showOpenDialog=async (_win,opts)=>{
      assert(opts.properties.includes('openDirectory'));
      return {canceled:false,filePaths:[studio]};
    };
    await click('#studioSync');
    await click('#studioNetwork');
    await expectSoon(async()=>(await frame()).State==='idle');
  } finally {dialog.showOpenDialog=picker;}
  await click('#close');
  await click('#rows tr:first-child [data-act=cue]');
  await expectSoon(async()=>(await frame()).NextId==='first');
  assert.equal((await frame()).StoryId,'');
  await click('#take');
  await expectSoon(async()=>(await frame()).StoryId==='first');
  const opened=await frame();
  assert.equal(opened.Take,1);
  assert.equal(opened.ShowId,doc.bulletinId);
  await click('#pause');
  await expectSoon(async()=>(await frame()).State==='paused');
  await click('#rows tr:last-child [data-act=cue]');
  await expectSoon(async()=>(await frame()).NextId==='second');
  await wait(650);
  const paused=await frame();
  assert.equal(paused.Take,1);
  assert.equal(paused.StoryId,'first');
  assert(paused.Beat>opened.Beat);
  await click('#take');
  await expectSoon(async()=>(await frame()).StoryId==='second');
  assert.equal((await frame()).Take,2);
  await click('#stop');
  await expectSoon(async()=>(await frame()).State==='idle');
  await js('desk.studioSync({mode:"off"})');
  assert.equal((await js('desk.studioSync()')).state,'off');
}
