// node tools/playout/desktopHarness.test.mjs tools/playout/desktopLoops.test.mjs
// Only the private harness's synthetic silent WAV, no user media or outputs.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

export default async function loops({desk,engine}) {
  assert.ok(!desk.isVisible() && !engine.isVisible());
  const js = source => desk.webContents.executeJavaScript(source);
  const [sound] = await js('desk.openFiles()');
  assert.equal(sound.kind,'audio');
  const clip = (id,end='hold',seconds=.72) => ({...sound,id,title:id,inSec:.12,outSec:.12+seconds,end});
  const group = (count,end='next',duration) => [0,1].map(index => ({
    ...clip(index ? 'B' : 'A',index ? end : 'next',duration),
    range:{id:'pair',index,size:2,count,pass:1},
  }));
  const tail = clip('C');
  const start = ([row,...rest]) => ({type:'switch',row,following:[...rest,tail]});
  const command = async (cmd,expected=true) =>
    assert.equal(await js('desk.command('+JSON.stringify(cmd)+')'),expected,JSON.stringify(cmd));
  await js(`window.played=[];desk.onReport(({thumbnail,...s})=>{
    window.last=s;
    if(s.state==='playing' && s.studioTake!==window.takeNumber) {
      window.takeNumber=s.studioTake;
      window.played.push(s.currentId+(s.currentRange?.pass||''));
    }
  });void 0`);
  async function until(match) {
    const deadline=Date.now()+12000;
    let s;
    do {
      s=await js('window.last');
      if (s && match(s)) return s;
      await wait(35);
    } while (Date.now()<deadline);
    throw Error(String(match)+' '+JSON.stringify(s)+' '+await js('JSON.stringify(played)'));
  }
  async function stop() {
    await command({type:'stop'});
    const idle=await until(s=>s.state==='idle' && !s.currentId && !s.cueId);
    assert.ok(!idle.currentRange && !idle.cueRange);
    await js('window.played=[]');
  }
  const exit = {type:'exitRange',id:'pair',pass:1};
  await until(s=>s.state==='idle');
  const [a,b] = group(2);
  for (const bad of [
    start([a]),start([b,a]),start([a,{...b,id:a.id}]),start([a,{...b,src:''}]),
    start([a,{...b,scheduledId:'protected'}]),start([{...a,end:'hold'},b]),
    ...[-1,1.2,1000].map(count=>start(group(count))),
    ...[{size:501},{id:''},{pass:2},{index:1}].map(invalid=>start([{...a,range:{...a.range,...invalid}},b])),
    {...exit,pass:0},{...exit,pass:.5},{...exit,id:''},
  ]) await command(bad,false);
  await command(exit);
  assert.equal((await js('window.last')).state,'idle');

  // The same file and row IDs are reused, but each take has a new cue token.
  await command(start([a,b]));
  const first = await until(s=>s.currentId==='A' && s.cueState==='ready');
  assert.deepEqual(first.currentRange,{...a.range,exiting:false});
  assert.equal(first.cueRange.index,1);
  assert.equal(first.mayOverrideEnd,false);
  await command({type:'following',rows:[tail]});
  await command({...exit,pass:2});
  const wrapping = await until(s=>s.currentId==='B' && s.currentRange?.pass===1 && s.cueState==='ready');
  assert.equal(wrapping.cueRange.pass,2);
  assert.equal(wrapping.cueRange.index,0);
  assert.notEqual(wrapping.cueToken,first.cueToken);
  await until(s=>s.currentId==='C' && s.state==='held');
  assert.deepEqual(await js('played'),['A1','B1','A2','B2','C']);
  await stop();

  // Exit after the engine has already cued the first clip of the next pass.
  await command(start(group(0,'hold',1.1)));
  const last=await until(s=>s.currentId==='B' && s.cueRange?.pass===2 && s.cueState==='ready');
  assert.equal(last.currentEnd,'next');
  assert.equal(last.autoTake,true);
  await command({type:'pause'});
  await until(s=>s.state==='paused');
  await command(exit);
  const exiting=await until(s=>s.currentRange?.exiting && s.cueId==='C' && s.cueState==='ready');
  assert.equal(exiting.currentEnd,'hold');
  assert.equal(exiting.autoTake,false);
  assert.ok(!exiting.cueRange);
  await command(exit);
  await command({type:'resume'});
  await until(s=>s.currentId==='B' && s.state==='held');
  assert.deepEqual(await js('played'),['A1','B1']);
  await stop();

  // Early exit honours the final NEXT and never re-enters the range.
  await command(start(group(0)));
  await until(s=>s.currentId==='A' && s.cueState==='ready');
  await command(exit);
  await until(s=>s.currentRange?.exiting && s.cueRange?.exiting);
  await until(s=>s.currentId==='C' && s.state==='held');
  assert.deepEqual(await js('played'),['A1','B1','C']);
  await stop();

  // Enter automatically from an unmarked lead, ignore the stale first-pass
  // exit, then replace the pending third pass with the actual next clip.
  await command(start([clip('lead','next'),...group(0)]));
  await until(s=>s.currentId==='A' && s.currentRange?.pass===2);
  await command(exit);
  await until(s=>s.currentId==='B' && s.cueRange?.pass===3);
  await command({...exit,pass:2});
  await until(s=>s.currentId==='C' && s.state==='held');
  assert.deepEqual(await js('played'),['lead','A1','B1','A2','B2','C']);
  await stop();

  // A manual replacement must survive stale automation and an old exit command.
  await command(start(group(0,'next',1)));
  await until(s=>s.currentId==='A' && s.cueState==='ready');
  await command({type:'cue',row:tail,following:[]});
  const manual=await until(s=>s.cueId==='C' && s.cueState==='ready');
  assert.ok(!manual.currentRange && !manual.cueRange && !manual.autoTake);
  await command(exit);
  await command({type:'following',rows:[a,b]});
  await until(s=>s.currentId==='A' && s.state==='held' && s.cueId==='C');
  await command({type:'take',id:'C',cueToken:manual.cueToken});
  await until(s=>s.currentId==='C' && s.state==='held' && !s.cueId);
  assert.deepEqual(await js('played'),['A1','C']);
  await stop();

  await command(start(group(0)));
  await until(s=>s.currentId==='A');
  await command({type:'switch',row:tail,following:[]});
  const cut=await until(s=>s.currentId==='C' && s.state==='held');
  assert.ok(!cut.currentRange && !cut.cueRange && !cut.cueId);
  await stop();

  await command(start(group(0)));
  await until(s=>s.cueRange?.pass===2 && s.cueState==='ready');
  await stop();
  await command(exit);
  await command({type:'following',rows:[a,b]});
  await wait(850);
  const stopped=await js('window.last');
  assert.ok(stopped.state==='idle' && !stopped.currentId && !stopped.cueId);
  assert.deepEqual(await js('played'),[]);

  // Desktop edits cannot replace a pinned scheduled pair with a loop.
  const scheduledId='fixed';
  await command({type:'switch',row:{...clip('X','next'),scheduledId},following:[{...clip('Y'),scheduledId}]});
  const pinned=await until(s=>s.scheduledTail && s.cueId==='Y');
  assert.equal(pinned.scheduledId,scheduledId);
  await command({type:'following',rows:[a,b]});
  await command(exit);
  await until(s=>s.currentId==='Y' && s.state==='held');
  assert.deepEqual(await js('played'),['X','Y']);
  await stop();
}
