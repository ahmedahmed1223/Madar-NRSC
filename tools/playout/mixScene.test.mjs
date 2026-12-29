import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeScene, normalizeScene, sceneSources, scenePose, sceneCorners, sceneBank, sourceFrame } from './mixScene.mjs';

test('layouts are independent and overlapping cameras only contribute one audio source', () => {
  const a = makeScene('duo', ['program','live-camera']);
  const b = normalizeScene(a);
  a.layers[1].x += 500;
  assert.notEqual(a.layers[1].x, b.layers[1].x);
  assert.deepEqual(sceneSources(makeScene('quad', ['program','live-camera','program','local-clip'])), ['program','live-camera','local-clip']);
  assert.equal(makeScene('pip').layers[0].w,1920);
  assert.equal(makeScene('trio').layers.length,3);
});

test('source ids and scene data fail closed before crossing into the renderer', () => {
  for(const bad of [null, {}, {layers: []}, {layers:Array(5).fill({source:'program'})},
    {layers:[{source:'unsafe\n'}]}, {layers:[{source:'https://secret.example'}]}, {layers:[{source:7}]},
    {layers:[{source:'__proto__'}]}, {layers:[{source:'camera', out:'bad'}]}])
    assert.equal(normalizeScene(bad),null);
  const scene = normalizeScene({layers:[{source:'program', x:Infinity,w:-4,ry:360,shadow:-1,opacity:-1, extra:'discard'}],
    background:'url(bad)',durationMs:Infinity});
  assert.equal(scene.layers[0].extra,undefined);
  assert.ok(scene.layers[0].w > 0 && scene.layers[0].opacity===0 && scene.layers[0].ry<90);
  assert.equal(scene.layers[0].x,960);
  assert.equal(scene.durationMs,400);
  assert.match(scene.background,/^#[0-9a-f]{6}$/i);
});

test('frame timing, separate entrance and exit poses, no mutation of the on-air snapshot', () => {
  const s=makeScene();
  const a=s.layers[0];
  a.in={x:-100,opacity:0};
  a.out={x:1700};
  const scene=normalizeScene(s);
  const layer=scene.layers[0];
  assert.equal(scenePose(layer,scene,0).x,-100);
  assert.equal(scenePose(layer,scene,scene.durationMs/2).x,430);
  assert.equal(scenePose(layer,scene,scene.durationMs/2).opacity,0.5);
  assert.equal(scenePose(layer,scene,Infinity).x,960);
  assert.equal(scenePose(layer,scene,0,'out').x,960);
  assert.equal(scenePose(layer,scene,Infinity,'out').x,1700);
  assert.equal(layer.x,960);
});

test('3D rotation projects a trapezoid instead of a uniform affine squeeze', () => {
  const a=makeScene().layers[0];
  const corners=sceneCorners(a);
  assert.deepEqual(corners.map(p=>[p.x,p.y]),[[0,0],[1920,0],[1920,1080],[0,1080]]);
  const q=sceneCorners({...a,ry:45});
  assert.ok(Math.abs(q[3].y-q[0].y)>Math.abs(q[2].y-q[1].y));
  const e=sceneCorners({...a,z:400});
  assert.ok(e[0].x<0 && e[1].x>1920);
  for (const p of sceneCorners({...a,rx:70,ry:-70,rz:52,w:2880,h:1620,z:1000})) assert.ok(p.q>0);
});

test('percent crop precedes fit or fill and never reaches out of bounds', () => {
  const a=makeScene().layers[0];
  const cropped=sourceFrame({...a,fit:'stretch',left:25,right:25},640,480);
  assert.equal(cropped.sx,160);assert.equal(cropped.sw,320);
  const fit=sourceFrame({...a,fit:'contain'},640,480);
  assert.equal(fit.dw,1440); assert.equal(fit.dx,240);
  const fill=sourceFrame({...a,fit:'cover'},640,480);
  assert.equal(fill.sh,360); assert.equal(fill.sy,60);
  assert.equal(sourceFrame(a,0,0),null);
});

test('local scene bank restores snapshots only, handles corruption and failed writes', () => {
  let saved='oops';
  const store={ getItem:()=>saved,setItem:(_,s)=>{saved=s;} };
  const scene=makeScene();
  const bank=sceneBank(store);
  assert.equal(bank.list().length,0);
  assert.equal(bank.save(' A ',scene),true);
  scene.layers[0].source='live-changed';
  assert.equal(bank.list()[0].layers[0].source,'program');
  assert.equal(sceneBank(store).list()[0].name,'A');
  assert.equal(bank.save('A',scene),true);
  assert.equal(bank.list().length,1);
  assert.ok(!saved.includes('thumbnail'));
  store.setItem=()=>{throw Error('quota')};
  assert.equal(bank.remove('A'),false);
  assert.equal(bank.list().length,1);
});
