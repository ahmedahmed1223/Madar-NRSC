// node tools/playout/desktopHarness.test.mjs tools/playout/desktopTrim.test.mjs
// Silent five-second WAV from the isolated harness. No studio or live output.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

export default async function trimChecks({desk,engine}) {
  assert.ok(!desk.isVisible() && !engine.isVisible());
  const js = source => desk.webContents.executeJavaScript(source);
  const [sound] = await js('desk.openFiles()');
  assert.equal(sound.kind,'audio');
  const clip = (id,outSec,end='hold') => ({
    ...sound,id,title:id,inSec:.2,outSec,end,sync:{showId:'test',storyId:id},
  });
  const send = async command =>
    assert.equal(await js('desk.command('+JSON.stringify(command)+')'),true,JSON.stringify(command));
  await js('desk.onReport(({thumbnail,...s})=>{window.latest=s});void 0');
  const latest = () => js('window.latest');
  async function until(match) {
    const deadline=Date.now()+10000;
    let s;
    do {
      s=await latest();
      if (s && match(s)) return s;
      await wait(25);
    } while (Date.now()<deadline);
    throw Error(String(match)+' '+JSON.stringify(s));
  }
  let serial=0;
  async function trim(s,outSec,ok,overrides={}) {
    const requestId='trim-'+(++serial);
    await send({type:'trimLive',requestId,id:s.currentId,take:s.studioTake,expectedOut:s.currentOut,outSec,...overrides});
    const result=await until(report=>report.trimResult?.requestId===requestId);
    assert.deepEqual(result.trimResult,{requestId,ok});
    assert.equal(result.currentOut,ok ? outSec : s.currentOut);
    assert.equal(result.currentIn,s.currentIn);
    assert.equal(result.studioTake,s.studioTake);
    return result;
  }
  async function stop() {
    await send({type:'stop'});
    const idle=await until(s=>s.state==='idle' && !s.currentId && !s.cueId);
    assert.ok(!idle.mayTrimLive && idle.currentIn===undefined && idle.currentOut===undefined);
  }
  await until(s=>s.state==='idle');
  const a=clip('A',2,'next'), b=clip('B',1.4);
  await send({type:'switch',row:a,following:[b]});
  const first=await until(s=>s.currentId==='A' && s.cueState==='ready' && s.state==='playing');
  assert.ok(first.mayTrimLive && first.autoTake);
  assert.equal(first.currentIn,a.inSec);
  assert.equal(first.currentOut,a.outSec);
  assert.deepEqual(first.studioCurrent,a.sync);
  assert.deepEqual(first.studioNext,b.sync);
  await send({type:'pause'});
  const paused=await until(s=>s.state==='paused');
  assert.equal(paused.mayTrimLive,true);
  await trim(paused,4,false,{id:'B'});
  await trim(paused,4,false,{take:first.studioTake+1});
  await trim(paused,4,false,{expectedOut:2.01});
  await trim(paused,5.01,false);
  await trim(paused,paused.position+.49,false);
  const longer=await trim(paused,5,true,{inSec:1,end:'hold',src:'file:///ignored'});
  assert.equal(longer.position,paused.position);
  assert.equal(longer.state,'paused');
  assert.equal(longer.currentEnd,'next');
  await trim(longer,4,false,{expectedOut:first.currentOut});
  await send({type:'resume'});
  const pastOldEnd=await until(s=>s.currentId==='A' && s.position>2.1);
  const shorter=await trim(pastOldEnd,pastOldEnd.position+1.1,true);
  assert.ok(shorter.position>=pastOldEnd.position && shorter.position<shorter.currentOut);
  assert.equal(shorter.autoTake,true);
  assert.equal(shorter.cueToken,first.cueToken);
  assert.deepEqual(shorter.studioCurrent,first.studioCurrent);
  assert.deepEqual(shorter.studioNext,first.studioNext);
  const next=await until(s=>s.currentId==='B' && s.state==='playing');
  assert.deepEqual(next.trimResult,shorter.trimResult);
  assert.equal(next.studioTake,first.studioTake+1);
  assert.equal(next.currentOut,b.outSec);
  await stop();

  // A new take of the same row uses its original trim. A manually prepared
  // deck must retain its token and wait for TAKE after the shortened OUT.
  await send({type:'switch',row:a,following:[]});
  await until(s=>s.currentId==='A' && s.state==='playing');
  await send({type:'cue',row:b,following:[]});
  const manual=await until(s=>s.cueId==='B' && s.cueState==='ready');
  assert.equal(manual.currentOut,a.outSec);
  await trim(manual,4,false,{take:first.studioTake});
  const changed=await trim(manual,1.65,true);
  assert.equal(changed.autoTake,false);
  assert.equal(changed.cueToken,manual.cueToken);
  const late=await until(s=>s.state==='playing' && s.currentId==='A' && !s.mayTrimLive);
  assert.ok(late.currentOut-late.position<.5);
  await trim(late,4,false);
  const held=await until(s=>s.state==='held');
  assert.equal(held.position,1.65);
  assert.equal(held.cueToken,manual.cueToken);
  await trim(held,4,false);
  await send({type:'take',id:'B',cueToken:manual.cueToken});
  await until(s=>s.currentId==='B' && s.state==='playing');
  await stop();

  // Scheduled playlist cuts with and without protection, pinned schedules,
  // standalone loops and grouped repetitions all retain their original cuts.
  for (const protect of [false,true]) {
    await send({type:'switch',row:clip('lead',1,'next'),following:[b],protect});
    for (const id of ['lead','B']) {
      const scheduled=await until(s=>s.currentId===id && s.state==='playing');
      assert.equal(scheduled.mayTrimLive,false);
      await trim(scheduled,4,false);
    }
    await stop();
  }
  for (const [row,...following] of [
    [{...a,scheduledId:'pinned',end:'hold'}],
    [{...a,end:'loop'}],
    [a,b].map((item,index)=>({...item,range:{id:'group',index,size:2,count:2,pass:1}})),
  ]) {
    await send({type:'switch',row,following});
    const fixed=await until(s=>s.currentId==='A' && s.state==='playing');
    assert.equal(fixed.mayTrimLive,false);
    await trim(fixed,4,false);
    await stop();
  }
}
