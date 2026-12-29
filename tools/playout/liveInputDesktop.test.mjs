// Via desktopHarness.test.mjs only. Synthetic localhost feeds, no PGM transport or NDI.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loopbackSource, sender } from './liveInputLoopback.test.mjs';
import { webInput } from './liveInputWeb.mjs';

export default async function liveCheck({desk,engine,dir}) {
  const run=script=>desk.webContents.executeJavaScript(script,true);
  const errors=[];
  desk.webContents.on('console-message',(_event,details)=>{if(details.level==='error')errors.push(details.message)});
  const link=data=>run('desk.liveInput('+JSON.stringify(data)+')');
  const timeout=async(check,ms=10000)=>{
    const deadline=Date.now()+ms;
    do {if(await check())return}while(Date.now()<deadline && (await wait(70),true));
    throw Error('Timeout. Mixer report '+JSON.stringify(await run('window.reportCheck'))+
      ' '+await run('document.getElementById("mixInputs")?.innerText')+' '+errors.join(','));
  };
  await run('window.reportCheck={}; desk.onReport(s=>window.reportCheck=Object.fromEntries(Object.entries(s.mixer?.sources||{}).map(([id,r])=>[id,{status:r.status,ready:r.ready,audio:r.audio,thumb:r.thumbnail?.length}]))); void 0');
  await timeout(async()=> (await link({action:'list'})).ok);
  const snap=async file=>{
    await desk.webContents.capturePage();
    await wait(220);
    await writeFile(join(dir,file+'.png'),(await desk.webContents.capturePage()).toPNG());
  };
  const click=selector=>run('document.querySelector('+JSON.stringify(selector)+').click()');
  const select=(target,value)=>run('(()=>{const el=document.querySelector('+JSON.stringify(target)+');el.value='+JSON.stringify(value)+';el.dispatchEvent(new Event("change"));})()');
  desk.setContentSize(1366,768);
  await click('[data-view=mix]');
  await click('[data-page=inputs]');
  await click('.input-bank-head button');
  await select('#mixInputs select[name=type]','srt');
  await snap('srt-form');
  await select('#mixInputs select[name=type]','ndi');
  await click('.input-bank-head button');
  await click('#routes');
  await timeout(()=>run('document.getElementById("dest")?.value==="test"'));
  await select('#dest','rtmps');
  assert.ok(await run('!document.getElementById("publishServer").hidden && !document.getElementById("routeSecret").disabled'));
  await snap('rtmps-settings');
  await run('document.getElementById("routeSecret").value="fake-ephemeral-key"; void 0');
  await select('#dest','srt');
  await select('#srtCipher','aes');
  assert.ok(await run('!document.getElementById("routeSecret").value && !document.getElementById("routeSecret").disabled'));
  await snap('srt-settings');
  await click('#close');
  assert.equal((await link({action:'add',type:'web',approved:true,url:'https://127.0.0.1/',name:'private'})).ok,false);
  for(const type of ['srt','rtmp']){
    const endpoint=await loopbackSource(type);
    const added=await link({...endpoint,action:'add'});
    assert.equal(added.ok,true,JSON.stringify(added));
    const id=added.sources[0].id;
    const report=()=>run('window.reportCheck["'+id+'"]');
    await timeout(async()=>!!(await report()));
    await wait(500);
    const tx=await sender(endpoint,8);
    try{
      await timeout(async()=>{const r=await report();return r?.ready && r?.audio && r?.thumb>1000},11000);
      await timeout(()=>run('!!document.querySelector("#mixInputs .input-source[data-state=ready] img") && document.querySelector(".input-count").innerText.includes("1 / 8")'),2500);
      await snap(type+'-connected');
      assert.equal(await engine.webContents.executeJavaScript('document.querySelector("canvas").width'),1920);
      if(type==='srt'){
        tx.kill();
        await timeout(async()=>!(await report())?.ready);
        await timeout(async()=> (await report())?.status==='reconnecting');
        await wait(550);
        const next=await sender(endpoint,6);
        try{await timeout(async()=> (await report())?.ready)}finally{next.kill()}
      }
      assert.equal((await link({action:'remove',id})).ok,true);
      await timeout(async()=>!(await report()));
    }finally{tx.kill()}
  }
  // Exercise actual sandboxed HTTPS rendering with both DNS and transport replaced.
  const {BrowserWindow,session}=await import('electron');
  const wire={},config={alpha:true,url:'https://graphics.example.test/slide'};
  let requests=0,closed=false;
  const stream=webInput({BrowserWindow,session,config,wire,done(){closed=true},
    resolveHost:async()=>({address:'1.1.1.1'}),
    retrievePage:async url=>{
      requests++;
      assert.equal(url.origin,'https://graphics.example.test');
      return new Response('<body style="background:#2460cc"><img src="https://private.test/image"></body>',
        {headers:{'Content-Type':'text/html'}});
    }});
  const reader=stream.getReader();
  try{
    const header=await reader.read();
    assert.equal(header.value?.[0],112,'web header or timeout');
    const frame=await reader.read();
    assert.deepEqual([...frame.value.slice(0,4)],[137,80,78,71]);
    assert.equal(requests,1);
  }finally{await reader.cancel()}
  assert.ok(closed);
}
