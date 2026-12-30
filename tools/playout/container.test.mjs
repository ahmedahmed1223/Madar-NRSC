// Local checks only. No network endpoint, device enumeration, SDK or helper
// process is used. Requires ffmpeg and ffprobe on PATH.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ffmpegPath } from './ffmpeg.mjs';
import { outputArgs } from './transport.mjs';

const root = fileURLToPath(new URL('../../artifacts/playout/engine/', import.meta.url));
const run = (exe, args, input) => {
  assert.ok(args.every(value => !value.includes('://')), 'only files or anonymous pipes');
  return execFileSync(exe, args, {input, windowsHide:true, timeout:20000, maxBuffer:2*1024*1024});
};
const probe = (file, ...args) => JSON.parse(run('ffprobe',['-v','error',...args,'-of','json',file]));

async function fixture(t) {
  const ffmpeg = await ffmpegPath();
  assert.ok(ffmpeg, 'Install FFmpeg to run these local tests');
  await mkdir(root,{recursive:true});
  const folder = await mkdtemp(join(root,'container-'));
  t.after(()=>rm(folder,{recursive:true,force:true,maxRetries:3}));
  // Exactly 25 frames; red then blue. Opposite-polarity test noise lets us
  // verify stereo interleaving in the raw PCM without using an audio device.
  const file = join(folder,'mixed.webm');
  run(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','color=red:s=320x180:r=25:d=1',
    '-f','lavfi','-i','anoisesrc=color=pink:r=48000:d=1:amplitude=0.1:seed=32',
    '-vf',"drawbox=c=blue:t=fill:enable='gte(n,12)'",'-af','pan=stereo|c0=c0|c1=-1*c0',
    '-c:v','libvpx','-deadline','realtime','-threads','2','-g','10','-pix_fmt','yuv420p',
    '-c:a','libopus','-b:a','128k','-cluster_time_limit','200',file]);
  return {ffmpeg,folder,bytes:await readFile(file)};
}

test('SRT encoder settings produce one decodable MPEG-TS program with timed H.264 and AAC',async t=>{
  const {ffmpeg,folder,bytes}=await fixture(t);
  const args=outputArgs({mode:'srt',host:'192.0.2.10',port:9000},{srt:true});
  assert.match(args.at(-1),/^srt:\/\//);
  const file=join(folder,'local.ts');
  args[args.length-1]=file; // The only change to the production FFmpeg arguments.
  const progress=run(ffmpeg,args,bytes).toString();
  assert.match(progress,/progress=end/);
  const result=probe(file,'-show_programs','-show_format','-show_streams','-count_frames');
  assert.equal(result.format.format_name,'mpegts');
  assert.equal(result.programs.length,1);
  assert.equal(result.programs[0].streams.length,2);
  const [video,audio]=result.streams;
  assert.equal(video.codec_name,'h264');
  assert.equal(video.width,1920);
  assert.equal(video.height,1080);
  assert.equal(video.pix_fmt,'yuv420p');
  assert.equal(video.avg_frame_rate,'25/1');
  assert.equal(video.nb_read_frames,'25');
  assert.equal(audio.codec_name,'aac');
  assert.equal(audio.sample_rate,'48000');
  assert.equal(audio.channels,2);
  assert.ok(Math.abs(Number(result.format.duration)-1)<.075);
  assert.ok(Math.abs(Number(video.start_time)-Number(audio.start_time))<.045);
  const {packets}=probe(file,'-show_packets','-show_entries','packet=stream_index,pts,dts,duration');
  // MPEG-TS may report the last PES start instead of the end of the last
  // audio frame as stream duration. Use the decoded packet boundaries.
  const ends=[];
  for(const stream of [video,audio]) {
    const track=packets.filter(packet=>packet.stream_index===stream.index);
    assert.equal(stream.time_base,'1/90000');
    const step=stream===video?3600:1920; // 1 / 25 s, or 1024 / 48000 s.
    assert.ok(track.length >= (stream===video?25:46));
    const end=track.at(-1).pts+track.at(-1).duration;
    assert.ok(Math.abs((end-track[0].pts)/90000-1)<.055);
    ends.push(end/90000);
    for(let i=1;i<track.length;i++) {
      assert.equal(track[i].pts-track[i-1].pts,step);
      assert.equal(track[i].dts-track[i-1].dts,step);
    }
  }
  assert.ok(Math.abs(ends[0]-ends[1])<.055);
  run(ffmpeg,['-nostdin','-v','error','-xerror','-i',file,'-map','0:v:0','-map','0:a:0','-f','null','-']);
  console.log('Local MPEG-TS',result.format.duration,'s, H.264',video.nb_read_frames,'frames, AAC',audio.nb_read_frames,'frames');
});

// Observe actual UYVY luma frames and PCM on local pipes without an SDK sender.
async function decodeMarkers(ffmpeg,bytes,mode,clockMs) {
  const args=outputArgs({mode},{ndi:true},undefined,clockMs);
  assert.ok(args.every(value=>!value.includes('://')));
  const proc=spawn(ffmpeg,args,{windowsHide:true,stdio:['pipe','pipe','pipe'],timeout:15000});
  const done=once(proc,'close');
  const stride=1920*1080*2, pcm=[], lit=[];
  let offset=0;
  proc.stdout.on('data',chunk=>{
    for(let i=(stride+1-offset%stride)%stride;i<chunk.length;i+=stride){
      if(chunk[i]>160) lit.push(Math.floor((offset+i)/stride));
    }
    offset+=chunk.length;
  });
  proc.stderr.on('data',chunk=>pcm.push(chunk));
  proc.stdin.end(bytes);
  assert.equal((await done)[0],0);
  assert.equal(offset%stride,0);
  return {lit,audio:Buffer.concat(pcm)};
}

function toneStartMs(audio,fromMs=0) {
  let sample=fromMs*48;
  while(sample*4<audio.length && Math.abs(audio.readInt16LE(sample*4))<1000) sample++;
  assert.ok(sample*4<audio.length,'tone detected');
  return sample/48;
}

// A WebM recorder can start either track late. The raw pipes have no PTS,
// so the two edges must be coincident in sample/frame space, before the SDK.
for (const delayed of ['audio', 'video']) {
  test(`NDI keeps the flash and tone together when ${delayed} starts 120 ms late`, {timeout:25000}, async t=>{
    const ffmpeg=await ffmpegPath();
    await mkdir(root,{recursive:true});
    const folder=await mkdtemp(join(root,'sync-'));
    t.after(()=>rm(folder,{recursive:true,force:true,maxRetries:3}));
    const file=join(folder,'offset.webm');
    const videoLate=delayed==='video';
    run(ffmpeg,['-nostdin','-v','error','-itsoffset',videoLate?'0.12':'0',
      '-f','lavfi','-i','color=black:s=160x90:r=25:d=0.8',
      '-itsoffset',videoLate?'0':'0.12','-f','lavfi','-i','sine=f=2000:r=48000:d=0.8',
      '-vf',`drawbox=c=white:t=fill:enable='gte(n,${videoLate?9:12})'`,
      '-af',`adelay=${videoLate?480:360}:all=1`, '-c:v','libvpx','-threads','2','-c:a','libopus',file]);
    const {lit:[flash],audio}=await decodeMarkers(ffmpeg,await readFile(file),videoLate?'ndiTest':'ndi');
    const tone=toneStartMs(audio);
    assert.ok(flash>=0,'flash detected');
    assert.ok(Math.abs(flash*40-480)<=40,'picture follows the shared timeline');
    assert.ok(Math.abs(flash*40-tone)<=40,`flash ${flash*40} ms, tone ${tone} ms`);
  });
}

test('NDI aligns an early flash with its paired PCM without changing audio or replaying a whole extra flash frame', {timeout:25000}, async t=>{
  const ffmpeg=await ffmpegPath();
  await mkdir(root,{recursive:true});
  const folder=await mkdtemp(join(root,'recorder-clock-'));
  t.after(()=>rm(folder,{recursive:true,force:true,maxRetries:3}));
  // Two 120 ms flashes sampled by the 50 Hz recorder. The first is seen
  // one capture tick early. Both audio edges hit the same 25 Hz phase.
  const file=join(folder,'edges.webm');
  run(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','color=black:s=160x90:r=50:d=1.2',
    '-f','lavfi','-i',String.raw`aevalsrc=if(between(t\,0.470\,0.590)+between(t\,0.950\,1.070)\,0.25*sin(2*PI*2000*t)\,0):s=48000:d=1.2`,
    '-vf',"drawbox=c=white:t=fill:enable='between(n,20,26)+between(n,45,50)',settb=1/1000,setpts=PTS+8",
    '-c:v','libvpx','-threads','2','-enc_time_base:v','1/1000','-fps_mode','passthrough','-c:a','libopus',
    '-avoid_negative_ts','disabled',file]);
  const bytes=await readFile(file);
  async function measure(clockMs) {
    const {lit,audio}=await decodeMarkers(ffmpeg,bytes,'ndiTest',clockMs);
    const flashes=lit.filter((n,i)=>n!==lit[i-1]+1);
    assert.equal(flashes.length,2);
    const offsets=flashes.map((n,i)=>Math.round(toneStartMs(audio,i*700)-n*40));
    return {lit,audio,offsets};
  }
  const reference=await measure(0);
  assert.ok(reference.offsets[0]>40,'the original 25 Hz quantization reproduces the reported A/V error');
  const aligned=await measure(30);
  assert.ok(aligned.audio.equals(reference.audio),'PCM is sample-identical');
  assert.ok(aligned.offsets.every(n=>Math.abs(n)<=40),JSON.stringify(aligned.offsets));
  assert.deepEqual(aligned.lit,[11,12,13,23,24,25]);
});

test('NDI preparation produces UYVY and stereo PCM on separate local pipes without an NDI sender', {timeout:25000},async t=>{
  const {ffmpeg,bytes}=await fixture(t);
  const args=outputArgs({mode:'ndi'},{ndi:true});
  assert.ok(args.every(value=>!value.includes('://')));
  assert.ok(args.includes('pipe:1') && args.at(-1)==='pipe:2');
  const proc=spawn(ffmpeg,args,{windowsHide:true,stdio:['pipe','pipe','pipe'],timeout:20000});
  const done=once(proc,'close');
  const frame=1920*1080*2, samples=1920*2*2;
  const first=Buffer.alloc(4), last=Buffer.alloc(4);
  let length=0;
  const pcm=[];
  proc.stdout.on('data',chunk=>{
    for(const [index,pixel] of [[0,first],[24,last]]) {
      const offset=index*frame+(540*1920+960)*2-length;
      if(offset<chunk.length && offset+4>0) chunk.copy(pixel,Math.max(0,-offset),Math.max(0,offset),Math.min(chunk.length,offset+4));
    }
    length+=chunk.length;
  });
  proc.stderr.on('data',chunk=>pcm.push(chunk));
  proc.stdin.end(bytes);
  const [code]=await done;
  assert.equal(code,0);
  assert.equal(length,25*frame);
  assert.ok(first[0]<120 && first[2]>200 && first[1]===first[3], 'red first UYVY frame');
  assert.ok(last[0]>200 && last[2]<150 && last[1]===last[3], 'blue last UYVY frame');
  const audio=Buffer.concat(pcm);
  assert.equal(audio.length,25*samples);
  let energy=0, correlation=0;
  for(let i=0;i<audio.length;i+=4) {
    const left=audio.readInt16LE(i), right=audio.readInt16LE(i+2);
    energy+=left*left+right*right;
    correlation+=left*right;
  }
  assert.ok(energy>0 && 2*correlation/energy<-.85,'s16le channels preserve opposite polarity');
  console.log('Local raw pipes',length,'video bytes,',audio.length,'audio bytes');
});
