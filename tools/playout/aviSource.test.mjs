// Synthetic AVI only. FFprobe is used here to independently verify the
// fragments, never by the application's decoder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { aviReply } from './aviSource.mjs';
import { ffmpegPath } from './ffmpeg.mjs';

const parent = fileURLToPath(new URL('../../artifacts/studio1060/avi/', import.meta.url));
const run = (exe, args, input) => execFileSync(exe, args, { windowsHide: true, input, timeout: 20000 });
async function fixture(t) {
  await mkdir(parent, { recursive: true });
  const folder = await mkdtemp(join(parent, 'direct-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 3 }));
  const id = randomUUID();
  const base = 'madar-playout://app/avi/' + id + '/';
  const path = join(folder, 'فيديو محلي.AVI');
  const library = { checkedPath: async src => src === 'madar-playout://app/media/' + id ? path : undefined };
  const call = (tail, init) => aviReply(new Request(base + tail, init), library);
  const exe = await ffmpegPath();
  assert.ok(exe);
  const generate = (audio, long = false) => run(exe, ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i',
    long ? 'testsrc2=s=640x360:r=25:d=10' : 'color=red:s=320x180:r=25:d=2',
    ...(audio ? ['-f','lavfi','-i','anullsrc=r=48000:cl=stereo:d=2'] : []),
    ...(!long ? ['-vf', "drawbox=c=blue:t=fill:enable='gte(n,25)'"] : []),
    '-threads', '2', '-c:v', 'mjpeg', '-q:v', '3', ...(audio ? ['-c:a', 'pcm_s16le'] : ['-an']), path]);
  return { id, base, path, library, call, folder, exe, generate };
}

for (const audio of [false, true]) test('in-memory AVI seek, ' + (audio ? 'AAC' : 'video only'), async t => {
  const { path, folder, call, exe, generate } = await fixture(t);
  generate(audio);
  const meta = await call('info');
  assert.equal(meta.status, 200);
  assert.deepEqual(await meta.json(), { duration: 2, audio });
  assert.equal((await call('stream?start=2.000')).status, 416);
  const video = await call('stream?start=1.000');
  assert.equal(video.status, 200);
  assert.equal(video.headers.get('content-type'), 'video/mp4');
  assert.match(video.headers.get('cache-control'), /no-store/);
  const bytes = Buffer.from(await video.arrayBuffer());
  assert.ok(!bytes.includes(Buffer.from(path)));
  assert.ok(bytes.indexOf('moov') > 0 && bytes.indexOf('moov') < bytes.indexOf('moof'));
  assert.ok(bytes.indexOf('moof') !== bytes.lastIndexOf('moof'));
  const avc = bytes.indexOf('avcC');
  assert.ok(avc > 0);
  assert.equal(bytes.subarray(avc+5, avc+8).toString('hex'), '42c028');
  const {streams, packets} = JSON.parse(run('ffprobe', ['-v','error','-show_streams','-show_packets',
    '-show_entries','stream=codec_name,profile,pix_fmt,sample_rate,channels:packet=stream_index,pts_time,flags',
    '-of','json','-i','pipe:0'], bytes));
  assert.equal(streams[0].codec_name,'h264');
  assert.equal(streams[0].profile,'Constrained Baseline');
  assert.equal(streams[0].pix_fmt,'yuv420p');
  assert.equal(streams.length, audio ? 2 : 1);
  if (audio) {
    assert.equal(streams[1].codec_name,'aac');
    assert.equal(streams[1].channels,2);
    assert.equal(streams[1].sample_rate,'48000');
  }
  const frames = packets.filter(p => p.stream_index === 0);
  assert.equal(frames.length,25);
  assert.ok(Math.abs(Number(frames[1].pts_time)-.04) < .001);
  assert.deepEqual(frames.filter(p=>p.flags.includes('K')).map(p=>Number(p.pts_time)),[0,.4,.8]);
  for (let i=0;i<streams.length;i++) {
    const track = packets.filter(p=>p.stream_index===i);
    assert.equal(Number(track[0].pts_time),0);
    assert.ok(Math.abs(Number(track.at(-1).pts_time)-1)<.05);
  }
  const rgb=run(exe,['-v','error','-xerror','-i','pipe:0','-frames:v','1','-vf','scale=1:1','-f','rawvideo','-pix_fmt','rgb24','pipe:1'], bytes);
  assert.ok(rgb[2]>200 && rgb[0]<50,'seek must begin on the blue scene');
  assert.deepEqual(await readdir(folder),['فيديو محلي.AVI'],'no staging files');
});

test('strict local IDs, request validation, failure privacy and cancellation', async t => {
  const {id,path,library,call} = await fixture(t);
  for(const suffix of ['info?start=0','stream','stream?start=-1','stream?start=NaN','stream?start=0&start=1','stream?start=0#foo']){
    assert.equal((await call(suffix)).status,400);
  }
  assert.equal((await call('info',{method:'POST'})).status,405);
  for(const url of ['https://app/avi/'+id+'/info','madar-playout://app/avi/abc/info','madar-playout://app/avi/'+randomUUID()+'/info']){
    assert.equal((await aviReply(new Request(url),library)).status,404);
  }
  const ctrl=new AbortController();
  ctrl.abort();
  assert.equal((await call('info',{signal:ctrl.signal})).status,499);
  await writeFile(path,'broken input');
  const failure=await call('info');
  assert.equal(failure.status,422);
  assert.ok(!(await failure.text()).includes(path));
  library.checkedPath=async()=>path+'.mp4';
  assert.equal((await call('info')).status,404);
});

test('missing local FFmpeg returns 503 before attempting to read a file', async t => {
  const {folder,call} = await fixture(t);
  const original = { path: process.env.PATH, exe: process.execPath };
  try {
    // Isolate both lookup locations in this test process only.
    process.env.PATH = folder;
    process.execPath = join(folder, 'node.exe');
    for (const operation of ['info','stream?start=0.000']) {
      const response = await call(operation);
      assert.equal(response.status, 503);
      assert.equal(await response.text(), '');
    }
  } finally {
    process.execPath = original.exe;
    process.env.PATH = original.path;
  }
});

test('bounded streams stop on ReadableStream.cancel and on request abort', {timeout:25000}, async t=>{
  const {call,generate} = await fixture(t);
  generate(false,true);
  const sources=[];
  const ctrl=new AbortController();
  try {
    for(let i=0;i<5;i++) {
      const response=await call('stream?start=0.000',i===1?{signal:ctrl.signal}:undefined);
      assert.equal(response.status,200);
      sources.push(response);
    }
    assert.equal((await call('stream?start=0')).status,429);
    await sources[0].body.cancel();
    ctrl.abort();
    await assert.rejects(sources[1].arrayBuffer());
    for(let i=0;i<2;i++){
      let next;
      for(let j=0;j<30;j++){
        next=await call('stream?start=0');
        if(next.status!==429)break;
        await delay(30);
      }
      assert.equal(next.status,200);
      sources.push(next);
    }
  } finally {
    await Promise.allSettled(sources.map(s=>s.body?.cancel()));
  }
});
