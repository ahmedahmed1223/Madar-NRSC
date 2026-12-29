import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanAudioCommand,createAudioPermissionGate,MixDynamics} from './mixAudio.mjs';

test('desk commands reject invalid gains, routes, channel ids and hidden mic claims',()=>{
  const channel=(key,value,id='main')=>({type:'audioDesk',op:'channel',id,key,value});
  const valid=[channel('mode','afv'),channel('mode','on','mic'),channel('hp',120),channel('delay',500),
    channel('aux',true,'live-srt-4'),channel('trim',-12),channel('pan',-.5),
    {type:'audioDesk',op:'init'}, {type:'audioDesk',op:'sink',id:'aux',value:''}];
  for(const c of valid) assert.deepEqual(cleanAudioCommand({...c,other:'drop me'}),c);
  const invalid=[channel('mode','other'),channel('volume',120),channel('aux',1),channel('delay',501),
    channel('pan',Infinity),channel('trim','0'),channel('hp',NaN),channel('__proto__',1),
    channel('db',0,'../output'),channel('trim',0,'live-<script>'),
    {type:'audioDesk',op:'master',key:'preset',value:'constructor'},
    {type:'audioDesk',op:'mic',enabled:'true'},
    {type:'audioDesk',op:'sink',id:'aux',value:'default'},
    {type:'audioDesk',op:'sink',id:'aux',value:'https://sink.test'},
    {type:'audioDesk',op:'init2'},null];
  for(const c of invalid) assert.equal(cleanAudioCommand(c),null);
});

test('mic grant is one-shot, bound to hidden engine and main frame; expires, revokes and rejects video',()=>{
  const origin='madar-playout://app/', url=origin+'output.html';
  const contents={isDestroyed:()=>false,getURL:()=>url};
  const win={webContents:contents,isDestroyed:()=>false};
  let time=1;
  const gate=createAudioPermissionGate({engine:()=>win,origin,now:()=>time});
  const open=()=>gate.notify({type:'audioDesk',op:'mic',enabled:true});
  const details={isMainFrame:true,mediaTypes:['audio'],mediaType:'audio',requestingUrl:url};
  const check=(target=contents,overrides={},name='media')=>gate.check(target,name,origin,{...details,...overrides});
  const request=(target=contents,overrides={},name='media')=>{
    let result;gate.request(target,name,v=>{result=v;},{...details,...overrides});return result;
  };
  assert.equal(request(),false);
  open();
  assert.equal(check(),true);
  assert.equal(check(contents,{mediaType:'video'}),false);
  assert.equal(request({...contents}),false);
  assert.equal(request(contents,{isMainFrame:false}),false);
  assert.equal(request(contents,{requestingUrl:origin+'index.html'}),false);
  assert.equal(request(contents,{mediaTypes:['audio','video']}),false);
  assert.equal(request(contents,{},'display-capture'),false);
  assert.equal(request(),true);
  assert.equal(request(),false);
  open();time+=5001;assert.equal(request(),false);
  assert.equal(check(contents,{},'speaker-selection'),false);
  gate.notify({type:'audioDesk',op:'refresh'});
  assert.equal(check(contents,{},'speaker-selection'),true);
  assert.equal(check({...contents},{},'speaker-selection'),false);
  assert.equal(check(),true); // Audio device metadata only.
  assert.equal(request(),false); // Never permission to capture.
  assert.equal(check(contents,{mediaType:'video'}),false);
  open();gate.notify({type:'stop'});assert.equal(check(),false);
  assert.equal(check(contents,{},'speaker-selection'),false);
  open();gate.notify({type:'audioDesk',op:'mic',enabled:false});assert.equal(request(),false);
});

function renderTone(dsp,seconds=4,amplitude=.1) {
  const input=new Float32Array(128), outL=new Float32Array(128),outR=new Float32Array(128);
  for(let base=0;base<seconds*48000;base+=128) {
    for(let i=0;i<128;i++) input[i]=amplitude*Math.sin((base+i)*Math.PI/24);
    dsp.render(input,input,outL,outR);
  }
  return dsp.outputLevel.value;
}

test('zero-lookahead mastering keeps transient at original sample with linked stereo attenuation',()=>{
  const dsp=new MixDynamics({program:true,threshold:-18,ratio:3,ceiling:-3});
  const l=new Float32Array(128),r=l.slice(),outL=l.slice(),outR=l.slice();
  l[76]=1;r[76]=-.5;
  dsp.render(l,r,outL,outR);
  assert.equal(outL.findIndex(v=>v!==0),76);
  assert.equal(outR.findIndex(v=>v!==0),76);
  assert.ok(Math.abs(outL[76]-10**(-3/20))<1e-6);
  assert.equal(outR[76],-.5*outL[76]);
});

test('48 kHz short-term loudness resolves 1 kHz stereo tone, bounded correction moves toward target',()=>{
  const bypass=new MixDynamics({program:true});
  assert.equal(renderTone(bypass,1),null);
  assert.ok(Math.abs(renderTone(bypass)+20)<.1);
  const auto=new MixDynamics({program:true,target:-23,autoLevel:true});
  assert.ok(Math.abs(renderTone(auto,12)+23)<.1);
  const silence=new MixDynamics({program:true,target:-23,autoLevel:true});
  assert.equal(renderTone(silence,6,0),null);
  assert.equal(silence.trim,1);
});
