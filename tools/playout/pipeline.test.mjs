// Local-only FFmpeg tests. The only transport we start is the null sink.
// Run: node --test tools/playout/pipeline.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createCache } from './cache.mjs';
import { ffmpegPath } from './ffmpeg.mjs';
import { createTransport, outputArgs, ndiFrames } from './transport.mjs';

const root = fileURLToPath(new URL('../../artifacts/playout/engine/', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const run = (exe, args) => execFileSync(exe, args, { windowsHide: true, timeout: 20000 });
const streams = path => JSON.parse(run('ffprobe', ['-v','error','-show_streams','-of','json',path])).streams;

async function fixture(t, link) {
  await mkdir(root, { recursive:true });
  const folder=await mkdtemp(join(root,'pipeline-'));
  t.after(()=>rm(folder,{recursive:true,force:true,maxRetries:3}));
  const registered=[], progress=[], input=new Map();
  const media=join(folder,'Media');
  const cache=createCache({
    root:folder, link, resolve:async src=>input.get(src),
    register: async file=>{
      registered.push(file);
      return {name:basename(file),src:'local-'+registered.length};
    },
    notify:event=>progress.push(event),
  });
  return { cache, folder, media, input, registered, progress };
}

async function film(folder) {
  const file=join(folder,'فيديو تجريبي.webm');
  const exe=await ffmpegPath();
  assert.ok(exe,'FFmpeg must be available on PATH');
  run(exe,['-v','error','-nostdin','-f','lavfi','-i','testsrc2=size=160x90:rate=25',
    '-f','lavfi','-i','anoisesrc=r=48000:color=pink:amplitude=0.03:seed=33','-t','4','-threads','2','-deadline','realtime',
    '-c:v','libvpx','-g','10','-c:a','libopus','-cluster_time_limit','200',file]);
  return file;
}

test('real local conversion produces MP4 and PCM with playable audio and fails closed on bad input',async t=>{
  const {cache,folder,media,input,registered,progress}=await fixture(t);
  const video=await film(folder);
  const audio=join(folder,'عينة.ogg');
  run(await ffmpegPath(),['-v','error','-f','lavfi','-i','anoisesrc=r=44100:seed=123:amplitude=0.02',
    '-t','1','-c:a','libvorbis',audio]);
  input.set('local-video',video);
  input.set('local-audio',audio);
  const prepare=src=>cache.request({action:'prepare',id:src,src});
  const movie=await prepare('local-video');
  assert.ok(movie.ok,movie.error);
  const sound=await prepare('local-audio');
  assert.ok(sound.ok,sound.error);
  for (const [i,item] of [movie,sound].entries()) {
    const content=await readFile(registered[i]);
    assert.equal(hash(content),item.digest);
    assert.equal(item.item.name,item.digest+(i?'.wav':'.mp4'));
    const info=streams(registered[i]);
    const track=info.find(s=>s.codec_type==='audio');
    assert.equal(track.codec_name,i?'pcm_s16le':'aac');
    assert.equal(track.sample_rate,'48000');
    assert.equal(track.channels,2);
    if (i===0) assert.ok(info.some(s=>s.codec_name==='h264' && s.pix_fmt==='yuv420p' && s.width===160 && s.height===90));
    else assert.equal(info.length,1);
    assert.ok(progress.some(event=>event.id===(i?'local-audio':'local-video') && event.seconds>=0));
  }
  const bad=join(folder,'broken.mov');
  await writeFile(bad,'this is not a movie');
  input.set('broken',bad);
  assert.equal((await prepare('broken')).ok,false);
  assert.equal((await prepare('missing')).ok,false);
  assert.equal(registered.length,2);
  assert.equal((await readdir(media)).length,2,'failed conversions leave no partial files');
});

function download(bytes,extra={}) {
  return {ok:true,size:bytes.length,filename:'ملف.mp4',mediaType:'video/mp4',
    body:new Response(bytes).body,...extra};
}

test('stream to content-addressed cache, reuse verified copies, reject truncation, overflow and corruption',async t=>{
  const bytes=Buffer.from('test data with no external origin');
  let reply;
  const {cache,media,registered,progress}=await fixture(t,async (action,source)=>{
    assert.equal(action,'download');
    assert.deepEqual(source,{id:'synthetic'});
    return reply;
  });
  const fetch=()=>cache.request({action:'fetch',id:'one',source:{id:'synthetic'}});
  const info=await cache.request({action:'info'});
  assert.ok(info.free>0);
  for (const extra of [{},{filename:'unknown',mediaType:'video/mp4; charset=utf-8'}]) {
    reply=download(bytes,extra);
    assert.equal((await fetch()).digest,hash(bytes));
  }
  assert.equal(registered[0],registered[1]);
  assert.equal(progress[0].loaded,bytes.length);
  assert.deepEqual(await readdir(media),[hash(bytes)+'.mp4']);
  for (const extra of [{size:bytes.length+1},{size:bytes.length-1},{size:info.free+1},
    {filename:'bad.exe',mediaType:'text/html'},{ok:false,error:'unavailable'}]) {
    reply=download(bytes,extra);
    assert.equal((await fetch()).ok,false);
  }
  const broken=Buffer.alloc(bytes.length);
  await writeFile(registered[0],broken);
  reply=download(bytes);
  assert.equal((await fetch()).ok,false);
  assert.deepEqual(await readFile(registered[0]),broken);
  assert.equal(registered.length,2);
  assert.deepEqual(await readdir(media),[hash(bytes)+'.mp4']);
});

test('cache respects immediate cancellation and refuses a competing download',async t=>{
  let requests=0, interrupted=false, fallback;
  const {cache,media,registered}=await fixture(t,async ()=>{
    requests++;
    if (requests===1) return download(Buffer.from('short'));
    return download(Buffer.alloc(30),{body:new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.alloc(10));
        fallback=setTimeout(()=>controller.close(),1400);
      },
      cancel(){clearTimeout(fallback);interrupted=true;},
    })});
  });
  const task={id:'fast',action:'fetch'};
  const first=cache.request(task);
  await cache.request({action:'cancel',id:'fast'});
  assert.equal((await first).ok,false,'a cancel arriving before cache initialization must win');
  assert.equal(requests,0,'a cancelled request must not begin downloading');
  requests=1;
  const second=cache.request(task);
  for(let i=0;i<100 && requests<2;i++) await wait(5);
  assert.equal(requests,2);
  assert.equal((await cache.request({...task,id:'second'})).ok,false);
  await cache.request({action:'cancel',id:'wrong'});
  assert.equal(interrupted,false);
  await cache.request({action:'cancel',id:'fast'});
  assert.equal((await second).ok,false);
  assert.equal(interrupted,true,'cancel must stop a stalled download before another byte arrives');
  assert.equal(registered.length,0);
  assert.deepEqual(await readdir(media),[]);
});

test('cancelling a local FFmpeg conversion on its first progress event keeps the source intact',async t=>{
  const {folder,media}=await fixture(t);
  const video=await film(folder);
  const original=hash(await readFile(video));
  let cancelled=false,registered=false;
  const cache=createCache({
    root:folder,resolve:async()=>video,register:async()=>{registered=true;},
    notify:()=>{cancelled=true;cache.stop();},
  });
  assert.equal((await cache.request({action:'prepare',id:'cancel',src:'fixture'})).ok,false);
  assert.equal(cancelled,true);
  assert.equal(registered,false);
  assert.deepEqual(await readdir(media),[]);
  assert.equal(hash(await readFile(video)),original);
});

test('only paired NDI output accepts a bounded clock reading from the engine',()=>{
  const caps={ndi:true,srt:true,devices:['local']};
  for(const mode of ['ndi','ndiTest']){
    const plain=outputArgs({mode},caps);
    const vf=reading=>outputArgs({mode},caps,undefined,reading)[plain.indexOf('-vf')+1];
    for(const value of [0,-1,NaN,Infinity,81,'20',null,undefined]) assert.equal(vf(value),plain[plain.indexOf('-vf')+1]);
    assert.deepEqual(outputArgs({mode,outputLatencyMs:50},caps),plain,'desk input cannot set the engine clock');
    assert.match(vf(11.7),/^setpts=PTS\+12\/1000\/TB,fps=25:start_time=0,/);
    assert.match(vf(31),/^setpts=PTS\+31\/1000\/TB,fps=25:start_time=0,/);
  }
  for(const target of [{mode:'test'},{mode:'srt',host:'192.0.2.1',port:9000},{mode:'decklink',device:'local'}])
    assert.deepEqual(outputArgs(target,caps,undefined,30),outputArgs(target,caps));
});

test('SRT, DeckLink and NDI argument generation only, never opened',()=>{
  const caps={srt:true,devices:['Test DeckLink 1'],ndi:true};
  const target={mode:'srt',host:'192.0.2.1',port:9000};
  const srt=outputArgs(target,caps);
  const deck=outputArgs({mode:'decklink',device:caps.devices[0]},caps);
  const ndi=outputArgs({mode:'ndi'},caps);
  const testArgs=outputArgs({mode:'test'},caps);
  assert.deepEqual(outputArgs({mode:'ndiTest'},caps),ndi);
  for (const args of [srt,deck,ndi,testArgs]){
    const command=args.join(' ');
    assert.match(command,/-f webm -i pipe:0/);
    assert.match(command,args===ndi ? /-map 0:v:0 -vf fps=25:start_time=0,scale=1920:1080/ : /-map 0:v:0 -vf fps=25,scale=1920:1080/);
    assert.match(command,/-map 0:a:0 -ar 48000 -ac 2/);
  }
  assert.deepEqual(testArgs.slice(-3),['-f','null','-']);
  assert.match(srt.join(' '),/-c:v libx264 .* -c:a aac .* -f mpegts/);
  assert.equal(srt.at(-1),'srt://192.0.2.1:9000?mode=caller&transtype=live&latency=250000&pkt_size=1316');
  assert.match(deck.join(' '),/-pix_fmt uyvy422 .* -c:a pcm_s16le .* -f decklink Test DeckLink 1$/);
  assert.match(ndi.join(' '),/-pix_fmt uyvy422 .* -f rawvideo pipe:1 .* -c:a pcm_s16le -f s16le pipe:2$/);
  for(const bad of [{...target,host:'example.invalid'},{...target,port:0},{...target,port:65536},
    {mode:'decklink',device:'other'},{mode:'unknown'}]) assert.throws(()=>outputArgs(bad,caps));
  for(const bad of [target,{mode:'ndi'},{mode:'decklink',device:caps.devices[0]}]) {
    assert.throws(()=>outputArgs(bad,{srt:false,ndi:false,devices:[]}));
  }
});

const pictureBytes = 1920 * 1080 * 2, soundBytes = 1920 * 4;
function pairedFixture(stall = false) {
  const stdout = new PassThrough(), stderr = new PassThrough();
  const chunks = [], progress = [], failures = [], pending = [];
  const stdin = new Writable({
    highWaterMark: 1024,
    write(chunk, encoding, done) {
      chunks.push(chunk);
      if (stall) pending.push(done);
      else done();
    },
  });
  ndiFrames({stdout,stderr},{stdin},()=>!failures.length,n=>progress.push(n),()=>failures.push(true));
  return {stdout,stderr,stdin,progress,failures,chunks,release() {
    stall = false;
    for (const done of pending.splice(0)) done();
  }};
}

test('NDI bursty PCM and fragmented video produce strictly ordered complete 40ms pairs across backpressure', async () => {
  const f = pairedFixture(true);
  const pcm = Buffer.concat(Array.from({length:12},(_,i)=>Buffer.alloc(soundBytes, 30+i)));
  f.stderr.write(pcm.subarray(0,3));
  f.stderr.write(pcm.subarray(3));
  await wait(0);
  assert.equal(f.chunks.length,0);
  for (let i=0; i<12; i++) {
    const v = Buffer.alloc(pictureBytes, 50+i);
    f.stdout.write(v.subarray(0, 135));
    f.stdout.write(v.subarray(135));
  }
  await wait(0);
  assert.equal(f.progress.length,1,'bounded by one blocked pair');
  f.release();
  await wait(0);
  assert.deepEqual(f.failures,[]);
  assert.deepEqual(f.progress,[1,2,3,4,5,6,7,8,9,10,11,12]);
  const wire = Buffer.concat(f.chunks);
  let at = 0;
  for (let i=0; i<12; i++) {
    for (const [tag,size,value] of [[118,pictureBytes,50+i],[97,soundBytes,30+i]]) {
      assert.equal(wire[at],tag);
      assert.equal(wire.readUInt32LE(at+1),size);
      assert.equal(wire[at+5],value);
      assert.equal(wire[at+size+4],value);
      at += 5 + size;
    }
  }
  assert.equal(at,wire.length);
});

test('NDI waits for the final PCM sample and never sends unmatched video', async () => {
  const f = pairedFixture();
  f.stdout.write(Buffer.alloc(pictureBytes*2));
  f.stderr.write(Buffer.alloc(soundBytes-1));
  await wait(0);
  assert.equal(f.chunks.length,0);
  f.stderr.write(Buffer.alloc(1));
  await wait(0);
  assert.deepEqual(f.progress,[1]);
  assert.equal(Buffer.concat(f.chunks).length,pictureBytes+soundBytes+10);
  f.stderr.write(Buffer.alloc(soundBytes));
  await wait(0);
  assert.deepEqual(f.progress,[1,2]);
});

test('NDI refuses a missing stream, truncated frame, runaway lead or broken output without leaking late pairs', async () => {
  for (const breakPipe of [
    f=>f.stderr.end(),
    f=>f.stdout.end(Buffer.alloc(100)),
    f=>f.stderr.write(Buffer.alloc(soundBytes * 64)),
    f=>f.stdout.destroy(new Error('broken video pipe')),
    f=>f.stdin.destroy(new Error('broken helper pipe')),
  ]) {
    const f = pairedFixture();
    breakPipe(f);
    await wait(0);
    assert.equal(f.failures.length,1);
    assert.equal(f.chunks.length,0);
    assert.equal(f.progress.length,0);
  }
});

test('real FFmpeg null sink rejects stale sessions, reports progress and stops independently', {timeout:25000}, async t=>{
  const {folder}=await fixture(t);
  const video=await readFile(await film(folder));
  const events=[],commands=[];
  const out=createTransport({send:cmd=>{commands.push(cmd);return true;}, notify:event=>events.push(event)});
  t.after(()=>out.stop());
  const start={action:'start',mode:'test',confirm:true};
  assert.equal((await out.request({...start,confirm:false})).state,'off');
  const running=await out.request(start);
  assert.equal(running.state,'starting');
  assert.equal(commands.length,1);
  const {session}=commands[0];
  await out.request(start);
  assert.equal(commands.length,1);
  assert.equal(await out.packet('wrong',video),false);
  assert.equal(await out.packet(session,new Uint8Array()),false);
  assert.equal(await out.packet(session,'invalid'),false);
  const step=Math.ceil(video.length/16);
  for (let i=0;i<video.length;i+=step) {
    assert.equal(await out.packet(session,video.subarray(i,i+step)),true);
    await wait(80);
  }
  const sent=events.filter(e=>e.state==='sending');
  assert.ok(sent.length>0 && sent.at(-1).frames>0,JSON.stringify(events));
  assert.equal((await out.request({action:'stop'})).state,'off');
  assert.equal(await out.packet(session,video),false);
  assert.deepEqual(commands[1],{type:'stream',value:false,session});
  const second=out.request(start);
  await out.request({action:'stop'});
  assert.equal((await second).state,'off');
  assert.equal(commands.length,2);
});

test('stopping while the renderer start acknowledgement is pending wins over a late rejection', {timeout:10000}, async t=>{
  let lateFailure;
  const out=createTransport({
    send:cmd=>cmd.value ? new Promise((_,reject)=>{lateFailure=reject;}) : Promise.reject(Error('renderer gone')),
    notify:()=>{},
  });
  t.after(()=>out.stop());
  const start=out.request({action:'start',mode:'test',confirm:true});
  for(let i=0;i<450 && !lateFailure;i++) await wait(10);
  assert.ok(lateFailure);
  out.stop();
  lateFailure(Error('renderer gone'));
  assert.equal((await start).state,'off');
});
