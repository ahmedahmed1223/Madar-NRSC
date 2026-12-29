// Run via desktopHarness.test.mjs with Demo/opening.mp4 only. No visible windows or output.
import assert from 'node:assert/strict';
import {basename} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

export default async function detachedPreview({desk,engine,desktop,files}) {
  assert.deepEqual(files.map(file=>basename(file)),['opening.mp4']);
  const run=source=>desk.webContents.executeJavaScript(source,true).catch(error=>{
    throw Error('Desk: '+source+' '+error);
  });
  async function until(check,message) {
    const deadline=Date.now()+12000;
    do {
      if (await check()) return;
      await wait(50);
    } while (Date.now()<deadline);
    throw Error(message);
  }
  const ready=expr=>until(()=>run(expr),expr);
  const click=id=>run('el("'+id+'").click()');
  await run(`
    window.el=id=>document.getElementById(id);
    window.pv=el("preview");
    desk.onReport(({cueId,cueState,cueToken,currentId,state})=>{
      window.last={cueId,cueState,cueToken,currentId,state};
    });
    void 0
  `);
  await click('emptyLocal');
  await ready('document.querySelector("#rows .status.ready") && !pv.seeking && pv.readyState>=2 && pv.videoWidth');
  const pressed='el("popPreview").getAttribute("aria-pressed")==="true"';
  const opened=()=>until(()=>desktop.preview?.webContents?.getURL().includes('/preview.html') &&
    !desktop.preview.webContents.isLoading(),'PVW did not load');
  const mirror=source=>desktop.preview.webContents.executeJavaScript(source).catch(error=>{
    throw Error('PVW: '+source+' '+error);
  });
  // Compare actual downsampled pixels with the desk decoder before and after a paused seek.
  const pixels=(source,inset=false)=>`(()=>{
    const out=document.createElement("canvas"), ctx=out.getContext("2d");
    out.width=64; out.height=36;
    try { ctx.drawImage(${source},${inset?'16,9,32,18':'0,0,64,36'}); } catch (error) {
      if (error.name!=="InvalidStateError") return error.message;
    }
    return [...ctx.getImageData(0,0,64,36).data].filter((_,i)=>i%4!==3);
  })()`;
  const error=(a,b)=>a.reduce((sum,value,i)=>sum+Math.abs(value-b[i]),0)/a.length;
  const sample=async()=>{
    const frame=await mirror(pixels('document.querySelector("canvas")'));
    if (typeof frame==='string') throw Error(frame);
    return frame;
  };
  async function matchesDesk(inset=false) {
    await ready('pv.paused && !pv.seeking && pv.readyState>=2');
    const expected=await run(pixels('pv',inset));
    assert.ok(expected.some(value=>value>80),'Fixture should have visible pixels');
    await until(async()=>error(expected,await sample())<6,'Detached frame differs from paused PVW');
    return sample();
  }
  await click('popPreview');
  await opened();
  await run('el("scrub").value="2";el("scrub").dispatchEvent(new Event("input"))');
  await ready('Math.abs(pv.currentTime-2)<.04');
  await matchesDesk();
  await click('frameTool');
  await ready('!el("framePanel").hidden');
  await run('el("scaleAmount").value="50";el("scaleAmount").dispatchEvent(new Event("input"))');
  await matchesDesk(true);
  await click('scaleCancel');
  await matchesDesk();
  await click('popPreview');
  await until(()=>!desktop.preview,'Manual PVW should close');

  await click('cue');
  await ready('last.cueState==="ready" && last.cueToken && !el("trim").disabled');
  const cue=await run('last');
  await click('trim');
  await ready('!el("trimPanel").hidden');
  assert.equal(await run('el("autoPreview").checked'),true,'Video trim should open a separate PVW by default');
  await ready(pressed);
  await opened();
  const win=desktop.preview;
  assert.ok(win.isResizable() && win.isMovable() && win.isMaximizable());
  assert.ok(!desk.isVisible() && !engine.isVisible() && !win.isVisible());
  assert.notEqual(win.webContents.session,engine.webContents.session);
  assert.equal(await mirror('typeof desk+typeof engine+typeof process+typeof require'),'undefined'.repeat(4));
  assert.equal(await mirror('document.querySelectorAll("canvas").length'),1);
  assert.equal(await mirror('document.querySelectorAll("video,audio,button").length'),0);
  assert.ok(win.webContents.isAudioMuted());
  const seek=async seconds=>{
    await run('el("cutIn").value="'+seconds+'";el("cutIn").dispatchEvent(new Event("input"))');
    await ready('Math.abs(pv.currentTime-'+seconds+')<.04');
    return matchesDesk();
  };
  const first=await seek(2);
  win.setContentSize(640,480);
  const second=await seek(8);
  assert.notDeepEqual(first,second,'Paused seek should repaint the detached frame');
  await click('cutPlay');
  await ready('!pv.paused && pv.currentTime>8.4');
  await until(async()=>error(second,await sample())>0,'PVW playback should advance');
  await click('cutPlay');
  await matchesDesk();
  assert.deepEqual(await run('last'),cue);
  await click('cutCancel');
  await until(()=>win.isDestroyed(),'Auto-opened PVW should close on trim cancel');
  await ready('!('+pressed+')');

  await click('trim');
  await opened();
  await click('popPreview');
  await ready('!('+pressed+')');
  await click('popPreview');
  await opened();
  const manual=desktop.preview;
  await click('cutCancel');
  await wait(150);
  assert.ok(!manual.isDestroyed() && manual===desktop.preview,'A manual re-open during trim supersedes auto-open');
  await click('trim');
  await click('cutCancel');
  await wait(150);
  assert.ok(!manual.isDestroyed() && manual===desktop.preview,'Keep an already detached PVW open');
  manual.close();
  await ready('!('+pressed+')');
  await click('trim');
  await opened();
  await click('autoPreview');
  await until(()=>!desktop.preview,'Opting out should close the auto-opened preview');
  await click('cutCancel');
  await click('trim');
  await ready('!el("trimPanel").hidden && !el("autoPreview").checked');
  assert.equal(await run(pressed),false);
  assert.ok(!desktop.preview);
  await click('cutCancel');
  // A rapid open/close during load must not revive the old window or lose a newer one.
  await run('el("popPreview").click();el("popPreview").click();el("popPreview").click()');
  await opened();
  await ready(pressed);
  const final=desktop.preview;
  assert.deepEqual(await run('last'),cue);
  desk.destroy();
  await until(()=>final.isDestroyed(),'Desk loss should close PVW');
  assert.ok(!engine.isDestroyed());
}
