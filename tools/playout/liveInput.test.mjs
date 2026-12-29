import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createLiveInputs, inputConfig, networkCommand, referenceLink } from './liveInput.mjs';
import { allowedPublicIp } from './liveInputWeb.mjs';

const srt={type:'srt',name:'مراسل',url:'srt://127.0.0.1:12345',mode:'caller',latency:140,secret:'test#encrypted'};
const rtmp={type:'rtmp',name:'Camera',url:'rtmp://127.0.0.1:1935/live/test123',mode:'caller'};
function mockChild() {
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stdin:new PassThrough(),killed:false});
  child.kill=()=>{child.killed=true;child.emit('close',1)};
  return child;
}

test('live input only accepts the protocol and endpoint selected, listeners require an explicit interface',()=>{
  for (const url of ['file:///c:/foo','concat:aa','http://example.com','srt://127.0.0.1:80?cmd=ff',
    'srt://user:pass@127.0.0.1:1234','srt://127.0.0.1:1234/secret','srt://localhost',
    "srt://127.0.0.1:1234\nfile /path",'srt://0.0.0.0:1234']) assert.throws(()=>inputConfig({...srt,url}));
  for(const url of ['rtmps://example.com/onlyapp',"rtmp://host/path/file'\nfile /path",'rtmp://host/path/test#foo',
    'rtmp://host/path/test\\foo','rtmp://host/a/b?x=%0Afile','rtmp://user:pw@host/a/b']) assert.throws(()=>inputConfig({...rtmp,url}));
  assert.throws(()=>inputConfig({...srt,mode:'listener',url:'srt://192.0.2.5:1111',allowListen:true}));
  assert.throws(()=>inputConfig({...srt,mode:'listener'}));
  assert.throws(()=>inputConfig({...srt,secret:'short'}));
  assert.throws(()=>inputConfig({...srt,latency:0}));
  assert.equal(inputConfig({...srt,mode:'listener',allowListen:true}).type,'srt');
  assert.equal(inputConfig({...rtmp,url:'rtmps://video.example.org/live/camera?token=xyz'}).type,'rtmp');
});

test('input URLs and passphrases are supplied through a single validated pipe record, never argv',()=>{
  for(const config of [srt,rtmp]) {
    const {args,stdin}=networkCommand(inputConfig(config));
    assert.equal(args.includes('-nostdin'),true);
    assert.equal(args.some(a=>/test#|test123|127\.0\.0\.1/.test(a)),false);
    assert.equal(stdin.split('\n').filter(x=>x.startsWith('file ')).length,1);
    assert.match(stdin,/format_whitelist '(mpegts|flv)'/);
    assert.doesNotMatch(args.join(' '),/\b(file|https?|crypto|ftp)\b/);
  }
  const tls=networkCommand(inputConfig({...rtmp,url:'rtmps://example.com/live/camera'}));
  assert.match(tls.stdin,/option tls_verify '1'/);
  assert.match(tls.stdin,/option verifyhost 'example.com'/);
});

test('web graphics reject private destinations, unsupported origins and reference-only content',()=>{
  for(const value of ['0.0.0.0','10.0.1.2','127.0.0.1','169.254.169.254','192.168.4.8',
    '100.100.1.31','172.16.3.2','198.18.0.1','224.4.2.5','::1','::ffff:127.0.0.1','fe80::1'])
    assert.equal(allowedPublicIp(value),false,value);
  assert.equal(allowedPublicIp('1.1.1.1'),true);
  const web={type:'web',name:'CG',approved:true,url:'https://graphics.example.org/banner'};
  for(const url of ['https://youtube.com/embed/123','http://site.example.org','https://127.0.0.1',
    'https://a.test:4433/a','https://u:p@a.org','https://localhost','https://youtu.be/abc','https://m.youtube.com/live/1'])
    assert.throws(()=>inputConfig({...web,url}));
  assert.throws(()=>inputConfig({...web,approved:false}));
  assert.equal(inputConfig(web).type,'web');
  assert.equal(referenceLink('https://youtu.be/aBCDE_f-123?ref=s'),'https://www.youtube.com/watch?v=aBCDE_f-123');
  assert.throws(()=>referenceLink('https://notyoutube.com/watch?v=aBCDE_f-123'));
});

test('only the registered opaque live URL streams and a protected source survives desk reload',async()=>{
  let locked=true,child;
  const live=createLiveInputs({training:false,isProtected:()=>locked,ffmpeg:async()=>'fixture',
    start:()=>child=mockChild()});
  const result=await live.request({...srt,action:'add'});
  assert.equal(result.ok,true);
  assert.equal(result.sources.length,1);
  const [{id}]=result.sources;
  assert.match(id,/^live-[a-f0-9-]{36}$/);
  assert.equal(live.has(id),true);
  assert.doesNotMatch(JSON.stringify(result),/127\.0\.0\.1|encrypted|secret|passphrase/i);
  assert.deepEqual(await live.request({action:'list'}),result);
  assert.equal((await live.request({...srt,action:'add'})).ok,false);
  const route='madar-playout://app/live/'+id;
  const req=(url=route)=>live.reply(new Request(url));
  for(const invalid of [route+'?url=bad',route+'/x',route.slice(0,-1),route.replace('://app/', '://external/')])
    assert.equal((await req(invalid)).status,404);
  assert.equal((await live.reply(new Request(route,{method:'POST'}))).status,405);
  const first=await req();
  assert.equal(first.status,200);
  assert.equal((await req()).status,409);
  assert.equal((await live.request({action:'remove',id})).ok,false);
  assert.equal(child.killed,false);
  await first.body.cancel();
  assert.equal(child.killed,true);
  assert.equal((await req()).status,200);
  live.suspend();
  assert.equal(child.killed,true);
  assert.equal(live.has(id),true);
  locked=false;
  assert.equal((await live.request({action:'remove',id})).ok,true);
  assert.equal((await req()).status,404);
  live.stop();
});

test('training does not start input discovery or any network process',async()=>{
  const live=createLiveInputs({training:true,start:()=>assert.fail(),ffmpeg:()=>assert.fail()});
  for(const action of ['add','discover','youtube'])
    assert.equal((await live.request({...srt,action})).ok,false);
});
