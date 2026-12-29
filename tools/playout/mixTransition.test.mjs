import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanCommand } from './desktop.mjs';
import {transition,durations,overlap,weights,cut} from './mixTransition.mjs';
import {rundownTiming} from './timing.mjs';
import {block} from './model.mjs';
import {makeScene} from './mixScene.mjs';
import {canRecover} from './playlistStorage.mjs';

const row=(id,duration)=>({id,src:'marker',kind:'image',duration,inSec:0,outSec:duration,end:'next',title:id});
const a=row('a',30),b={...row('b',20),transition:{...cut,kind:'dissolve'}};
const list={rows:[a,b]};
const state={lists:[list]};
test('incoming transition belongs to the clip and changes both planned and live timing only once',()=>{
  assert.equal(transition(undefined),null);
  const args={state,list,stage:{state:'idle'},now:100000};
  const predicted=rundownTiming({...args,previewId:'a'});
  const live=rundownTiming({...args,stage:{currentId:'a',position:0,state:'playing',cueId:'b',cueState:'ready',autoTake:true}});
  for(const run of [predicted,live]){
    assert.equal(run.rows.get('a').end,130000);
    assert.equal(run.rows.get('b').start,129600);
    assert.equal(run.finish,149600);
  }
  assert.deepEqual(block(list,'a')[1].transition,b.transition);
  assert.equal(overlap(a,{...b,transition:{...cut,audio:'dip',audioFrames:25}}),1);
  assert.equal(overlap(a,{...b,outSec:.12}),0);
  assert.deepEqual(weights('dip',.5),[0,0]);
  assert.deepEqual(weights('dissolve',.5),[.5,.5]);
  assert.equal(durations({...cut,kind:'dissolve',audio:'cut'}).audioMs,0);
});
test('operator and scheduled commands cannot smuggle malformed fades or replace the playlist with an unrelated live guest',()=>{
  const cmd={type:'cue',row:a,following:[b]};
  const allowed={kind:()=> 'image'};
  for(const frames of [0,1.2,-20,NaN,126,'10'])assert.equal(cleanCommand({...cmd,row:{...a,transition:{...cut,frames}}},allowed),null);
  assert.equal(cleanCommand({...cmd,row:{...a,scene:makeScene('single',['live-a'])}},allowed),null);
  const scene=makeScene('duo',['program','live-a']);
  assert.deepEqual(cleanCommand({...cmd,row:{...a,scene}},allowed).row.scene,scene);
  assert.equal(cleanCommand({type:'sceneTake',scene,transition:cut,revision:-1},allowed),null);
  assert.equal(cleanCommand({type:'sceneFader',revision:0,value:2},allowed),null);
  assert.equal(cleanCommand({type:'liveSources',sources:[]},allowed),null);
  assert.equal(cleanCommand({type:'sceneTake',scene,transition:cut,revision:0,fallback:'file:///foo'},allowed),null);
  assert.equal(canRecover({state:'idle',mixer:{owned:true}},false,'off'),false);
  assert.equal(canRecover({state:'idle',audioDesk:{mic:true}},false,'off'),false);
});
test('the second loop pass counts the incoming dissolve once at each boundary',()=>{
  const list={rows:[{...a,transition:b.transition},b],loops:[{id:'x',count:2,after:'hold',rowIds:['a','b']}]};
  assert.equal(rundownTiming({state:{lists:[list]},list,stage:{state:'idle'},now:0,previewId:'a'}).finish,98800);
});
