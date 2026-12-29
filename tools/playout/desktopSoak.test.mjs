// node tools/playout/desktopHarness.test.mjs tools/playout/desktopSoak.test.mjs
// Bounded churn test, not an overnight certification. No output, user files
// or station credentials. The harness generates a private silent WAV.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

// Installed after startup in the private renderer. Count only timers created
// during playback, excluding its two permanent drawing and status intervals.
function instrument() {
  const timers=new Set(), media=[];
  const timeout=window.setTimeout, cancel=window.clearTimeout;
  const interval=window.setInterval, cancelInterval=window.clearInterval;
  const create=document.createElement.bind(document);
  let allocated=0;
  window.setTimeout=(fn,ms,...args)=>{
    const id=timeout(()=>{timers.delete(id);fn(...args);},ms);
    timers.add(id);
    return id;
  };
  window.setInterval=(...args)=>{
    const id=interval(...args);
    timers.add(id);
    return id;
  };
  window.clearTimeout=id=>{timers.delete(id);cancel(id);};
  window.clearInterval=id=>{timers.delete(id);cancelInterval(id);};
  document.createElement=(...args)=>{
    const element=create(...args);
    if (element instanceof HTMLMediaElement) {
      media.push(new WeakRef(element));
      allocated++;
    }
    return element;
  };
  window.soakResources=()=>{
    const alive=media.map(ref=>ref.deref()).filter(Boolean);
    media.length=0;
    for (const element of alive) media.push(new WeakRef(element));
    return {timers:timers.size,allocated,retained:alive.length,attached:alive.filter(el=>el.hasAttribute('src')).length};
  };
}

async function memory(win,metrics) {
  const debug=win.webContents.debugger;
  const heap=await debug.sendCommand('Runtime.getHeapUsage');
  const dom=await debug.sendCommand('Memory.getDOMCounters');
  const process=metrics.find(m=>m.pid===win.webContents.getOSProcessId());
  return {heap:heap.usedSize,external:heap.backingStorageSize,privateKiB:process?.memory.privateBytes,...dom};
}

export default async function soak({desk,engine,files,dir}) {
  assert.deepEqual(files,[join(dir,'sample.wav')]);
  const {app}=await import('electron');
  const started=Date.now(), samples=[];
  const windows=[desk,engine];
  assert.ok(windows.every(win=>!win.isVisible() && win.webContents.isAudioMuted()));
  const run=code=>desk.webContents.executeJavaScript(code);
  const [sound]=await run('desk.openFiles()');
  assert.equal(sound.kind,'audio');
  const clip=(id,end='hold',outSec=4)=>({...sound,id,title:id,inSec:.04,outSec,end});
  const send=async cmd=>assert.equal(await run('desk.command('+JSON.stringify(cmd)+')'),true,cmd.type);
  await run('desk.onReport(({thumbnail,...s})=>window.last=s);void 0');
  async function until(match) {
    const deadline=Date.now()+5500;
    let latest;
    do {
      latest=await run('window.last');
      if (latest && match(latest)) return latest;
      await wait(15);
    } while (Date.now()<deadline);
    throw Error(String(match)+' '+JSON.stringify(latest));
  }
  async function stop() {
    await send({type:'stop'});
    return until(s=>s.state==='idle' && !s.currentId && !s.cueId && !s.mix.bedSrc);
  }
  const debug=windows.map(w=>w.webContents.debugger);
  try {
    for (const session of debug) session.attach('1.3');
    await engine.webContents.executeJavaScript('('+instrument.toString()+')()');
    await until(s=>s.state==='idle');
    for (let batch=0; batch<6; batch++) {
      // Replace a loading CUE, take its replacement, and interrupt the
      // previous active decoder. Reuse one handle throughout all batches.
      await send({type:'bed',src:sound.src});
      for (let index=0;index<8;index++) {
        const id='manual-'+index;
        await send({type:'cue',row:clip('superseded'),following:[]});
        await send({type:'cue',row:clip(id),following:[]});
        const ready=await until(s=>s.cueId===id && s.cueToken);
        await send({type:'take',id,cueToken:ready.cueToken});
        await until(s=>s.state==='playing' && s.currentId===id && !s.cueId);
      }
      await stop();
      await send({type:'switch',row:clip('loop','loop',.45),following:[]});
      const looping=await until(s=>s.state==='playing' && s.currentId==='loop');
      await wait(1030);
      const still=await run('window.last');
      assert.equal(still.state,'playing');
      assert.equal(still.studioTake,looping.studioTake);
      await stop();

      const [row,next]=[0,1].map(index=>({
        ...clip('pair-'+index,index?'hold':'next',.51),
        range:{id:'group',index,size:2,count:2,pass:1},
      }));
      await send({type:'switch',row,following:[next]});
      const end=await until(s=>s.state==='held' && s.currentRange?.pass===2 && s.currentId===next.id);
      assert.equal(end.studioTake,(batch+1)*13);
      await send({type:'cue',row:clip('cancel'),following:[]});
      await stop();
      await wait(280);
      // Compare like-for-like after decoder teardown and a full GC. Report
      // native private memory separately: allocator caches can stay warm.
      await Promise.all(debug.map(session=>session.sendCommand('HeapProfiler.collectGarbage')));
      await wait(500);
      await Promise.all(debug.map(session=>session.sendCommand('HeapProfiler.collectGarbage')));
      const metrics=app.getAppMetrics();
      const resources=await engine.webContents.executeJavaScript('soakResources()');
      const sample={batch:batch+1,elapsedMs:Date.now()-started,takes:end.studioTake,resources,
        engine:await memory(engine,metrics),desk:await memory(desk,metrics)};
      samples.push(sample);
      await writeFile(join(dir,'soak.json'),JSON.stringify(samples,null,2));
      assert.ok(resources.allocated>0);
      assert.equal(resources.attached,0);
      assert.equal(resources.timers,0);
      assert.equal(await run('last.state==="idle" && !last.cueId && !last.currentId && !last.taking'),true);
    }
    // Discard the first warm-up batch. Catch sustained retention without
    // assuming a precise heap size across Windows and Electron versions.
    const warm=samples[1], last=samples.at(-1);
    assert.ok(last.resources.retained<=warm.resources.retained+2,'detached players accumulated');
    for (const key of ['engine','desk']) {
      assert.ok(last[key].heap-warm[key].heap<8*1024*1024,key+' retained heap');
      assert.ok(last[key].nodes-warm[key].nodes<200,key+' detached DOM nodes');
    }
  } finally {
    for (const session of debug) if (session.isAttached()) session.detach();
  }
}
