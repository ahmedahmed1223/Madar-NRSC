// Exercise real supervisor handlers, preload, scheduler and audit writer without Electron or any output.
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {freshState} from './model.mjs';

test('the supervisor audits results, ignores frame traffic and flushes only its isolated profile', async t => {
  const folder=await mkdtemp(join(tmpdir(),'playout-audit-bridge-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const handlers=new Map(), noop=()=>{};
  const ipcMain=Object.assign(new EventEmitter(),{handle:(name,fn)=>handlers.set(name,fn)});
  class FakeWindow extends EventEmitter {
    webContents=Object.assign(new EventEmitter(),{
      setWindowOpenHandler:noop, isDestroyed:()=>false, send:noop, getURL:()=>this.webContents.mainFrame.url,
    });
    async loadURL(url) { this.webContents.mainFrame={url}; }
    isVisible() {return false;}
    isDestroyed() {return false;}
  }
  const electron={
    app:Object.assign(new EventEmitter(),{
      enableSandbox:noop, commandLine:{appendSwitch:noop,hasSwitch:()=>false}, setAppUserModelId:noop,
      requestSingleInstanceLock:()=>true, whenReady:async()=>{}, getPath:()=>folder, quit:noop,
    }),
    BrowserWindow:FakeWindow, ipcMain, dialog:{}, shell:{},
    Menu:{setApplicationMenu:noop,buildFromTemplate:noop},
    Tray:class extends EventEmitter {setToolTip(){} setContextMenu(){} destroy(){}},
    nativeImage:{createFromPath:()=>({isEmpty:()=>false})},
    protocol:{registerSchemesAsPrivileged:noop},
    session:{fromPartition:()=>({setPermissionRequestHandler:noop,setPermissionCheckHandler:noop,
      on:noop,webRequest:{onBeforeRequest:noop},protocol:{handle:noop}})},
    safeStorage:{encryptString:v=>Buffer.from(v),decryptString:v=>v.toString()},
  };
  globalThis.fakePlayoutElectron=electron;
  const fake='data:text/javascript,'+encodeURIComponent('export const {'+Object.keys(electron)+'}=globalThis.fakePlayoutElectron');
  const hook=registerHooks({resolve:(id,ctx,next)=>id==='electron'?{shortCircuit:true,url:fake}:next(id,ctx)});
  t.after(()=>{ hook.deregister(); delete globalThis.fakePlayoutElectron; });
  const desktop=await (await import('./main.mjs')).desktop;
  t.after(()=>desktop.exit());
  const from=({webContents:sender})=>({sender,senderFrame:sender.mainFrame});
  const invoke=(channel,...args)=>handlers.get(channel)(from(desktop.desk),...args);
  let desk;
  runInNewContext(await readFile(new URL('./preload.cjs',import.meta.url),'utf8'),{
    require:()=>({contextBridge:{exposeInMainWorld:(_,api)=>{desk=api;}},ipcRenderer:{invoke}}),
  });
  assert.equal(await handlers.get('audit')(from(desktop.engine),'info'),false);
  assert.equal(await desk.audit('open',{path:'untrusted'}),false);
  assert.equal(await desk.audit('event',{kind:'engine.program',state:'playing'}),false);
  assert.equal((await desk.audit('info')).archive,true);
  assert.equal((await desk.audit('configure',{sizeMB:2,days:7,archive:true})).days,7);
  assert.equal((await desk.audit('rotate')).archives,1);
  const path=join(folder,'private-story.png');
  await writeFile(path,'fixture');
  const [item]=await invoke('dropped',[path]);
  const state=freshState(), list=state.lists[0];
  const row={...item,id:'clip',title:'private-story',inSec:1,outSec:4,end:'hold'};
  list.rows.push(row);
  assert.equal(await desk.save(state),true);
  state.overlay.title='private-story';
  assert.equal(await desk.save(state),true);
  assert.equal(await desk.audit('event',{kind:'item.trim',id:'clip',inSec:1,outSec:4,title:row.title,src:path}),true);
  assert.equal(await desk.audit('event',{kind:'item.move',id:'clip',from:0,to:2}),true);
  assert.equal(await desk.audit('event',{kind:'item.end',id:'clip',end:'hold'}),true);
  assert.equal(await desk.command({type:'pause'}),false);
  ipcMain.emit('engine-ready',from(desktop.engine));
  assert.equal(await desk.command({type:'private-secret'}),false);
  assert.equal(await desk.command({type:'take',id:'clip'}),false);
  assert.equal(await desk.command({type:'cue',row,following:[]}),true);
  const report=s=>ipcMain.emit('engine-report',from(desktop.engine),{muted:true,position:1,...s});
  report({state:'idle',cueId:'clip',cueState:'loading'});
  report({state:'idle',cueId:'clip',cueState:'ready',cueToken:'private-token'});
  assert.equal(await desk.command({type:'take',id:'clip',cueToken:'private-token'}),true);
  const playing={state:'playing',currentId:'clip',studioTake:1,cueId:null,cueState:'empty'};
  report(playing);
  assert.equal(await desk.command({type:'trimLive',id:'clip',take:1,expectedOut:4,outSec:3,requestId:'trim1'}),true);
  for (let i=0;i<500;i++) report({...playing,position:1+i/500,meters:[i,0],thumbnail:'private-frame-'+i,
    trimResult:{requestId:'trim1',ok:true},currentOut:3,message:'private-story'});
  const triggered=new Promise(resolve=>{
    desktop.desk.webContents.send=(channel,data)=>{
      if (channel==='schedule-state' && data.recent.length) resolve(data.recent[0].result);
    };
  });
  await desk.schedule({armed:true,events:[{id:'slot',title:row.title,at:Date.now()+100,rows:[row],policy:'protect'}]});
  assert.equal(await Promise.race([triggered,new Promise(resolve=>setTimeout(resolve,3000).unref())]),'busy');
  await desk.schedule({armed:false});
  await desktop.exit();
  const text=await readFile(join(folder,'playout-audit','current.jsonl'),'utf8');
  assert.doesNotMatch(text,/private-|madar-playout:|playout-audit-bridge-/);
  const entries=text.trim().split('\n').map(line=>JSON.parse(line));
  const events=kind=>entries.filter(e=>e.kind===kind);
  assert.equal(events('app.quit').length,1);
  assert.equal(events('files.import')[0].rows,1);
  assert.equal(events('playlist.save').length,1);
  assert.equal(events('user.item.trim')[0].outSec,4);
  assert.deepEqual(events('user.item.move').map(e=>[e.from,e.to]),[[0,2]]);
  assert.equal(events('user.item.end')[0].end,'hold');
  assert.deepEqual(events('engine.command').map(e=>[e.action,e.outcome]),[
    ['pause','rejected'],['unknown','invalid'],['take','invalid'],['cue','sent'],['take','sent'],['trimLive','sent'],
  ]);
  assert.deepEqual(events('engine.program').map(e=>e.state),['idle','playing']);
  assert.deepEqual(events('engine.cue').map(e=>e.cueState),['loading','ready','empty']);
  assert.deepEqual(events('engine.trim').map(e=>[e.requestId,e.ok,e.outSec]),[['trim1',true,3]]);
  assert.deepEqual(events('schedule.armed').map(e=>e.armed),[true,false]);
  assert.deepEqual(events('schedule.trigger').map(e=>[e.id,e.outcome]),[['slot','busy']]);
});
