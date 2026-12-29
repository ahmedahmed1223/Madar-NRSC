// Exercise the real Windows publisher and follower with an isolated directory.
// No NDI, network share, real profile or editorial credentials.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

export async function checkStudio(browser,startHost,isolatedContext,out,publisher) {
  const profile=randomUUID(),prefs=join(out,'test-display-'+profile.replaceAll('-','')),folder=join(prefs,'shared');
  await mkdir(folder,{recursive:true});
  await writeFile(join(prefs,'studio-folder.txt'),folder);
  const {url,key}=await startHost(profile);
  const {context,service}=await isolatedContext(browser,url,true);
  const desk=await context.newPage();
  const actor=spawn(publisher,['--network'],{cwd:out,windowsHide:true,stdio:['pipe','pipe','inherit']});
  const exit=once(actor,'exit');
  const lines=createInterface({input:actor.stdout});
  const ready=once(lines,'line');
  const frame={Session:'1'.repeat(32),ShowId:'fixture',StoryId:'second',State:'playing',NextId:'',
    Take:1,Sequence:1,Position:1,Beat:1};
  let pulse,errors=[];
  const beat=()=>actor.stdin.write(JSON.stringify(frame)+'\n');
  const start=()=>{beat();pulse=setInterval(beat,180);};
  const state=async predicate=>(await desk.waitForRequest(r=>r.url()===service && predicate(r.postDataJSON()))).postDataJSON();
  const seen=async (status)=>state(s=>s.studio===status);
  async function change(story,show='fixture',mode='playing',take=true) {
    Object.assign(frame,{StoryId:story,ShowId:show,State:mode,Sequence:frame.Sequence+1,Take:frame.Take+Number(take)});
    beat();
    const response=await desk.waitForResponse(async r=>r.url()===service && r.ok() &&
      (await r.json()).studio?.sequence===String(frame.Sequence));
    const body=await response.json();
    assert(!JSON.stringify(body).includes(folder));
    if ((await response.request().postDataJSON()).selection) assert.equal(body.studio.showId,null);
    return state(()=>true);
  }
  try {
    actor.stdin.write(folder+'\n');
    assert.deepEqual(await ready,['ready']);
    lines.on('line',text=>{if(text!=='ok')errors.push(text);});
    start();
    await desk.goto(url.href);
    await state(s=>s.studio===undefined);
    assert.equal(await key('linkedLoad'),'linkedLoad');
    await state(s=>s.selection && s.title==='الحالي');
    const [glass]=await Promise.all([desk.waitForEvent('popup'),desk.locator('#display').click()]);
    await glass.locator('#paper').filter({hasText:'فقرة ثابتة'}).waitFor();
    await desk.locator('#options').click();
    await desk.locator('#advance').check();
    await desk.locator('#settings .close.primary').click();
    assert.equal(await key('follow'),'follow');
    assert.equal((await seen('manual')).title,'الحالي','Connecting never starts or jumps');
    assert(await desk.locator('#advance').isDisabled());
    await desk.locator('#toggle').click();
    assert.equal((await seen('ready')).title,'الحالي','Play does not apply an old take');
    assert.equal((await state(s=>!s.playing)).title,'الحالي','At natural end, wait for the next take');
    assert.equal((await change('second')).title,'التالي');
    await glass.locator('#paper').filter({hasText:'نص قديم'}).waitFor();
    await delay(280);
    assert(Number(await desk.locator('#seek').inputValue())>100,'Heartbeat does not restart the script');
    await desk.locator('#toggle').click();
    await seen('manual');
    assert.equal((await change('first')).title,'التالي','Operator pause wins');
    await desk.locator('#blank').click();
    assert((await change('first')).blank);
    assert(await glass.locator('body.black').count());
    await desk.locator('#blank').click();
    await desk.locator('#motion').click();
    const manual=await change('first');
    assert(manual.manual && !manual.playing && manual.title==='التالي');
    await desk.locator('#motion').click();
    const copy={version:1,title:'محلي',bulletinId:'fixture',active:0,items:[
      {id:'first',title:'أولى',text:'نص تجريبي للقراءة '.repeat(20)},
      {id:'second',title:'ثانية',text:'نص تالٍ '.repeat(25)}]};
    const load=async script=>{
      await desk.locator('#open').click();
      await desk.locator('#file').setInputFiles({name:'local.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(script))});
      await desk.locator('#editor button[type=submit]').click();
    };
    await load({...copy,showId:'another'});
    assert.equal((await seen('script')).title,'أولى','Ambiguous show rejected');
    await load({...copy,items:[copy.items[0],copy.items[0]]});
    await seen('script');
    await load(copy);
    assert.equal((await seen('manual')).selection,undefined);
    await desk.locator('#toggle').click();
    await seen('ready');
    assert.equal((await change('second','other')).title,'أولى','Wrong bulletin blocked');
    assert.equal((await change('missing')).title,'أولى','Unknown story blocked');
    assert.equal((await change('second')).title,'ثانية');
    await delay(620);
    const before=Number(await desk.locator('#seek').inputValue());
    await change('second','fixture','held',false);
    await change('second','fixture','playing',false);
    assert(Number(await desk.locator('#seek').inputValue())>=before,'A state change alone is not a replay');
    await change('second');
    assert(Number(await desk.locator('#seek').inputValue())<before,'New take can replay the same story');
    clearInterval(pulse);
    await seen('offline');
    frame.Sequence++;frame.Take++;frame.StoryId='first';
    start();
    assert.equal((await seen('ready')).title,'ثانية','Reconnect does not apply missed takes');
    assert.equal((await change('first')).title,'أولى','New take after reconnect works');
    await desk.screenshot({path:join(out,'studio-follow.png')});
    assert.equal(await key('stopFollowing'),'stopFollowing');
    await state(s=>s.studio===undefined);
    assert(await desk.locator('#advance').isEnabled());
    frame.Sequence++;frame.Take++;frame.StoryId='second';beat();
    await delay(460);
    assert.equal((await state(()=>true)).title,'أولى','Explicit opt-out blocks subsequent cues');
    assert.deepEqual(errors,[]);
    console.log('PASS studio production clock: native approval, local IDs, pause, blank, manual, heartbeats, replay, outage, opt-out');
  } finally {
    clearInterval(pulse);
    actor.stdin.end();
    await context.close();
    assert.equal((await exit)[0],0);
  }
}
