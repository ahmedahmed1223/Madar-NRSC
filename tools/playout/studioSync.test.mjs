import assert from 'node:assert/strict';
import test from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createInterface} from 'node:readline';
import {mkdtemp,mkdir,rm,writeFile,readFile} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {clockFrame,createStudioSync} from './studioSync.mjs';

const intro={showId:'bulletin-a',storyId:'intro'};
const report={showId:'bulletin-a',storyId:'report'};
const playing={state:'playing',currentId:'one',position:2,studioTake:1,studioCurrent:intro,studioNext:report};
test('studio link projects the confirmed cut and strips private data, mismatched shows and unrelated rows',()=>{
  assert.deepEqual(clockFrame({...playing,message:'private',studioCurrent:{...intro,text:'draft',address:'opaque'}}),
    {Take:1,ShowId:'bulletin-a',StoryId:'intro',NextId:'report',State:'playing',Position:2});
  assert.equal(clockFrame({...playing,studioNext:{...report,showId:'another'}}).NextId,'');
  assert.equal(clockFrame({...playing,studioCurrent:null}).State,'idle');
  assert.equal(clockFrame({...playing,studioCurrent:{...intro,storyId:'a/b'}}).ShowId,'');
  assert.equal(clockFrame({state:'idle',studioNext:intro}).StoryId,'');
});
async function environment(t) {
  const data=await mkdtemp(join(tmpdir(),'madar-studio-'));
  t.after(async()=>{await rm(data,{recursive:true,force:true,maxRetries:5});});
  const dir=join(data,'network');await mkdir(dir);
  return {dir,data};
}
test('training never resumes, accepts an arbitrary renderer path, or starts a publisher',async t=>{
  const {data}=await environment(t);
  await writeFile(join(data,'studio-sync.json'),'{"mode":"local"}');
  const link=await createStudioSync({data,training:true,launch:assert.fail,choose:assert.fail,notify:assert.fail});
  assert.equal((await link.request({mode:'network',directory:'untrusted'})).state,'off');
  link.close();
});
test('cancelling native studio directory selection leaves the saved setting untouched',async t=>{
  const {data}=await environment(t);
  const link=await createStudioSync({data,launch:assert.fail,choose:()=>undefined,notify:assert.fail});
  assert.equal((await link.request({mode:'network',directory:'untrusted'})).state,'cancelled');
  assert.deepEqual(link.status(),{mode:'off',state:'off'});
  link.close();
});

const bin=process.env.MADAR_STUDIO_TEST_BIN;
test('independent Windows publisher, two followers, lock, pause, late take, replay and stale share',
  {skip:!bin||process.platform!=='win32',timeout:22000},async t=>{
  const {dir,data}=await environment(t);
  const helper=join(bin,'MadarStudioSync.exe');
  const storage={encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
  const connect=()=>createStudioSync({data,helper,storage,choose:()=>dir,notify:()=>{}});
  let leader=await connect(), other;
  const clients=[];
  let view=playing;
  const pulse=setInterval(()=>leader.report(view),140);
  t.after(()=>{
    clearInterval(pulse); leader.close();other?.close();
    for(const client of clients)client.proc.kill();
  });
  function reader(){
    const proc=spawn(join(bin,'Observer.exe'),[dir],{windowsHide:true,stdio:['ignore','pipe','ignore']});
    const client={proc,frames:[]};
    clients.push(client);
    createInterface({input:proc.stdout}).on('line',line=>client.frames.push(JSON.parse(line)));
    return client;
  }
  const until=async predicate=>{
    for(let i=0;i<115;i++){if(predicate())return;await wait(40);}
    assert.fail('Timed out, last publisher state '+leader.status().state);
  };
  const both=check=>clients.length===2&&clients.every(c=>check(c.frames.at(-1)));
  reader();reader();
  await leader.request({mode:'network'});
  assert(!(await readFile(join(data,'studio-sync.json'),'utf8')).includes(dir));
  await until(()=>both(f=>f?.StoryId==='intro'&&f.NextId==='report'));
  other=await connect();
  await until(()=>other.status().state==='busy');
  assert.equal(leader.status().state,'sending');
  other.close();
  const locked=spawn(join(bin,'Observer.exe'),[dir,'--brief-lock'],{windowsHide:true,stdio:['ignore','pipe','ignore']});
  const released=once(locked,'exit');
  await once(locked.stdout,'data');
  view={...playing,state:'paused',position:7};
  leader.report(view);
  assert.deepEqual(await released,[0,null]);
  await until(()=>both(f=>f?.State==='paused'));
  await wait(500);
  assert(both(f=>f?.StoryId==='intro'&&f.Take===1&&f.Position===7));
  view={...playing,currentId:'two',studioTake:2,studioCurrent:report,studioNext:null};
  await until(()=>both(f=>f?.StoryId==='report'&&f.Take===2));
  view={...view,studioTake:3};
  await until(()=>both(f=>f?.StoryId==='report'&&f.Take===3));
  const session=clients[0].frames.at(-1).Session;
  assert(!JSON.stringify(clients[0].frames).includes('currentId'));
  leader.close();
  await until(()=>both(f=>f===null));
  const late=reader(); await wait(450);
  assert.deepEqual(late.frames,[null],'a stale clock file must never arm late joiners');
  leader=await connect();
  await until(()=>clients.every(c=>c.frames.at(-1)?.StoryId==='report'&&c.frames.at(-1).Session!==session));
  await leader.request({mode:'off'});
  assert.equal(JSON.parse(await readFile(join(data,'studio-sync.json'))).mode,'off');
  await until(()=>clients.every(c=>c.frames.at(-1)===null));
});
