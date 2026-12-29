import test from 'node:test';
import assert from 'node:assert/strict';
import { freshState, freshList, importedList, findRow, slot, duration, block, norm, playable } from './model.mjs';

const media = {src:'studio-1',kind:'video',duration:15,title:'الفاصل'};
const clip=()=>slot({},media);
test('missing, unprepared and invalid cuts are hard gaps for sequenced playback',()=>{
  const head=clip(),end=clip();
  const list=freshList('الظهيرة',[head,clip(),end]);
  assert.deepEqual(block(list,head.id).map(r=>r.id),list.rows.map(r=>r.id));
  for(const invalid of [{missing:true},{error:'decode'}, {src:''},{inSec:-1},{outSec:20},{inSec:10,outSec:10},{duration:Infinity},{outSec:NaN}]){
    list.rows[1]={...clip(),...invalid};
    assert.equal(playable(list.rows[1]),false);
    assert.deepEqual(block(list,head.id).map(r=>r.id),[head.id]);
    assert.equal(block(list,list.rows[1].id).length,0);
    assert.equal(block(list,end.id).length,1);
  }
  assert.equal(block(list,'unknown').length,0);
});
test('same-source repair preserves valid marks and changed media resets both ends',()=>{
  const previous={...clip(),inSec:2,outSec:8,end:'loop',missing:true};
  const restored=slot(previous,media);
  assert.equal(restored.inSec,2);assert.equal(restored.outSec,8);assert.equal(restored.missing,false);
  const short=slot(previous,{...media,src:'studio-2',duration:1});
  assert.equal(short.inSec,0);assert.equal(short.outSec,1);assert.equal(short.end,'loop');assert.equal(short.id,previous.id);
});
test('reimport creates independent rows, keeps newsroom IDs out of decoder commands',()=>{
  const data={title:'نشرة',items:[{title:'تقرير',reference:'file1',id:'story',kind:'video',downloadable:true,duration:20}]};
  const query={id:'show',date:'2026-12-29',kind:'bulletin',version:'v1'};
  const state=freshState(),a=importedList(data,query),b=importedList(data,query);
  state.lists.push(a,b);
  const row=a.rows[0]=slot(a.rows[0],media);
  assert.notEqual(row.id,b.rows[0].id);assert.equal(findRow(state,row.id).title,'تقرير');
  assert.equal(row.source.itemId,'story');assert.equal(block(b,b.rows[0].id).length,0);
  assert.equal(Object.hasOwn(block(a,row.id)[0],'source'),false);
});
test('Arabic newsroom search and time labels',()=>{
  assert.equal(norm('أخْبـارُ القَاهِرَة'),norm('اخبار القاهره'));
  assert.equal(duration(3640.2,true),'01:00:40.2');
  assert.equal(duration(-.1),'00:00');
});
