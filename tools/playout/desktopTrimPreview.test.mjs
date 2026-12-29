// node tools/playout/desktopHarness.test.mjs tools/playout/desktopTrimPreview.test.mjs artifacts/studio1060/avi/long.avi
// Only a 32-second synthetic MJPEG AVI in the hidden, muted local harness.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { basename } from 'node:path';

export default async function trimPreview({desk,engine,files,desktop}) {
  assert.equal(files.length,1);
  assert.equal(basename(files[0]),'long.avi');
  assert.ok(!desk.isVisible() && !engine.isVisible());
  assert.notEqual(desk.webContents.getOSProcessId(),engine.webContents.getOSProcessId());
  const run=code=>desk.webContents.executeJavaScript(code,true);
  async function until(condition) {
    const deadline=Date.now()+15000;
    do {
      if (await run(condition)) return;
      await wait(45);
    } while (Date.now()<deadline);
    throw Error(condition+' '+await run('JSON.stringify([window.last, pv.currentTime, pv.readyState, el("cutNotice").textContent, document.body.innerText.slice(0,550)])'));
  }
  async function click(id) {
    await until('!el("'+id+'").disabled && el("'+id+'").getClientRects().length>0');
    await run('el("'+id+'").click()');
  }
  const input=(id,value,event='input')=>run('(()=>{const field=el("'+id+'");field.value="'+value+'";field.dispatchEvent(new Event("'+event+'",{bubbles:true}));})()');
  async function verifyMonitor() {
    const pixels=source=>`(()=>{
      const c=document.createElement('canvas'),ctx=c.getContext('2d');
      c.width=64;c.height=36;
      ctx.drawImage(${source},0,0,64,36);
      return [...ctx.getImageData(0,0,64,36).data].filter((_,i)=>i%4!==3);
    })()`;
    const expected=await run(pixels('pv'));
    assert.ok(expected.some(v=>v>80));
    const deadline=Date.now()+5000;
    while(Date.now()<deadline) {
      const win=desktop.preview;
      if (win && !win.isDestroyed() && !win.webContents.isLoading() && win.webContents.getURL().includes('/preview.html')) {
        assert.ok(win.webContents.isAudioMuted() && !win.isVisible());
        const observed=await win.webContents.executeJavaScript(pixels('document.querySelector("canvas")'));
        if (observed.reduce((n,v,i)=>n+Math.abs(v-expected[i]),0)/observed.length<9) return;
      }
      await wait(80);
    }
    throw Error('Independent preview did not match the paused AVI frame');
  }
  await run(`
    window.el=id=>document.getElementById(id);
    window.pv=el("preview");
    window.track=[];
    desk.onReport(({thumbnail,...s})=>{
      window.last=s;
      if (s.state==="playing") track.push([performance.now(),s.position,s.studioTake,s.currentOut]);
    });
    void 0
  `);
  await click('emptyLocal');
  await until('document.querySelector("#rows .status.ready") && pv.videoWidth>0 && pv.readyState>=2');
  assert.ok(await run('pv.muted && pv.src.startsWith("blob:") && Math.abs(pv.duration-32)<.1'));
  await click('trim');
  await until('!el("trimPanel").hidden && el("trimPanel").dataset.live==="false"');
  await input('cutIn',2);
  await input('cutOut',1);
  assert.equal(await run('el("cutApply").disabled'),true);
  await input('cutOut',28);
  await until('pv.paused && !pv.seeking && pv.readyState>=2 && Math.abs(pv.currentTime-28)<.2');
  await verifyMonitor();
  await click('cutApply');
  const saved='desk.load().then(s=>s?.lists[0].rows[0]?.inSec===2 && s.lists[0].rows[0].outSec===28)';
  await until(saved);
  await until('el("trimPanel").hidden && !pv.seeking && pv.readyState>=2 && Math.abs(pv.currentTime-2)<.2');

  await click('cue');
  await click('take');
  await until('last.state==="playing" && last.position>2.25 && last.mayTrimLive');
  const first=await run('window.last');
  assert.equal(first.currentIn,2);
  assert.equal(first.currentOut,28);
  await click('trimLive');
  await until('!el("trimPanel").hidden && el("trimPanel").dataset.live==="true"');
  assert.ok(await run('el("cutIn").disabled && el("cutSetIn").disabled && el("cutHandleIn").disabled'));
  await input('cutOut',25);
  await until('!pv.seeking && pv.readyState>=2 && Math.abs(pv.currentTime-25)<.2');
  await click('cutBack');
  await until('!pv.seeking && pv.readyState>=2 && Math.abs(pv.currentTime-20)<.2');
  await input('cutRate',4,'change');
  assert.equal(await run('pv.playbackRate'),4);
  await click('cutPlay');
  await until('pv.currentTime>22 && pv.muted && pv.playbackRate===4');
  await click('cutPrev');
  await until('pv.paused && !pv.seeking && pv.readyState>=2');
  await input('cutOut',24);
  await until('!pv.seeking && pv.readyState>=2 && Math.abs(pv.currentTime-24)<.2');
  await verifyMonitor();

  // Every report from the other renderer must advance naturally, even as
  // the operator scrubs the monitor backwards and plays it at 4x speed.
  await until('last.position>'+first.position+'+.35');
  const samples=await run('track');
  const [start,position]=samples[0];
  let previous=position;
  for (const [time,now,take,out] of samples) {
    assert.equal(take,first.studioTake);
    assert.equal(out,28);
    assert.ok(now>=previous-.04 && now-position<=(time-start)/1000+.6,'unexpected program seek or rate change');
    previous=now;
  }
  assert.ok(await run(saved));
  await click('cutApply');
  await until('last.trimResult?.ok && last.currentOut===24 && el("trimPanel").hidden');
  assert.ok(await run('last.state==="playing" && last.currentIn===2 && pv.playbackRate===1'));
  assert.equal(await run('last.studioTake'),first.studioTake);
  assert.ok(await run(saved));
  await click('stop');
  await until('last.state==="idle"');
  assert.ok(await run(saved));
}
