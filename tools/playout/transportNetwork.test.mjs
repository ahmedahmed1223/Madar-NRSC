import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { capabilities, createTransport, outputArgs } from './transport.mjs';
import { ffmpegPath } from './ffmpeg.mjs';
import { loopbackSource } from './liveInputLoopback.test.mjs';

const caps={rtmp:true,rtmps:true,srt:true,devices:[]};
const fixture=String.raw`\\.\pipe\MadarPlayout-4048615e-9d4d-4a80-862d-a880f40fd9a3`;
const key='sampleKey-1234';
const rtmp={mode:'rtmp',server:'rtmp://127.0.0.1:1935/live',streamKey:key};
const srt={mode:'srt',host:'127.0.0.1',port:23009,latency:120,passphrase:key};

test('output protocols preserve existing defaults, validate stream keys and keep them off argv',()=>{
  for(const target of [rtmp,srt,{...rtmp,mode:'rtmps',server:'rtmps://ex.example.org/live2'}]){
    assert.throws(()=>outputArgs(target,caps));
    assert.throws(()=>outputArgs(target,caps,'C:\\temp\\filestream'));
    const args=outputArgs(target,caps,fixture);
    assert.equal(args.includes(fixture),true);
    assert.ok(!args.join(' ').includes(key));
    if(target.mode==='srt'){
      assert.match(args.at(-1),/latency=120000&pkt_size=1316&pbkeylen=32&enforced_encryption=1$/);
    }else{
      assert.equal(args.at(-2),'flv');
      assert.equal(args.at(-1),target.server);
      if(target.mode==='rtmps')assert.equal(args[args.indexOf('-tls_verify')+1],'1');
    }
  }
  const plain=outputArgs({...srt,passphrase:'',latency:undefined},caps);
  assert.match(plain.at(-1),/latency=250000&pkt_size=1316$/);
  assert.equal(plain.includes('-fpre'),false);
  for(const passphrase of ['x','password\nfoo=bad','password\n',' aaaaaaaaaaaa','Æ'.repeat(80)])
    assert.throws(()=>outputArgs({...srt,passphrase},caps,fixture));
  for(const latency of [NaN,0,99999,104.5,'100'])assert.throws(()=>outputArgs({...srt,latency},caps,fixture));
  for(const server of ['rtmp://u:p@host/live','rtmps://host/live','rtmp://host/live/key','rtmp://host/live?token=hidden',
    'file:///C:/app','rtmp://invalid/../live','rtmp://host:70000/foo'])
    assert.throws(()=>outputArgs({...rtmp,server},caps,fixture));
  for(const streamKey of ['',null,42,'key\nurl=file','x\\y','test\u0000app','x'.repeat(900)])
    assert.throws(()=>outputArgs({...rtmp,streamKey},caps,fixture));
  assert.throws(()=>outputArgs(rtmp,{rtmp:false},fixture));
});

for(const type of ['srt','rtmp'])test('loopback '+type+' output verifies decoded video and audio with opaque secret',
  {skip:process.env.MADAR_INPUT_LOOPBACK!=='1'||process.platform!=='win32',timeout:29000},async t=>{
    const exe=await ffmpegPath();
    const caps=await capabilities();
    assert.ok(caps[type]);
    const endpoint=await loopbackSource(type);
    const server=endpoint.url.split('/camera')[0];
    const target=type==='srt'?{...srt,port:Number(new URL(endpoint.url).port)}:{...rtmp,server};
    const rx=spawn(exe,['-hide_banner','-nostdin','-loglevel','error',
      ...type==='srt'?['-mode','listener','-passphrase',key,'-pbkeylen','32','-enforced_encryption','1']:['-listen','1'],
      '-probesize','600000','-analyzeduration','400000','-i',type==='srt'?endpoint.url:server+'/'+key,
      '-map','0:v:0','-map','0:a:0','-t','1.2','-progress','pipe:1','-f','null','-'],
      {windowsHide:true,timeout:17000,stdio:['ignore','pipe','pipe']});
    t.after(()=>rx.kill());
    const completed=once(rx,'exit');
    let result='',error='';
    rx.stdout.on('data',chunk=>result+=chunk);
    rx.stderr.on('data',chunk=>error+=chunk);
    let session;
    const events=[];
    const output=createTransport({send:cmd=>{if(cmd.value)session=cmd.session;return true},notify:event=>events.push(event)});
    t.after(()=>output.stop());
    await wait(500);
    const start={action:'start',...target};
    assert.equal((await output.request(start)).state,'off');
    assert.equal((await output.request({...start,confirm:true})).state,'starting');
    assert.ok(session);
    const source=spawn(exe,['-hide_banner','-loglevel','error','-nostdin','-re','-f','lavfi','-i','testsrc2=size=480x270:rate=25',
      '-f','lavfi','-i','sine=frequency=640:sample_rate=48000','-c:v','libvpx','-deadline','realtime','-cpu-used','8',
      '-g','12','-threads','1','-c:a','libopus','-t','6','-f','webm','-cluster_time_limit','100','pipe:1'],
      {windowsHide:true,timeout:8500,stdio:['ignore','pipe','ignore']});
    t.after(()=>source.kill());
    for await(const chunk of source.stdout){
      if(!await output.packet(session,chunk))break;
    }
    const [code]=await completed;
    assert.equal(code,0,error.replaceAll(key,'***')+JSON.stringify(events));
    assert.match(result,/frame=(?:[2-9]\d|[1-9]\d{2,})/);
    assert.match(result,/progress=end/);
    assert.ok(!JSON.stringify(events).includes(key));
    assert.ok(events.some(e=>e.state==='sending'&&e.mode===type));
  });
