// Local only. Requires Playwright Chromium, ffmpeg and ffprobe on PATH.
// node --test tools/playout/output.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createTransport } from './transport.mjs';

const root = fileURLToPath(new URL('../../artifacts/playout/engine/', import.meta.url));
const run = (cmd, args) => execFileSync(cmd, args, { windowsHide: true });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('standalone program, local mixer and opt-in recording', { timeout: 60000 }, async t => {
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'run-'));
  const asset = (name, ...flags) => run('ffmpeg', ['-loglevel', 'error', ...flags, join(dir,name)]);
  asset('picture.png','-f','lavfi','-i','color=red:s=160x120','-frames:v','1');
  asset('bed.wav','-f','lavfi','-i','anoisesrc=color=pink:r=48000:amplitude=0.1:seed=123','-t','2');
  asset('movie.webm', ...['red','lime','blue'].flatMap(c=>['-f','lavfi','-i','color='+c+':s=160x90:d=1:r=25']),
    '-filter_complex','[0][1][2]concat=n=3:v=1:a=0','-c:v','libvpx','-g','10','-threads','2');
  const files = new Map();
  for(const name of ['mixTransition.mjs','mixEngine.mjs','mixScene.mjs','mixAudio.mjs','liveInputPlayer.mjs']){
    files.set('/'+name,['text/javascript',await readFile(new URL(name,import.meta.url))]);
  }
  for (const [name,type] of [['output.html','text/html'],['output.mjs','text/javascript'],['model.mjs','text/javascript'],['output.css','text/css']]) {
    files.set('/'+name, [type, await readFile(new URL(name,import.meta.url))]);
  }
  for (const [key,name,type] of [['still','picture.png','image/png'],['music','bed.wav','audio/wav'],['movie','movie.webm','video/webm']]) {
    files.set('/media/'+key,[type, await readFile(join(dir,name))]);
  }
  files.set('/media/slow', files.get('/media/still'));
  files.set('/media/corrupt',['video/webm',Buffer.from('not a movie')]);
  const server = createServer(async (req,res) => {
    const file = files.get(req.url);
    if (!file) { res.writeHead(404).end(); return; }
    if (req.url === '/media/slow') await sleep(1200);
    if (res.destroyed) return;
    const [type,bytes] = file;
    const from = Number(/^bytes=(\d+)-/.exec(req.headers.range)?.[1] || 0);
    const ranged = !!req.headers.range;
    res.writeHead(ranged?206:200, {
      'Content-Type':type, 'Cache-Control':'no-store', 'Accept-Ranges':'bytes',
      'Content-Length':bytes.length-from,
      ...(ranged && {'Content-Range':'bytes '+from+'-'+(bytes.length-1)+'/'+bytes.length}),
    });
    res.end(bytes.subarray(from));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:'+server.address().port;
  const browser = await chromium.launch({headless:true,args:['--autoplay-policy=no-user-gesture-required','--mute-audio']});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:960,height:540}});
  const external=[], errors=[], chunks=[];
  const progress=[];
  const transport=createTransport({
    send: cmd=>page.evaluate(value=>window.dispatchCommand(value),cmd).catch(()=>false),
    notify: event=>progress.push(event),
  });
  t.after(()=>transport.stop());
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    if (route.request().url().startsWith(base+'/')) return route.continue();
    external.push(route.request().url()); return route.abort();
  });
  await page.exposeFunction('collect', async (session, bytes) => {
    if (session === 'reject') return false;
    if (session!=='demo') return transport.packet(session,Buffer.from(bytes));
    chunks.push(Buffer.from(bytes));
    await sleep(25);
    return true;
  });
  await page.addInitScript(() => {
    window.events=[];
    // The transport closes its pipe immediately at STOP. Also collect the
    // final browser-only chunk so ffprobe can check a complete test file.
    window.MediaRecorder=class extends MediaRecorder {
      start(sliceMs) {
        window.lastRecorderSlice=sliceMs;
        return super.start(sliceMs);
      }
      constructor(...args) {
        super(...args);
        if (window.finishedClip) return;
        const parts=[];
        this.addEventListener('dataavailable', event=>parts.push(event.data));
        window.finishedClip=new Promise(resolve=>this.addEventListener('stop',async()=>{
          const file=new Blob(parts);
          resolve(Array.from(new Uint8Array(await file.arrayBuffer())));
        }));
      }
    };
    const requestFrame = CanvasCaptureMediaStreamTrack.prototype.requestFrame;
    window.ticks = 0;
    CanvasCaptureMediaStreamTrack.prototype.requestFrame = function() {
      window.ticks++;
      return requestFrame.call(this);
    };
    window.engine={
      onCommand: fn => { window.dispatchCommand=fn; },
      report: report => {
        if (window.unplugged) throw Error('No controller');
        window.latest=report;
        const {thumbnail,...rest}=report;
        window.events.push({...rest,at:performance.now()});
      },
      packet: (id, bytes) => {
        if (!(bytes instanceof Uint8Array)) throw Error('Wrong packet type');
        return window.collect(id, Array.from(bytes));
      },
    };
  });
  await page.goto(base+'/output.html');
  page.setDefaultTimeout(4800);
  const command = (type,params={}) => page.evaluate(cmd=>window.dispatchCommand(cmd),{type,...params});
  const status = () => page.evaluate(()=>window.latest);
  const wait = async predicate => {
    try { await page.waitForFunction(predicate); }
    catch (error) {
      const {thumbnail,...last}=(await status())||{};
      throw Error(error.message+' '+String(predicate)+' '+JSON.stringify({errors,last}));
    }
  };
  const pixel = (x=960,y=540) => page.evaluate(([x,y])=>[...document.querySelector('canvas')
    .getContext('2d').getImageData(x,y,1,1).data].slice(0,3),[x,y]);
  const row = (id,src='still',kind='image',end='hold',inSec=0,outSec=1) =>
    ({ id, title:id, src:base+'/media/'+src, kind, inSec,outSec,end });
  const ready = () => wait(()=>window.latest.cueState==='ready');
  const held = () => wait(()=>window.latest.state==='held');
  await wait(()=>window.latest?.state==='idle');
  assert.equal((await status()).muted,true);
  assert.deepEqual(await pixel(),[0,0,0]);
  const nextStill=row('same-source');
  await command('switch',{row:{...row('small-still'),scalePercent:50},following:[nextStill]});
  await wait(()=>window.latest.currentId==='small-still' && window.latest.cueState==='ready');
  assert.deepEqual(await pixel(500),[0,0,0]);
  assert.ok((await pixel(620))[0]>200);
  assert.deepEqual(await pixel(960,250),[0,0,0]);
  const defaultCue=(await status()).cueToken;
  await command('following',{rows:[{...nextStill,scaleMode:'fit',scalePercent:100}]});
  assert.equal((await status()).cueToken,defaultCue,'explicit defaults preserve the prepared cut');
  await command('following',{rows:[{...nextStill,scaleMode:'fill'}]});
  await ready();
  const filledCue=(await status()).cueToken;
  assert.notEqual(filledCue,defaultCue);
  await command('following',{rows:[{...nextStill,scaleMode:'fill',scalePercent:125}]});
  await ready();
  const enlargedCue=(await status()).cueToken;
  assert.notEqual(enlargedCue,filledCue);
  await command('take',{id:nextStill.id,cueToken:filledCue});
  assert.equal((await status()).currentId,'small-still','a stale size cannot be taken');
  assert.deepEqual(await pixel(500),[0,0,0]);
  await command('take',{id:nextStill.id,cueToken:enlargedCue});
  await wait(()=>window.latest.currentId==='same-source');
  assert.ok((await pixel(5,10))[0]>200,'a 4:3 still covers the HD output');
  await command('cue',{row:{...row('small-video','movie','video','hold',0,.7),scaleMode:'native',scalePercent:200}});
  await ready();
  assert.ok((await pixel(5,10))[0]>200,'cue leaves PGM unchanged');
  await command('take',{id:'small-video',cueToken:(await status()).cueToken});
  await wait(()=>window.latest.currentId==='small-video');
  await held();
  assert.deepEqual(await pixel(790),[0,0,0]);
  assert.ok((await pixel(810))[0]>200,'native 160x90 video doubled to 320x180');
  assert.deepEqual(await pixel(960,440),[0,0,0]);
  await command('stop');
  // Only the explicit cue end mode or the operator's one-shot switch may
  // follow a manually prepared item. Recue invalidates the switch even when
  // the ID and source have not changed.
  await command('switch',{row:row('station','still','image','cue',0,1),following:[row('planned')]});
  await wait(()=>window.latest.currentId==='station' && window.latest.cueState==='ready');
  await command('cue',{row:row('bulletin'),manualTake:true});
  await ready();
  assert.equal((await status()).autoTake,false);
  await held();
  assert.equal((await status()).currentId,'station');
  assert.equal((await status()).cueId,'bulletin');
  await command('take',{id:'bulletin',cueToken:(await status()).cueToken});
  await wait(()=>window.latest.currentId==='bulletin');
  await command('stop');
  await command('switch',{row:row('start','still','image','cue',0,.55),following:[row('planned')]});
  await wait(()=>window.latest.currentId==='start');
  await command('cue',{row:row('live-update')});
  await ready();
  assert.equal((await status()).autoTake,true);
  await wait(()=>window.latest.currentId==='live-update');
  await command('pause');
  await command('cue',{row:row('manual-once')});
  await ready();
  const bind=async enabled=>command('autoTake',{cueToken:(await status()).cueToken,enabled});
  await bind(true);
  await wait(()=>window.latest.autoTake===true);
  const oldToken=(await status()).cueToken;
  await command('cue',{row:row('manual-once')});
  await ready();
  await command('autoTake',{cueToken:oldToken,enabled:true});
  assert.equal((await status()).autoTake,false);
  await bind(true);
  await wait(()=>window.latest.autoTake===true);
  await command('resume');
  await wait(()=>window.latest.currentId==='manual-once');
  await command('stop');
  await command('switch',{row:{...row('first-slot','still','image','next',0,.65),scheduledId:'event'},
    following:[{...row('last-slot','still','image','hold',0,.45),scheduledId:'event',scaleMode:'native'}]});
  await wait(()=>window.latest.currentId==='first-slot' && window.latest.cueState==='ready');
  await command('following',{rows:[row('outside')]});
  await bind(false);
  await wait(()=>window.latest.currentId==='last-slot');
  await command('following',{rows:[row('outside')]});
  await held();
  assert.equal((await status()).cueId,null);
  assert.equal((await status()).currentId,'last-slot');
  assert.deepEqual(await pixel(870),[0,0,0]);
  assert.ok((await pixel(890))[0]>200);
  await command('stop');
  await command('switch',{row:row('scheduled','still','image','next',0,.65),following:[row('automatic')]});
  await wait(()=>window.latest.currentId==='scheduled' && window.latest.cueState==='ready');
  await command('cue',{row:row('manual')});
  await ready();
  const firstCue=(await status()).cueToken;
  await held();
  assert.equal((await status()).currentId,'scheduled','CUE must never go to program just because NEXT is enabled');
  assert.equal((await status()).cueId,'manual');
  await command('cue',{row:row('manual','still','image','hold',0,.8)});
  await ready();
  const newCue=(await status()).cueToken;
  assert.ok(newCue && newCue!==firstCue);
  await command('take',{id:'manual',cueToken:firstCue});
  assert.equal((await status()).currentId,'scheduled','A stale TAKE cannot re-use the same row ID');
  await command('switch',{row:row('delayed-protected'),protect:true});
  assert.equal((await status()).cueId,'manual','Late schedule must not override the manual cue');
  await command('take',{id:'manual',cueToken:newCue});
  await wait(()=>window.latest.currentId==='manual');
  await command('stop');
  await wait(()=>window.latest.state==='idle');
  await command('cue',{row:row('trim','movie','video','hold',1.2,2)});
  await ready();
  await command('take',{id:'old'});
  assert.equal((await status()).currentId,null);
  await command('take',{id:'trim',cueToken:(await status()).cueToken});
  await wait(()=>window.latest.state==='playing');
  await command('pause');
  const paused=await status();
  assert.equal(paused.state,'paused');
  assert.ok(paused.position>=1.15 && paused.position<2);
  await sleep(280);
  assert.ok(Math.abs((await status()).position-paused.position)<0.03);
  await command('resume');
  await held();
  assert.ok((await pixel())[1]>200,'hold final green frame before blue');
  assert.equal((await status()).position,2);
  for (const bad of [row('bad','corrupt','video'), {...row('missing'),src:''}, {...row('external'),src:'https://invalid.example/media/test'},
    row('bounds','movie','video','hold',4,8), row('range','movie','video','hold',1,1),
    {...row('bad-size'),scalePercent:401}, {...row('bad-mode'),scaleMode:'zoom'}]) {
    await command('switch',{row:bad});
    await wait(()=>window.latest.cueState==='error');
    assert.ok((await status()).message);
    assert.equal((await status()).currentId,'trim');
    assert.ok((await pixel())[1]>200);
  }
  await command('switch',{row:row('late','slow')});
  await command('clearCue');
  await command('switch',{row:row('slide','still','image','next',2,2.4),following:[row('second','music','audio','loop',0.2,0.8),row('third')]});
  await wait(()=>window.latest.currentId==='second' && window.latest.cueId==='third');
  assert.deepEqual(await pixel(),[0,0,0]);
  await command('following',{rows:[row('other')]});
  await wait(()=>window.latest.cueId==='other' && window.latest.cueState==='ready');
  await page.evaluate(()=>{window.unplugged=true});
  await sleep(1000);
  await page.evaluate(()=>{window.unplugged=false});
  await wait(()=>window.latest.currentId==='second' && window.latest.state==='playing');
  assert.ok((await status()).position<=.81);
  await command('switch',{row:row('stop-here','still','image','next',0,.25), following:[row('loading','slow'),row('skipped')]});
  await wait(()=>window.latest.state==='held' && window.latest.currentId==='stop-here');
  assert.ok((await status()).message);
  await ready();
  assert.equal((await status()).currentId,'stop-here');
  assert.ok((await pixel())[0]>200);
  assert.deepEqual(await pixel(0,540),[0,0,0]);
  await command('switch',{row:{...row('move','movie','video','loop',.1,2.7),scalePercent:50}});
  await wait(()=>window.latest.currentId==='move');
  assert.deepEqual(await pixel(460),[0,0,0]);
  assert.ok(Math.max(...await pixel(500))>200,'looping video at half frame size');
  await command('mix',{mainGain:.4,bedGain:.2});
  await command('mute',{value:false});
  await command('bed',{src:base+'/media/music'});
  await command('overlay',{title:'نشرة تجريبية',subtitle:'فحص الخرج المحلي',logo:base+'/media/still',visible:true});
  await wait(()=>window.latest.mix?.bedSrc && window.latest.mix.overlay.visible && !window.latest.muted);
  assert.equal((await status()).mix.mainGain,.4);
  assert.equal((await status()).mix.bedGain,.2);
  assert.equal(chunks.length,0);
  await command('stream',{value:true,session:'demo',lowLatency:true});
  assert.equal(await page.evaluate(()=>window.lastRecorderSlice),80);
  await sleep(1100);
  await command('mute',{value:true});
  await sleep(950);
  await page.screenshot({path:join(dir,'mixed.png')});
  assert.deepEqual(await pixel(460),[0,0,0]);
  assert.ok((await pixel(1680,120))[0]>200,'logo remains at full size outside the reduced picture');
  assert.match((await status()).thumbnail,/^data:image\/jpeg;base64,/);
  const thumbnail = await page.evaluate(async () => {
    const image=new Image();
    image.src=window.latest.thumbnail;
    await image.decode();
    const ctx=document.createElement('canvas').getContext('2d');
    ctx.canvas.width=image.width;
    ctx.canvas.height=image.height;
    ctx.drawImage(image,0,0);
    return [image.width,image.height,...ctx.getImageData(280,20,1,1).data];
  });
  assert.deepEqual(thumbnail.slice(0,2),[320,180]);
  assert.ok(thumbnail[2]>180 && thumbnail[3]<70,'logo is included in the program thumbnail');
  await command('stream',{value:false,session:'demo'});
  const ticks = await page.evaluate(()=>window.ticks);
  assert.ok(ticks>=25,'the program clock drives frame capture for NDI');
  await sleep(350);
  assert.equal(await page.evaluate(()=>window.ticks),ticks,'no capture after stopping');
  assert.ok(chunks.length>=3,'recording chunks delivered');
  const clip=join(dir,'mixed.webm');
  const complete=Buffer.from(await page.evaluate(()=>window.finishedClip));
  const received=Buffer.concat(chunks);
  assert.ok(complete.subarray(0,received.length).equals(received),'packets stay in their original order');
  await writeFile(clip,complete);
  const probe=JSON.parse(run('ffprobe',['-v','error','-show_streams','-of','json',clip]));
  assert.ok(probe.streams.some(s=>s.codec_name==='opus' && s.sample_rate==='48000' && s.channels===2));
  assert.ok(probe.streams.some(s=>/^vp[89]$/.test(s.codec_name) && s.width===1920 && s.height===1080));
  function volume(from) {
    // WebM already frames each Opus block. Decode the demuxed packets
    // directly, including silence, and fail on any decoding error.
    const data=run('ffmpeg',['-v','error','-xerror','-fflags','+noparse+nofillin','-i',clip,
      '-ss',from,'-t','0.3','-map','0:a:0','-f','s16le','pipe:1']);
    assert.ok(data.length>4000);
    let sum=0;
    for(let i=0;i<data.length;i+=2) sum+=Math.abs(data.readInt16LE(i));
    return sum*2/data.length;
  }
  assert.ok(volume('0.4')>2,'bed included in mix');
  assert.ok(volume('1.5')<1,'master mute silences the recording');
  await command('switch',{row:row('static','still','image','hold',0,.2)});
  await wait(()=>window.latest.currentId==='static' && window.latest.state==='held');
  assert.ok((await status()).mix.bedSrc && (await status()).mix.overlay.visible);
  await command('bed',{src:''});
  assert.equal((await status()).mix.bedSrc,'');
  assert.equal((await status()).mix.overlay.visible,true);
  await command('stream',{value:true,session:'reject'});
  assert.equal(await page.evaluate(()=>window.lastRecorderSlice),200);
  await wait(()=>window.latest.message?.includes('التسجيل'));
  const initial=await transport.request({action:'start',mode:'test',confirm:true});
  assert.equal(initial.state,'starting');
  await sleep(1150);
  assert.ok(await page.evaluate(()=>window.events.filter(event=>performance.now()-event.at<=1100).length>=4),
    'engine heartbeat continues when holding a static image');
  await command('switch',{row:{...row('move','movie','video','loop',.1,2.7),scaleMode:'native',scalePercent:300}});
  await wait(()=>window.latest.currentId==='move');
  const deadline=Date.now()+9500;
  while (Date.now()<deadline && (progress.at(-1)?.frames||0)<50 && progress.at(-1)?.state!=='error') await sleep(100);
  const sent=progress.filter(event=>event.state==='sending');
  assert.ok(sent.length>=2 && sent.at(-1).frames>=50,JSON.stringify(progress));
  assert.ok(sent.every((event,i)=>!i || event.frames>sent[i-1].frames));
  assert.deepEqual(await pixel(710),[0,0,0]);
  assert.ok(Math.max(...await pixel(730))>200,'the null sink captures the 480px-wide native zoom');
  assert.equal((await transport.request({action:'stop'})).state,'off');
  assert.equal((await status()).currentId,'move');
  console.log('FFmpeg null sink progress',sent.map(event=>event.frames));
  await command('bed',{src:base+'/media/music'});
  await command('switch',{row:row('cancelled','slow')});
  await command('stop');
  await sleep(1300);
  const stopped=await status();
  assert.equal(stopped.currentId,null);
  assert.equal(stopped.cueId,null);
  assert.equal(stopped.state,'idle');
  assert.equal(stopped.mix.overlay.visible,false);
  assert.equal(stopped.mix.bedSrc,'');
  assert.deepEqual(await pixel(),[0,0,0]);
  // Dissolve two different framings of the same file. A fresh CUE shares
  // neither the outgoing decoder nor the scene preview.
  const fade={kind:'dissolve',frames:16,audio:'link',audioFrames:16};
  await command('switch',{row:{...row('wide','still','image','next',0,2),scalePercent:50},
    following:[{...row('full','still','image','hold',0,3),transition:fade}]});
  await wait(()=>window.latest.currentId==='wide'&&window.latest.cueState==='ready');
  await wait(()=>window.latest.currentId==='full'&&window.latest.transitionActive);
  await wait(()=>{const x=document.querySelector('canvas').getContext('2d').getImageData(500,540,1,1).data[0];
    return x>10 && x<242;});
  await wait(()=>!window.latest.transitionActive);
  assert.ok((await pixel(500))[0]>240);
  const rev=(await status()).mixer.revision;
  const scene={name:'synthetic',layers:[{source:'program',x:400,y:400,w:300,h:300}],background:'#0000ff'};
  await command('sceneTake',{scene,revision:rev,transition:fade,manual:true});
  await command('sceneFader',{revision:rev,value:.5});
  await wait(()=>window.latest.mixer.progress===.5);
  const half=await pixel();
  assert.ok(half[0]>90 && half[2]>90,JSON.stringify(half));
  await command('sceneFader',{revision:rev,value:1});
  await wait(()=>window.latest.mixer.owned);
  assert.ok((await pixel())[2]>240);
  await command('sceneTake',{scene:null,revision:rev,transition:fade});
  assert.ok((await status()).mixer.owned,'stale TAKE must not return to playlist');
  await command('sceneTake',{scene:null,revision:rev+1,transition:{...fade,kind:'cut'}});
  assert.ok((await pixel())[0]>240);
  await command('stop');
  assert.deepEqual(external,[]);
  assert.deepEqual(errors,[]);
  console.log('Local fixture and recording:',dir);
});
