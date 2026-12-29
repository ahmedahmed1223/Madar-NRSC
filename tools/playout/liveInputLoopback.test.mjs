// Opt-in synthetic receiver checks. No physical devices or broadcast addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createSocket } from 'node:dgram';
import { inputConfig, networkCommand } from './liveInput.mjs';
import { ffmpegPath } from './ffmpeg.mjs';

async function port(srt) {
  const socket=srt?createSocket('udp4'):createServer();
  if(srt)socket.bind(0,'127.0.0.1');else socket.listen(0,'127.0.0.1');
  await once(socket,'listening');
  const result=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  return result;
}
export async function loopbackSource(type) {
  const srt=type==='srt';
  const url=type+'://127.0.0.1:'+await port(srt)+(srt?'':'/local/camera');
  return{type,name:'Test '+type,url,mode:'listener',allowListen:true,...(srt?{latency:100,secret:'test-secure-123'}:{})};
}
export async function sender(endpoint,seconds=5) {
  const exe=await ffmpegPath();
  assert.match(endpoint.url,/^(?:srt|rtmp):\/\/127\.0\.0\.1:\d+(?:\/local\/camera)?$/);
  return spawn(exe,['-hide_banner','-loglevel','error','-nostdin','-re','-f','lavfi','-i','testsrc2=size=320x180:rate=25',
    '-f','lavfi','-i','sine=frequency=460:sample_rate=48000','-c:v','libx264','-g','10','-preset','ultrafast',
    '-threads','1','-tune','zerolatency','-c:a','aac','-t',String(seconds),'-f',endpoint.type==='srt'?'mpegts':'flv',
    endpoint.url+(endpoint.type==='srt'?'?mode=caller&latency=100000&pbkeylen=32&passphrase=test-secure-123':'')],
    {windowsHide:true,timeout:(seconds+6)*1000,stdio:['ignore','ignore','pipe']});
}
if(import.meta.main)for(const type of ['srt','rtmp'])test('synthetic '+type+' listener produces bounded fragments with picture and audio',
  {skip:process.env.MADAR_INPUT_LOOPBACK!=='1',timeout:22000},async t=>{
    const endpoint=await loopbackSource(type);
    const {args,stdin}=networkCommand(inputConfig(endpoint));
    const rx=spawn(await ffmpegPath(),args,{windowsHide:true,timeout:14000,stdio:'pipe'});
    t.after(()=>rx.kill());
    const closed=once(rx,'close'),chunks=[];
    let diagnostic='',first=0;
    rx.stdout.on('data',chunk=>{chunks.push(chunk);first||=Date.now()});
    rx.stderr.on('data',chunk=>diagnostic+=chunk);
    rx.stdin.end(stdin);
    await wait(500);
    const started=Date.now(),tx=await sender(endpoint);
    t.after(()=>tx.kill());
    tx.stderr.on('data',chunk=>diagnostic+=chunk);
    assert.equal((await once(tx,'close'))[0],0,diagnostic);
    await closed;
    const bytes=Buffer.concat(chunks);
    for(const atom of ['ftyp','avc1','mp4a','mdat','moof'])assert.ok(bytes.includes(atom),diagnostic||atom);
    assert.ok(first>started&&first-started<4500,'late first fragment');
    assert.ok(bytes.toString('latin1').split('moof').length>20,'insufficient fragments');
    t.diagnostic(type+' '+bytes.length+' bytes. First fragment at '+(first-started)+'ms.');
  });
