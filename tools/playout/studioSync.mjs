import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(id);
const ids = ref => validId(ref?.showId) && validId(ref.storyId) ? ref : null;
const validDirectory = path => typeof path === 'string' && path.length <= 230 &&
  /^(?:[a-z]:\\|\\\\[^?\\.][^\\]*\\[^\\]+)/i.test(path) && !/[\x00-\x1f]/.test(path);

// Project the confirmed PROGRAM frame, never selection, CUE or a pending TAKE.
// No renderer URL, text, cookie, filesystem path or operator instruction crosses this boundary.
export function clockFrame(report) {
  const active = ['playing','held','paused'].includes(report?.state) && report.currentId;
  const current = active && ids(report.studioCurrent);
  const next = ids(report?.studioNext);
  const show = current?.showId || (!active && next?.showId) || '';
  return {
    ShowId: show, StoryId: current?.storyId || '', State: current ? report.state : 'idle',
    NextId: next?.showId === show ? next.storyId : '',
    Take: Number.isSafeInteger(report?.studioTake) && report.studioTake >= 0 ? report.studioTake : 0,
    Position: current && Number.isFinite(report.position) ? Math.max(0,Math.min(report.position,86400)) : 0,
  };
}

export async function createStudioSync({data,helper,training,choose,notify,storage,launch=spawn}) {
  const file = join(data,'studio-sync.json');
  let config={mode:'off'},state='off',job,changing=false,closed=false;
  const status = () => ({...config,state});
  function change(value) {
    if (state===value) return;
    state=value;
    notify(status());
  }
  function disconnect() {
    const old=job;
    job=null;
    if (!old) return;
    clearTimeout(old.watchdog);
    clearTimeout(old.wait);
    old.lines.close();
    old.proc.stdin.end();
    const force = setTimeout(()=>old.proc.kill(),500);
    force.unref();
    old.proc.once('close',()=>clearTimeout(force));
  }

  function start() {
    disconnect();
    state=config.mode==='off'?'off':'waiting';
    notify(status());
    if (config.mode==='off'||closed) return;
    let proc;
    try {
      proc=launch(helper,['--'+config.mode],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    } catch {change('failed');return;}
    const task=job={proc,ready:false,sequence:0,session:randomUUID().replaceAll('-',''),lines:createInterface({input:proc.stdout})};
    const fail=(reason='failed')=>{
      if (job!==task) return;
      disconnect();
      change(reason);
    };
    proc.once('error',()=>fail());
    proc.once('close',()=>fail());
    proc.stdin.on('error',()=>fail());
    proc.stdout.on('error',()=>fail());
    task.watchdog=setTimeout(()=>fail(),4500);
    task.lines.on('line',line=>{
      if (task!==job) return;
      if (line==='busy') return fail('busy');
      if (line!=='ready'&&line!=='ok') return fail();
      clearTimeout(task.watchdog);
      if (line==='ok') change(task.sent);
      task.ready=true;
      flush();
    });
    if (config.mode==='network') proc.stdin.write(config.directory+'\n');
  }

  function flush() {
    const task=job;
    if (!task?.ready || !task.pending || closed) return;
    task.ready=false;
    const {frame,signature,unlinked}=task.pending;
    task.pending=null;
    if (signature!==task.last) task.sequence++;
    task.last=signature;
    task.sent=unlinked?'unlinked':frame.State==='idle'?'waiting':'sending';
    task.watchdog=setTimeout(()=>{
      if(task!==job)return;
      disconnect();
      change('failed');
    },2200);
    task.proc.stdin.write(JSON.stringify({...frame,Session:task.session,Sequence:task.sequence,Beat:1})+'\n');
  }
  function report(snapshot) {
    if (!job || closed) return;
    const frame=clockFrame(snapshot);
    // A slow share gets only the newest view, never a backlog of old story transitions.
    const signature=JSON.stringify({...frame,Position:0});
    if (signature===job.last && !job.pending && performance.now()-job.sampleTime<120) return;
    job.sampleTime=performance.now();
    job.pending={frame,signature,unlinked:!!snapshot.currentId && !frame.StoryId};
    clearTimeout(job.wait);
    job.wait=setTimeout(()=>{
      if(job){disconnect();change('failed');}
    },2500);
    flush();
  }
  async function request(input) {
    if (!input || closed || changing || training) return status();
    changing=true;
    try {
      if(input.action==='retry'){
        if (config.mode!=='off' && !job) start();
        return status();
      }
      if (!['off','local','network'].includes(input.mode)) return status();
      const next={mode:input.mode};
      if (input.mode==='network') {
        const directory=await choose();
        if (!directory || closed) return {...status(),state:'cancelled'};
        if (!validDirectory(directory)) return {...status(),state:'failed'};
        next.directory=directory;
      }
      const temp=file+'.'+randomUUID()+'.tmp';
      try {
        const saved=next.mode==='network' ? {mode:next.mode,folder:storage.encryptString(next.directory).toString('base64')} : next;
        await writeFile(temp,JSON.stringify(saved),{flag:'wx'});
        await rename(temp,file);
      } catch {
        await unlink(temp).catch(()=>{});
        if (input.mode==='off') { disconnect();config=next;change('failed'); }
        return {...status(),state:'failed'};
      }
      if (!closed) { config=next;start(); }
      return status();
    } finally { changing=false; }
  }
  if (!training) {
    try {
      const saved=JSON.parse(await readFile(file,'utf8'));
      if (saved.mode==='local') config={mode:'local'};
      else if (saved.mode==='network') {
        const directory=storage.decryptString(Buffer.from(saved.folder,'base64'));
        if (!validDirectory(directory)) throw Error();
        config={mode:'network',directory};
      }
      else if (saved.mode!=='off') throw Error();
      start();
    } catch (e) { if (e.code!=='ENOENT') change('failed'); }
  }
  return {status,report,request,close(){closed=true;disconnect();}};
}
