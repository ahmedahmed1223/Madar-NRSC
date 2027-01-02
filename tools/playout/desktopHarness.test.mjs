// node tools/playout/desktopHarness.test.mjs [entry.mjs [fixtures...]]
// The private test copy has no tray, visible windows, picker, setup launcher or live output.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, writeFile, rename } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const project = fileURLToPath(new URL('../../artifacts/playout/', import.meta.url));
const location = join(project,'desktop');
const build = resolve(process.env.MADAR_PLAYOUT_PACKAGE || join(project,'windows'));
const files = process.argv.slice(3).map(file=>resolve(file));
await mkdir(location,{recursive:true});
const dir = await mkdtemp(join(location,'hidden-'));
const lifecycle = process.argv[2] && resolve(process.argv[2]) === fileURLToPath(new URL('./desktopOffline.test.mjs',import.meta.url));
const isolated = join(dir,lifecycle?'مدار للتدريب':'windows'), user = join(dir,'profile');
const target = join(isolated,'resources/app');
await mkdir(user);
await cp(build,isolated,{recursive:true,filter:path=>!path.endsWith('MadarSetup.exe') && !path.endsWith('MadarPlayoutNDI.exe')});
const manifest = JSON.parse(await readFile(join(target,'package.json'),'utf8'));
assert.equal(manifest.main,'main.mjs');
const fixture = join(dir,'sample.wav');
const sound = Buffer.alloc(44+48000*4*5);
sound.write('RIFF'); sound.writeUInt32LE(sound.length-8,4); sound.write('WAVEfmt ',8);
sound.writeUInt32LE(16,16); sound.writeUInt16LE(1,20); sound.writeUInt16LE(2,22);
sound.writeUInt32LE(48000,24); sound.writeUInt32LE(48000*4,28); sound.writeUInt16LE(4,32);
sound.writeUInt16LE(16,34); sound.write('data',36); sound.writeUInt32LE(sound.length-44,40);
await writeFile(fixture,sound);
if (!files.length) files.push(fixture);
const entry = process.argv[2] ? pathToFileURL(resolve(process.argv[2])).href : import.meta.url;
const training = ['desktopTraining','desktopOffline'].some(name => entry === new URL('./'+name+'.test.mjs',import.meta.url).href);
await writeFile(join(target,'desktopWindow.mjs'),[
  'export function present(win) { if (win.isVisible()) throw Error("Unexpected visible window"); }',
  'export async function setup() {return false;}',
  'export function revealFile(file) { globalThis.revealedFile=file; }',
  'export function recoveryWarning() { globalThis.sawWarning = true; }',
  'export async function chooseFiles() {return '+ JSON.stringify(files)+';}',
  'export function trayMenu(icon,restore,exit) {globalThis.testTray={restore,exit};return {destroy(){globalThis.testTray=null;}};}',
].join('\n'));
await writeFile(join(target,'hidden.mjs'),[
  'import { app } from "electron";',
  'import { writeFileSync } from "node:fs";',
  'const user='+JSON.stringify(user)+';',
  'const result=process.env.MADAR_CHECK_RESULT;',
  'const files='+JSON.stringify(files)+';',
  'app.setPath("userData",user);app.setPath("sessionData",user);app.setPath("crashDumps",user);',
  'app.setAppLogsPath(user);',
  'app.on("browser-window-created", (_e,win)=>{win.on("show",()=>app.exit(11)); win.webContents.setAudioMuted(true);});',
  'const loaded = async win => { if(win.webContents.isLoading()) await new Promise(r=>win.webContents.once("did-finish-load",r)); };',
  'async function run(){',
  'const desktop=await (await import("./main.mjs")).desktop;',
  'const {desk,engine}=desktop;await Promise.all([loaded(desk),loaded(engine)]);',
  // did-finish-load may precede the operator module's top-level await.
  'await desk.webContents.executeJavaScript(`new Promise((resolve,reject)=>{',
  '  const until=Date.now()+10000;',
  '  (function ready(){',
  '    if(document.documentElement.dataset.ready==="true")return resolve(true);',
  '    if(Date.now()>until)return reject(Error("Operator controls did not initialize"));',
  '    setTimeout(ready,40);',
  '  })();',
  '})`);',
  'const run='+(process.argv[2] ? '(await import('+JSON.stringify(entry)+')).default' : '('+check.toString()+')')+';',
  'await run({desk,engine,desktop,files,dir:'+JSON.stringify(dir)+'});',
  'writeFileSync(result,JSON.stringify({ok:true}));await desktop.exit();',
  '}',
  'run().catch(error=>{writeFileSync(result,JSON.stringify({error:String(error.stack||error)}));app.exit(1);});',
].join('\n'));
await writeFile(join(target,'package.json'),JSON.stringify({...manifest,main:'hidden.mjs'}));
const env = {...process.env,TMP:dir,TEMP:dir,TMPDIR:dir,APPDATA:user,LOCALAPPDATA:user,USERPROFILE:user,
  ProgramFiles:user, ELECTRON_ENABLE_LOGGING:'1'};
const testDecoder = process.argv[2] && ['desktopDesk','desktopAvi','desktopTrimPreview','liveInputDesktop','desktopMixerFailover'].some(name =>
  resolve(process.argv[2]) === fileURLToPath(new URL('./'+name+'.test.mjs',import.meta.url)))
  ? await (await import('./ffmpeg.mjs')).ffmpegPath() : undefined;
if(testDecoder) {
  await mkdir(join(isolated,'tools'),{recursive:true});
  await cp(testDecoder,join(isolated,'tools','ffmpeg.exe'));
}
for (const key of Object.keys(env)) if (key.toLowerCase()==='path') env[key]=join(env.SystemRoot||'C:/Windows','System32');
delete env.ELECTRON_RUN_AS_NODE;
for(const phase of process.argv[2] ? ['custom'] : ['first','reopened','missing','recovery']) {
const result = join(dir,phase+'.json');
if (phase==='missing') await rename(fixture,fixture+'.inactive');
if (phase==='recovery') {
  await writeFile(join(user,'playout-v1.json'),'broken-test-snapshot');
  await writeFile(join(user,'operator-layouts.json'),'{"custom":[');
  // Only this phase replaces login with a local boolean, never send an actual request.
  await writeFile(join(target,'madar.mjs'),[
    'export function createMadarLink(){let signedIn=false; return async action=>{',
    'if(action==="logout"){signedIn=false;return {ok:true}}',
    'if(action==="login"&&!signedIn){signedIn=true;return {ok:true}}',
    'return {ok:false}};}',
  ].join('\n'));
}
env.MADAR_CHECK_RESULT=result;
env.MADAR_CHECK_PHASE=phase;
const child = spawn(join(isolated,'MadarPlayout.exe'),[...(training?['--training']:[]),'--user-data-dir='+user,'--noerrdialogs','--disable-gpu','--mute-audio','--disable-crash-reporter','--enable-logging=stderr'],{
  env, cwd:isolated, windowsHide:true, stdio:['ignore','pipe','pipe'], timeout:90000,
});
let log = '';
for(const pipe of [child.stdout,child.stderr]) pipe.on('data',b=>{log=(log+b.toString()).slice(-5000);});
const code = await new Promise((r,no)=>{child.on('error',no);child.on('exit',r);});
const report = await readFile(result,'utf8').then(JSON.parse,()=>({}));
if (code!==0 || !report.ok) throw Error('Hidden run failed, code '+code+', '+dir+'\n'+(report.error || log));
if (training) {
  const audit = await readFile(join(user,'Training','playout-audit','current.jsonl'),'utf8');
  const events = audit.trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(events.filter(e=>e.kind==='app.start').map(e=>e.training),[true]);
  assert.equal(events.at(-1).kind,'app.quit');
  assert.equal(events.at(-1).session,events[0].session);
}
if (phase==='recovery') {
  assert.equal(await readFile(join(user,'playout-v1.json'),'utf8'),'broken-test-snapshot');
  assert.equal(await readFile(join(user,'operator-layouts.json'),'utf8'),'{"custom":[');
}
console.log('PASS desktop fixture',phase,dir);
}

// Serialized into the private test copy; uses real protocol, preloads and IPC.
async function check({desk,engine,desktop}) {
  const {default:assert} = await import('node:assert/strict');
  const wait = ms=>new Promise(r=>setTimeout(r,ms));
  const run = js=>desk.webContents.executeJavaScript(js);
  assert.equal(desk.isVisible()||engine.isVisible(),false);
  assert.notEqual(desk.webContents.getOSProcessId(),engine.webContents.getOSProcessId());
  assert.equal(await run('typeof process + typeof require + typeof engine'),'undefinedundefinedundefined');
  assert.equal(await engine.webContents.executeJavaScript('typeof desk'),'undefined');
  if (process.env.MADAR_CHECK_PHASE==='recovery') {
    assert.equal(await run('desk.layouts({preferred:"factory",custom:[]})'),false);
    assert.equal(await run('desk.layouts().then(state=>state.readOnly)'),true);
    await wait(250);
    assert.equal(await run('document.querySelector("#layouts").click();!!document.querySelector("#layoutReadError")'),true);
    assert.equal((await run('desk.madar("login",{})')).ok,true);
    desk.close(); await wait(150);
    assert.equal((await run('desk.madar("login",{})')).ok,false);
    desk.destroy(); desktop.restore();
    const win=desktop.desk;
    if (win.webContents.isLoading()) await new Promise(r=>win.webContents.once('did-finish-load',r));
    assert.equal((await win.webContents.executeJavaScript('desk.madar("login",{})')).ok,true);
    assert.equal(await win.webContents.executeJavaScript('desk.load()'),null);
    assert.equal(await win.webContents.executeJavaScript('desk.save({version:1,lists:[{id:"a",rows:[]}],activeId:"a"})'),false);
    await wait(250);
    assert.equal(globalThis.sawWarning,true);
    return;
  }
  assert.equal(globalThis.sawWarning,undefined);
  if (process.env.MADAR_CHECK_PHASE!=='first') {
    const saved = await run('desk.load()');
    assert.equal(saved.activeId,'a');
    const row=saved.lists[0].rows[0];
    assert.equal(row.id,'test');
    const absent=process.env.MADAR_CHECK_PHASE==='missing';
    assert.equal(!!row.missing,absent);
    assert.equal(await run('desk.reveal("a","test")'),absent?'missing':'shown');
    assert.equal(globalThis.revealedFile===undefined,absent);
    assert.equal(await run('fetch("'+row.src+'",{method:"HEAD"}).then(r=>r.status)'),absent?404:200);
    await wait(450);
    const report=await run('new Promise(r=>desk.onReport(s=>r(s.state)))');
    assert.equal(report,'idle');
    assert.equal((await run('desk.schedule()')).armed,false);
    return;
  }
  assert.equal(await run('desk.command({type:"stream",value:true,session:"x"})'),false);
  assert.equal((await run('desk.madar("download",{})')).ok,false);
  assert.deepEqual(await run('desk.dropFiles(["C:/invalid.mp4"])'),[]);
  const [sound] = await run('desk.openFiles()');
  assert.match(sound.src,/^madar-playout:\/\/app\/media\/[a-f0-9-]{36}$/);
  const status = await run('fetch("'+sound.src+'",{headers:{Range:"bytes=0-3"}}).then(async r=>[r.status,await r.text()])');
  assert.deepEqual(status,[206,'RIFF']);
  assert.equal(await run('fetch("./main.mjs").then(r=>r.status).catch(()=>404)'),404);
  assert.equal(await run('fetch("https://example.invalid").then(()=>true).catch(()=>false)'),false);
  const row = {...sound,id:'test',inSec:0,outSec:4,end:'loop',duration:5};
  const state = {version:1,activeId:'a',lists:[{id:'a',title:'اختبار',rows:[row]}],
    events:[],log:[],overlay:{title:'',subtitle:'',logo:''},bedSrc:''};
  assert.equal(await run('desk.save('+JSON.stringify(state)+')'),true);
  assert.deepEqual(await run('desk.load()'),state);
  for(const blocked of [sound.src,'C:/outside.mp4','../sample.wav'])
    assert.equal(await run('desk.reveal("a",'+JSON.stringify(blocked)+')'),'stale');
  assert.equal(globalThis.revealedFile,undefined);
  assert.equal(await run('desk.reveal("a","test")'),'shown');
  assert.match(globalThis.revealedFile,/sample\.wav$/);
  assert.equal(await run('desk.command('+JSON.stringify({type:'switch',row,following:[]})+')'),true);
  const capture = win=>win.webContents.executeJavaScript('new Promise(r=>window.desk.onReport(s=>r({state:s.state,id:s.currentId,position:s.position})))');
  let snapshot;
  for(let i=0;i<40;i++) {
    await wait(100);
    snapshot = await capture(desk);
    if(snapshot.state==='playing' && snapshot.position>0) break;
  }
  assert.equal(snapshot.state,'playing',JSON.stringify(snapshot));
  const pid = engine.webContents.getOSProcessId();
  desk.close(); await wait(100);
  assert.equal(desk.isDestroyed(),false);
  desk.destroy(); await wait(300);
  desktop.restore();
  const reopened = desktop.desk;
  if (reopened.webContents.isLoading()) await new Promise(r=>reopened.webContents.once('did-finish-load',r));
  assert.equal(engine.webContents.getOSProcessId(),pid);
  const resumed=await capture(reopened);
  assert.equal(resumed.id,row.id);
  assert.equal(resumed.state,'playing');
  assert.ok(resumed.position>snapshot.position);
  const ev = {id:'later',at:Date.now()+60000,title:'Fixture',policy:'protect',rows:[row]};
  assert.equal((await reopened.webContents.executeJavaScript('desk.schedule('+JSON.stringify({armed:true,events:[ev]})+')')).armed,true);
  assert.equal(await reopened.webContents.executeJavaScript('desk.command({type:"stop"})'),true);
  assert.equal((await reopened.webContents.executeJavaScript('desk.schedule()')).armed,false);
  assert.equal((await reopened.webContents.executeJavaScript('desk.schedule('+JSON.stringify({armed:true,events:[ev]})+')')).armed,true);
  engine.destroy();
  await wait(150);
  assert.equal((await reopened.webContents.executeJavaScript('desk.schedule()')).armed,false);
}
