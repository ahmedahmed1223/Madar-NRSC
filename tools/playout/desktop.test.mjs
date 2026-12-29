import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLibrary, localFile, mediaReply, cleanCommand } from './desktop.mjs';
import { slot } from './model.mjs';

const parent = fileURLToPath(new URL('../../artifacts/playout/desktop', import.meta.url));
async function setup(t) {
  await mkdir(parent, {recursive:true});
  const dir = await mkdtemp(join(parent, 'library-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const audio = join(dir,'عينة.MP3'), image = join(dir,'logo.png'), bad = join(dir,'bad.html');
  for (const file of [audio,image,bad]) await writeFile(file, '0123456789');
  const storage = {
    encryptString:s => Buffer.from(s),
    decryptString:b => b.toString(),
  };
  const open = () => createLibrary(join(dir,'state.json'),storage);
  const lib = await open();
  const [sound,logo] = await lib.add([audio,image,bad]);
  assert.equal(sound.kind,'audio');
  assert.equal(logo.kind,'image');
  return {dir,audio,image,bad,lib,sound,logo,open};
}
test('Windows local media only, with no paths or arbitrary file access in protocol', async t => {
  const {lib,audio,bad,sound} = await setup(t);
  assert.equal(localFile('\\\\server\\docs\\film.mp4'),false);
  assert.equal(localFile('\\\\?\\GLOBALROOT\\film.mp4'),false);
  assert.equal(localFile('C:\\test\\file.mp4:secret.mp4'),false);
  assert.equal(localFile('film.mp4'),false);
  assert.equal(localFile('https://example.test/test.mp4'),false);
  const results = await lib.add([audio, bad,resolve(bad+'.mp4')]);
  assert.equal(results.length,1);
  assert.equal(results[0].src,sound.src);
  assert.match(sound.src,/^madar-playout:\/\/app\/media\/[a-f0-9-]{36}$/);
  assert(!JSON.stringify(results).includes(basename(parent)));
  for (const forbidden of [sound.src+'?download',sound.src+'/foo','file://'+audio,'madar-playout://app/main.mjs']) {
    assert.equal((await mediaReply(new Request(forbidden),lib)).status,404);
  }
});
test('legacy rows keep a searchable basename after a title edit and preparation in the same session',async t=>{
  const {lib,sound,open,dir}=await setup(t);
  const legacy={id:'item',src:sound.src,kind:sound.kind,title:sound.title};
  const state={version:1,activeId:'show',lists:[{id:'show',rows:[legacy]}]};
  assert(await lib.save(state));
  const reopened=await open(), loaded=await reopened.load();
  const row=loaded.lists[0].rows[0];
  assert.equal(row.fileName,sound.title);
  row.title='New editorial title';
  assert.equal(row.fileName,sound.title);
  assert(await reopened.save(loaded));
  const proxy=join(dir,'cache.wav');
  await writeFile(proxy,'synthetic');
  const [copy]=await reopened.add([proxy]);
  Object.assign(row,slot(row,{...copy,duration:5},{action:'prepare',digest:'cache'}));
  assert.equal(row.fileName,sound.title);
  assert.equal(row.originalSrc,sound.src);
  assert(await reopened.save(loaded));
  const restored=(await (await open()).load()).lists[0].rows[0];
  assert.equal(restored.title,'New editorial title');
  assert.equal(restored.fileName,sound.title);
  assert.equal(restored.originalSrc,sound.src);
});

test('reveal resolves only an active saved item, retains the original through preparation and never opens the proxy by mistake',async t=>{
  const {lib,sound,logo,open,audio,image}=await setup(t);
  const row={...logo,id:'clip',originalSrc:sound.src};
  const state={version:1,activeId:'show',lists:[{id:'show',rows:[row]}]};
  assert(await lib.save(state));
  const reopened=await open(),shown=[];
  const reveal=(id,list='show')=>reopened.reveal(list,id,path=>shown.push(path));
  for (const id of [audio,sound.src,'missing',null,{id:'clip'}]) assert.equal(await reveal(id),'stale');
  assert.equal(await reveal('clip','other'),'stale');
  assert.deepEqual(shown,[]);
  assert.equal(await reveal('clip'),'shown');
  assert.deepEqual(shown,[audio]);
  await rename(audio,audio+'.gone');
  assert.equal((await reopened.load()).lists[0].rows[0].missing,undefined);
  assert.equal(await reveal('clip'),'missing');
  assert.deepEqual(shown,[audio]);
  delete row.originalSrc;
  assert(await reopened.save(state));
  assert.equal(await reveal('clip'),'shown');
  assert.deepEqual(shown,[audio,image]);
  assert.equal(await reopened.reveal('show','clip',()=>{throw Error(image);}), 'failed');
  row.originalSrc=audio;
  assert.equal(await reopened.save(state),false);
  assert.equal(await reveal('clip'),'stale');
});

test('mapped Windows media is pinned to the selected share across disconnect, re-open and drive remapping', async t => {
  const {dir} = await setup(t);
  const file = 'Y:\\نشرة اليوم\\report.mp4';
  const root = '\\\\studio\\video$';
  let mapping = root, redirect = false, offline = false;
  const media = {
    windows:true,
    restoreTimeout:100,
    async realpath(path) {
      if (offline) return new Promise(()=>{});
      if (!mapping) throw Error('Disconnected');
      if (path === 'Y:\\') return mapping;
      if (path !== file) throw Error('Unknown selection');
      return (redirect ? '\\\\other\\unexpected' : mapping) + path.slice(2);
    },
    async stat() { return {isFile:()=>true,size:1024}; },
  };
  const snapshot = join(dir,'network.json');
  const reopen = () => createLibrary(snapshot,{encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()},media);
  const lib = await reopen();
  const [clip] = await lib.add([file]);
  assert.equal(clip?.title,'report.mp4');
  assert.equal(clip.kind,'video');
  assert.equal((await lib.add([file]))[0].src,clip.src);
  assert.equal(await lib.checkedPath(clip.src),file);
  assert.doesNotMatch(JSON.stringify(clip),/studio|video\$|Y:|نشرة اليوم/);
  const state={version:1,activeId:'show',lists:[{id:'show',rows:[{...clip,id:'first'}]}]};
  assert.equal(await lib.save(state),true);
  assert.doesNotMatch(await readFile(snapshot,'utf8'),/studio|video\$|Y:|نشرة اليوم/);
  mapping = null;
  const reopened = await reopen();
  const shown=[];
  const reveal=()=>reopened.reveal('show','first',path=>shown.push(path));
  assert.equal(reopened.readError,false);
  assert.equal((await reopened.load()).lists[0].rows[0].missing,true);
  offline = true;
  assert.equal(await reveal(),'offline');
  assert.equal((await reopened.load()).lists[0].rows[0].missing,true);
  offline = false;
  mapping = '\\\\studio\\replacement';
  assert.equal(await reveal(),'offline');
  assert.deepEqual(shown,[]);
  assert.equal(await reopened.checkedPath(clip.src),undefined);
  const [other] = await reopened.add([file]);
  assert.notEqual(other.src,clip.src);
  assert.equal(await reopened.checkedPath(clip.src),undefined);
  mapping = root;
  assert.equal(await reveal(),'shown');
  assert.deepEqual(shown,[file]);
  assert.deepEqual(await reopened.load(),state);
  assert.equal(await reopened.checkedPath(other.src),undefined);
  redirect = true;
  assert.deepEqual(await reopened.add([file]),[]);
  assert.equal(await reopened.checkedPath(clip.src),undefined);
  redirect = false;
  for (mapping of ['\\\\?\\GLOBALROOT','\\\\.\\device','\\\\server','\\\\server\\bad:share']) {
    assert.deepEqual(await reopened.add([file]),[],mapping);
  }
  mapping = 'Y:';
  assert.equal(await reopened.checkedPath(clip.src),undefined);
  redirect = true; // local drive with a junction into a remote share
  assert.deepEqual(await reopened.add([file]),[]);
});
test('streaming requests support closed, suffix and open ranges; no multipart or out-of-bounds access',async t=>{
  const {lib,sound} = await setup(t);
  const stream = (range,method='GET') => mediaReply(new Request(sound.src,{method,headers:range ? {Range:range} : {}}),lib);
  const head = await stream('', 'HEAD');
  assert.equal(head.headers.get('accept-ranges'),'bytes');
  assert.equal(head.headers.get('content-length'),'10');
  assert.equal(head.headers.get('content-type'),'audio/mpeg');
  assert.equal(await head.text(),'');
  assert.equal(await (await stream()).text(),'0123456789');
  for (const [r,s,e] of [['1-4',1,4],['2-',2,9],['-3',7,9],['3-14',3,9],['0-0',0,0]]) {
    const res = await stream('bytes='+r);
    assert.equal(res.status,206);
    assert.equal(res.headers.get('content-range'),'bytes '+s+'-'+e+'/10');
    assert.equal(await res.text(),'0123456789'.slice(s,e+1));
  }
  for(const invalid of ['bytes=9-8','bytes=10-','bytes=-0','bytes=1-3,5-9','items=0-1']) {
    const res = await stream(invalid);
    assert.equal(res.status,416);
    assert.equal(res.headers.get('content-range'),'bytes */10');
  }
  assert.equal((await stream('','POST')).status,405);
});
test('atomic save+reload preserves playlist options, scoped audio and logo; missing files are reversible',async t=>{
  const {lib,sound,logo,audio,dir,open} = await setup(t);
  const lists = [{id:'a',rows:[{id:'1',...sound},{id:'2',src:'',ref:'123'}],title:'نشرة',options:{note:'test'}}];
  const state = {version:1,lists,activeId:'a',bedSrc:sound.src,overlay:{logo:logo.src,visible:true}};
  assert.equal(await lib.load(),null);
  assert.deepEqual(await Promise.all([lib.save({...state,events:[]}),lib.save(state)]),[true,true]);
  assert(!(await readFile(join(dir,'state.json'),'utf8')).includes(basename(dir)));
  const reopened = await open();
  assert.deepEqual(await reopened.load(),state);
  assert.equal(reopened.kind(logo.src),'image');
  assert.equal(await reopened.save({ ...state, lists:[{rows:[{src:'file:///'+audio}]}] }),false);
  assert.deepEqual(await reopened.load(),state);
  await rename(audio,audio+'.absent');
  const missing = await (await open()).load();
  assert.equal(missing.lists[0].rows[0].missing,true);
  assert.equal((await mediaReply(new Request(sound.src),reopened)).status,404);
  await rename(audio+'.absent',audio);
  assert.deepEqual(await reopened.load(),state);
});
test('only authorized media with finite cue points and bounded gains go to output', async t=>{
  const {lib,sound,logo}=await setup(t);
  const row={...sound,id:'a',inSec:0,outSec:1,end:'next'};
  const empty = {id:'pending',src:'',title:'تنتظر الربط'};
  const queued = {type:'cue',row,following:[empty]};
  assert.deepEqual(cleanCommand(queued,lib),queued);
  assert.deepEqual(cleanCommand({...queued,manualTake:true},lib),{...queued,manualTake:true});
  assert.equal(cleanCommand({...queued,following:[{...empty,src:'https://fake.invalid'}]},lib),null);
  for (const cmd of [{type:'switch',row,following:[row]},{type:'cue',row,following:[]},
    {type:'cue',row:{...row,end:'cue'},following:[]},{type:'autoTake',enabled:true,cueToken:'a-1'},
    {type:'following',rows:[row]},{type:'take',id:'a',cueToken:'a-1'},{type:'mix',mainGain:.8,bedGain:0},
    {type:'switch',row,following:[],protect:true},
    {type:'overlay',title:'اسم',subtitle:'صفة',logo:logo.src,visible:true},{type:'bed',src:sound.src}])
    assert.deepEqual(cleanCommand(cmd,lib),cmd);
  for(const cmd of [{type:'take',id:'a'},{type:'switch',row:{...row,src:'file:///a'},following:[]},
    {type:'autoTake',enabled:true},{type:'autoTake',enabled:'yes',cueToken:'a-1'},
    {type:'cue',row:{...row,inSec:NaN},following:[]},{type:'bed',src:logo.src},
    {type:'overlay',title:'test',subtitle:'',logo:'https://x',visible:true},
    {type:'mix',mainGain:2,bedGain:-1},{type:'mute',value:'no'},{type:'quit'}])
    assert.equal(cleanCommand(cmd,lib),null);
});
test('legacy and scaled playlist rows round-trip, and malformed saved scales fall back per row',async t=>{
  const {lib,logo,open,dir}=await setup(t);
  const legacy={...logo,id:'old'};
  const sized={...logo,id:'sized',scaleMode:'fill',scalePercent:160};
  const state={version:1,activeId:'a',lists:[{id:'a',rows:[legacy,sized]}]};
  assert.equal(await lib.save(state),true);
  assert.deepEqual(await (await open()).load(),state);
  const file=join(dir,'state.json');
  const saved=JSON.parse(await readFile(file,'utf8'));
  Object.assign(saved.state.lists[0].rows[0],{scaleMode:'stretch',scalePercent:-25});
  await writeFile(file,JSON.stringify(saved));
  assert.deepEqual(await (await open()).load(),state);
});
test('switch, cue and following reject malformed scales and keep local notes out of the engine',async t=>{
  const {lib,logo,sound}=await setup(t);
  const row={...logo,id:'slide',inSec:0,outSec:1,end:'hold'};
  for (const settings of [{},{scalePercent:10},{scaleMode:'native'},{scaleMode:'stretch',scalePercent:400}]) {
    const sized={...row,...settings};
    const noted={...sized,notes:[{text:'local only'}]};
    assert.deepEqual(cleanCommand({type:'following',rows:[noted]},lib),{type:'following',rows:[sized]});
    for (const type of ['cue','switch'])
      assert.deepEqual(cleanCommand({type,row:noted,following:[noted]},lib),{type,row:sized,following:[sized]});
    assert.equal(noted.notes[0].text,'local only');
  }
  for (const invalid of [{scaleMode:null},{scaleMode:'FIT'},{scaleMode:['native']},{scalePercent:'100'},
    {scalePercent:null},{scalePercent:10.1},{scalePercent:9},{scalePercent:401},{scalePercent:NaN},
    {scalePercent:Infinity},{...sound,scaleMode:'native'},{...sound,scalePercent:100}]) {
    const bad={...row,...invalid};
    assert.equal(cleanCommand({type:'switch',row:bad,following:[]},lib),null);
    assert.equal(cleanCommand({type:'cue',row,following:[bad]},lib),null);
    assert.equal(cleanCommand({type:'following',rows:[bad]},lib),null);
  }
});
test('live trims carry only cut identity and finite timing, never media, IN, or other transport changes',()=>{
  const trim={type:'trimLive',id:'item',take:7,expectedOut:2.5,outSec:4,requestId:'trim-18'};
  assert.deepEqual(cleanCommand({...trim,src:'file:///x',inSec:4,end:'loop',following:[]}),trim);
  assert.deepEqual(cleanCommand({...trim,outSec:.53}),{...trim,outSec:.53});
  for(const invalid of [
    {id:''},{id:3},{id:' '},{take:0},{take:1.1},{take:2**54},{take:'7'},
    {expectedOut:0},{expectedOut:'4'},{expectedOut:Infinity},{expectedOut:undefined},
    {outSec:NaN},{outSec:-1},{outSec:'3'},{outSec:Infinity},
    {requestId:''},{requestId:' '},{requestId:undefined},{requestId:'x'.repeat(2049)},
  ]) assert.equal(cleanCommand({...trim,...invalid}),null);
});
test('first run is silent, damaged or undecryptable snapshots never get overwritten',async t=>{
  const {dir,lib,open,sound}=await setup(t);
  const file=join(dir,'state.json');
  const state={version:1,activeId:'a',lists:[{id:'a',title:'اختبار',rows:[sound]}]};
  assert.equal(lib.readError,false);
  assert.equal(await lib.save(state),true);
  const original=await readFile(file,'utf8');
  const wrongAccount=await createLibrary(file,{decryptString(){throw Error('not this account');}});
  assert.equal(wrongAccount.readError,true);
  assert.equal(await wrongAccount.save(state),false);
  assert.equal(await readFile(file,'utf8'),original);
  for (const damaged of ['{"broken":',JSON.stringify({...JSON.parse(original),state:{version:1,lists:[]}})]) {
    await writeFile(file,damaged);
    const reopened=await open();
    assert.equal(reopened.readError,true);
    assert.equal(await reopened.load(),null);
    assert.equal(await reopened.save(state),false);
    assert.equal(await readFile(file,'utf8'),damaged);
  }
});
