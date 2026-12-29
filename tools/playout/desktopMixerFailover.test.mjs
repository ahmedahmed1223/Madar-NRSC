// Hidden, muted Electron. Only localhost, no output transport. Two independent feeds.
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {sender,loopbackSource} from './liveInputLoopback.test.mjs';
import {makeScene} from './mixScene.mjs';
import {cut} from './mixTransition.mjs';
export default async function exercise({desk,engine,dir}){
  const run=js=>desk.webContents.executeJavaScript(js,true);
  const invoke=(method,value)=>run('desk.'+method+'('+JSON.stringify(value)+')');
  const report=()=>run('window.checked');
  const wait=async(predicate,ms=8000)=>{
    const start=Date.now();let s;
    while(Date.now()-start<ms){
      s=await report();
      if(s && predicate(s))return s;
      await delay(50);
    }
    throw Error('Timed out '+String(predicate)+' '+JSON.stringify(s));
  };
  await run(`desk.onReport(s=>window.checked={
    rev:s.mixer?.revision,owned:s.mixer?.owned,protected:s.mixer?.protectedIds,
    lost:s.mixer?.lost,moving:s.mixer?.moving,shot:s.studioTake,
    ready:Object.keys(s.mixer?.sources||{}).filter(id=>s.mixer.sources[id].ready),
    modes:Object.fromEntries((s.audioDesk?.channels||[]).map(c=>[c.id,c.mode])),error:s.message
  });void 0`);
  await wait(s=>s.rev===0);
  const tx=[],ids=[];
  try {
    for(const protocol of ['srt','rtmp']){
      const end=await loopbackSource(protocol);
      const result=await invoke('liveInput',{action:'add',...end});
      assert.ok(result.ok);
      ids.push(result.sources.at(-1).id);
      await delay(620);
      tx.push(await sender(end,40));
    }
    await wait(s=>s.ready.length===2,14000);
    // The audio operator can open a guest before the director takes the video.
    const id=ids[0];
    const mode=value=>invoke('command',{type:'audioDesk',op:'channel',id,key:'mode',value});
    await wait(s=>s.modes[id]==='afv'&&!s.owned&&!s.protected.includes(id));
    assert.equal(await mode('on'),true);
    await wait(s=>s.modes[id]==='on'&&!s.owned&&s.protected.includes(id));
    assert.deepEqual(await invoke('liveInput',{action:'remove',id}),{ok:false,reason:'protected'});
    assert.equal(await mode('off'),true);
    await wait(s=>s.modes[id]==='off'&&!s.protected.includes(id));
    assert.equal(await mode('afv'),true);
    await wait(s=>s.modes[id]==='afv'&&s.ready.includes(id));
    const scene=makeScene('duo',ids);
    scene.layers[1].ry=12;
    const take=(revision,scene,fallback='')=>invoke('command',{type:'sceneTake',scene,revision,fallback,transition:cut});
    assert.equal(await take(0,scene,ids[0]),true);
    await wait(s=>s.rev===1 && s.owned && s.protected.length===2);
    const file=await run('desk.openFiles()').catch(()=>null);
    const basic=Array.isArray(file)?file[0]:file?.items?.[0];
    assert.ok(basic?.src);
    const row={id:'blocked',src:basic.src,title:'blocked',kind:'image',inSec:0,outSec:6,end:'next'};
    assert.equal(await invoke('command',{type:'switch',row,following:[]}),true);
    await wait(s=>s.error && s.shot===0 && s.owned);
    for(const id of ids)assert.equal((await invoke('liveInput',{action:'remove',id})).ok,false);
    const performance=await engine.webContents.executeJavaScript(`new Promise(r=>{
      const start=performanceNow(), delays=[];
      function performanceNow(){return window.performance.now()}
      let last=start;
      const timer=setInterval(()=>{
        const now=performanceNow(); delays.push(now-last);last=now;
        if(now-start>2800){clearInterval(timer);delays.sort((a,b)=>a-b);
          r({ticks:delays.length,p95Ms:delays[Math.floor(delays.length*.95)],maxMs:delays.at(-1)})}
      },40)
    })`);
    await writeFile(join(dir,'mixer-ticks.json'),JSON.stringify(performance));
    assert.equal((await report()).lost,false);
    tx[1].kill();
    const fallback=await wait(s=>s.ready.length===1&&s.rev>1&&s.owned);
    assert.deepEqual(fallback.protected,[ids[0]]);
    assert.equal(fallback.shot,0);
    assert.equal((await invoke('liveInput',{action:'remove',id:ids[1]})).ok,true);
    await invoke('command',{type:'stop'});
    await wait(s=>!s.owned);
    assert.equal((await invoke('liveInput',{action:'remove',id:ids[0]})).ok,true);
  } finally {for(const child of tx)child.kill()}
}
