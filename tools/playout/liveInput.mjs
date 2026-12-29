// Main-process only. Credentials live in memory for this engine session and never enter
// playlist data, engine commands, child argv, thumbnails, process diagnostics or audit.
import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { ffmpegPath } from './ffmpeg.mjs';
import { webInput } from './liveInputWeb.mjs';

const ndiPath=join(dirname(process.execPath),'tools','MadarInputNDI.exe');
const route=/^madar-playout:\/\/app\/live\/(live-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/;
const headers={'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'};
const fail=status=>new Response(null,{status,headers});
const bad=()=>{throw Error('invalid')};
const yt=/(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be|googlevideo\.com|ytimg\.com)$/i;
const interfaces=()=>[...new Set(['127.0.0.1',...Object.values(networkInterfaces()).flat()
  .filter(link=>link?.family==='IPv4' && !link.internal).map(link=>link.address)])];
function text(value,max) {
  if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value))bad();
  return value.trim();
}
function endpoint(value) {
  const raw=text(value,1800);
  // Only one AVFormat input is ever described. Reject reserved concat syntax,
  // even before URL normalization and even if encoded.
  if(/['\\\s]|%(?:0[ad]|27|5c|00)/i.test(raw))bad();
  const url=new URL(raw);
  if(!url.host || url.username || url.password || url.hash || !/^[a-z0-9.-]+$/i.test(url.hostname) ||
    url.hostname.endsWith('.') || /^(?:0\.0\.0\.0|255\.255\.255\.255)$/.test(url.hostname) || url.port==='0')bad();
  return url;
}
export function referenceLink(raw) {
  const url=endpoint(raw);
  if(url.protocol!=='https:' || url.port || !/^(?:(?:m\.|www\.)?youtube\.com|youtu\.be)$/.test(url.hostname))bad();
  const value=url.hostname==='youtu.be'?url.pathname.slice(1):url.pathname==='/watch'?url.searchParams.get('v'):
    /^\/(?:shorts|embed|live)\/([^/]+)$/.exec(url.pathname)?.[1];
  if(!/^[a-zA-Z0-9_-]{11}$/.test(value??''))bad();
  return 'https://www.youtube.com/watch?v='+value;
}
export function inputConfig(data) {
  const type=data?.type,name=text(data?.name,60);
  if(/:\/\/|[?#]/.test(name))bad();
  if(type==='ndi')return{type,name,source:text(data.source,250)};
  const url=endpoint(data.url);
  if(yt.test(url.hostname))bad();
  if(type==='web'){
    if(data.approved!==true || url.protocol!=='https:' || url.port ||
      !/\.[a-z][a-z0-9-]*$/i.test(url.hostname) || /(?:^|\.)(?:localhost|internal|local|lan)$/i.test(url.hostname))bad();
    return{type,name,url:url.href,alpha:data.alpha===true};
  }
  const mode=data.mode;
  if(!['caller','listener'].includes(mode))bad();
  if(mode==='listener' && (data.allowListen!==true || !interfaces().includes(url.hostname) || !(Number(url.port)>=1024)))bad();
  if(type==='srt'){
    if(url.protocol!=='srt:'||!url.port||url.search||url.pathname||url.href.includes('?'))bad();
    const latency=Number(data.latency);
    if(!Number.isInteger(latency)||latency<20||latency>5000)bad();
    const secret=data.secret??'',streamId=data.streamId??'';
    if(typeof secret!=='string'||(secret && !/^[\x20-\x7e]{10,79}$/.test(secret)))bad();
    if(typeof streamId!=='string'||(streamId && (mode==='listener'||!/^[\x21-\x7e]{1,160}$/.test(streamId))))bad();
    return{type,name,mode,url:url.href,latency,secret,streamId};
  }
  if(type==='rtmp'){
    if(!['rtmp:','rtmps:'].includes(url.protocol) || !/^\/[^/]+\/.+/.test(url.pathname) ||
      mode==='listener' && url.protocol!=='rtmp:')bad();
    return{type,name,url:url.href,mode};
  }
  bad();
}

export function networkCommand(config) {
  const url=new URL(config.url), srt=config.type==='srt', tls=url.protocol==='rtmps:';
  const format=srt?'mpegts':'flv';
  const protocols=srt?'srt':tls?'rtmps,tls,tcp':'rtmp,tcp';
  const options={format_whitelist:format,probesize:512000,analyzeduration:450000};
  if(srt){
    Object.assign(options,{mode:config.mode,latency:config.latency*1000,tlpktdrop:1});
    if(config.secret) Object.assign(options,{passphrase:config.secret,pbkeylen:32,enforced_encryption:1});
    if(config.streamId) options.streamid=config.streamId;
  } else {
    if(config.mode==='listener')options.listen=1;
    else Object.assign(options,{rtmp_live:'live',rtmp_buffer:250});
    if(tls)Object.assign(options,{tls_verify:1,verifyhost:url.hostname});
  }
  // FFmpeg's concat parser consumes one record on stdin (no temporary file or
  // URL on the command line). Each value is delimited as a single ffconcat token.
  function quoted(value) {
    if(/[\x00-\x1f\x7f]/.test(value))bad();
    return "'"+String(value).replaceAll("'","'\\''")+"'";
  }
  const stdin=['ffconcat version 1.0','file '+quoted(url.href),
    ...Object.entries(options).map(([key,val])=>'option '+key+' '+quoted(val)),''].join('\n');
  const args=['-hide_banner','-nostdin','-nostats','-loglevel','error','-filter_threads','1','-threads','2',
    '-protocol_whitelist','pipe,'+protocols,'-format_whitelist','concat,'+format,
    '-probesize','512000','-analyzeduration','450000','-safe','0','-f','concat','-i','pipe:0',
    '-map','0:v:0','-map','0:a:0?','-map_metadata','-1','-map_chapters','-1',
    '-vf',"bwdif=mode=send_frame:deint=interlaced,fps=25,scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-c:v','libx264','-threads:v','2','-pix_fmt','yuv420p','-profile:v','baseline','-level:v','4.0',
    '-preset','ultrafast','-tune','zerolatency','-crf','20','-maxrate','16M','-bufsize','2M',
    '-g','12','-sc_threshold','0','-af','aresample=async=1000','-c:a','aac','-ar','48000','-ac','2',
    '-b:a','160k','-movflags','+empty_moov+default_base_moof+frag_keyframe','-frag_duration','120000',
    '-flush_packets','1','-f','mp4','pipe:1'];
  return{args,stdin};
}

function childStream({exe,args,stdin},start,wire,done) {
  const env={...process.env};
  for(const key of Object.keys(env))if(key.toUpperCase()==='FFREPORT')delete env[key];
  const child=start(exe,args,{windowsHide:true,stdio:['pipe','pipe','ignore'],env});
  let finished=false;
  return new ReadableStream({
    start(controller){
      function end(error=false) {
        if(finished)return;
        finished=true;
        child.stdout.destroy();
        child.stdin.destroy();
        if(child.exitCode==null)child.kill();
        done();
        if(error)controller.error(Error('input unavailable'));
        else if(!wire.cancelled)controller.close();
      }
      wire.stop=end;
      child.once('error',()=>end(true));
      child.once('close',()=>end());
      child.stdin.once('error',()=>end(true));
      child.stdout.once('error',()=>end(true));
      child.stdout.on('data',chunk=>{
        if(finished)return;
        controller.enqueue(chunk);
        if(controller.desiredSize<=0)child.stdout.pause();
      });
      child.stdin.end(stdin);
    },
    pull(){if(!finished)child.stdout.resume()},
    cancel(){wire.cancelled=true;wire.stop()},
  },new ByteLengthQueuingStrategy({highWaterMark:384*1024}));
}

export function createLiveInputs({BrowserWindow,session,shell,training,isProtected=()=>false,
    start=spawn,ffmpeg=ffmpegPath,ndi=ndiPath}={}) {
  const sources=new Map(),streams=new Map();
  let closed=false,discovery;
  const snapshot=()=>({ok:true,sources:[...sources.values()].map(({id,name,type})=>({id,name,type}))});
  const reject=reason=>({ok:false,reason});
  async function request(data){
    if(training || closed)return reject('disabled');
    try {
      switch(data?.action){
        case 'list':return snapshot();
        case 'youtube':
          await shell.openExternal(referenceLink(data.url));return{ok:true};
        case 'interfaces':return{ok:true,interfaces:interfaces()};
        case 'discover': {
          if(!discovery)discovery=promisify(execFile)(ndi,['--list'],
            {windowsHide:true,timeout:5500,maxBuffer:64*1024,encoding:'utf8'})
            .then(({stdout})=>({ok:true,names:stdout.split(/\r?\n/).filter(name=>name && name.length<=250).slice(0,128)}))
            .catch(()=>reject('ndi')).finally(()=>{discovery=null});
          return await discovery;
        }
        case 'remove':{
          if(!sources.has(data.id))return reject('missing');
          if(isProtected(data.id))return reject('protected');
          sources.delete(data.id);streams.get(data.id)?.stop();
          return snapshot();
        }
        case 'add':{
          const config=inputConfig(data);
          if(config.type==='ndi'){
            try {await access(ndi);await access(join(process.env.ProgramFiles??'','NDI','NDI 6 Tools','Runtime','Processing.NDI.Lib.x64.dll'))}
            catch{return reject('ndi')}
          } else if(config.type!=='web'){
            config.exe=await ffmpeg();
            if(!config.exe)return reject('ffmpeg');
          }
          if(closed)return reject('disabled');
          if(sources.size>=8)return reject('limit');
          if([...sources.values()].some(s=>s.name.toLowerCase()===config.name.toLowerCase() ||
            s.type===config.type && (s.type==='ndi'?s.source===config.source:
              s.url===config.url && s.streamId===config.streamId)))return reject('duplicate');
          config.id='live-'+randomUUID();
          sources.set(config.id,config);
          return snapshot();
        }
        default:return reject('invalid');
      }
    } catch{return reject('invalid')}
  }
  function reply(req){
    if(req.method!=='GET')return fail(405);
    const id=route.exec(req.url)?.[1], config=sources.get(id);
    if(!config||closed||training)return fail(404);
    if(streams.has(id))return fail(409);
    if(req.signal.aborted)return fail(410);
    const wire={};streams.set(id,wire);
    const abort=()=>wire.stop?.();
    const done=()=>{
      req.signal.removeEventListener('abort',abort);
      if(streams.get(id)===wire)streams.delete(id);
    };
    try {
      const body=config.type==='web'?webInput({BrowserWindow,session,config,wire,done}):
        childStream(config.type==='ndi'?{exe:ndi,args:['--receive'],stdin:config.source+'\n'}:
          {exe:config.exe,...networkCommand(config)},start,wire,done);
      req.signal.addEventListener('abort',abort,{once:true});
      const mime=config.exe?'video/mp4':'application/octet-stream';
      return new Response(body,{headers:{...headers,'Content-Type':mime}});
    } catch{
      abort();done();
      return fail(503);
    }
  }
  function suspend(){for(const wire of streams.values())wire.stop?.()}
  function stop(){closed=true;suspend();sources.clear()}
  return{request,reply,suspend,stop,has:id=>sources.has(id)};
}
