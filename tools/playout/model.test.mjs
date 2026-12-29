import test from 'node:test';
import assert from 'node:assert/strict';
import { freshState, freshList, importedList, findRow, slot, duration, block, norm, playable,
  scheduleSelection, scheduledItems, loopIndex, frameRect } from './model.mjs';

const media = {src:'studio-1',kind:'video',duration:15,title:'الفاصل'};
const clip=()=>slot({},media);
test('fit, fill, native and explicit stretch stay centred as the relative size changes',()=>{
  const fit={x:240,y:0,w:1440,h:1080};
  assert.deepEqual(frameRect(640,480),fit);
  assert.deepEqual(frameRect(640,480,{scaleMode:'fit',scalePercent:100}),fit);
  assert.deepEqual(frameRect(640,480,{scaleMode:'fill'}),{x:0,y:-180,w:1920,h:1440});
  assert.deepEqual(frameRect(640,480,{scaleMode:'native'}),{x:640,y:300,w:640,h:480});
  assert.deepEqual(frameRect(640,480,{scaleMode:'stretch'}),{x:0,y:0,w:1920,h:1080});
  assert.deepEqual(frameRect(640,480,{scalePercent:50}),{x:600,y:270,w:720,h:540});
  assert.deepEqual(frameRect(640,480,{scaleMode:'fill',scalePercent:125}),{x:-240,y:-360,w:2400,h:1800});
  assert.deepEqual(frameRect(640,480,{scaleMode:'native',scalePercent:400}),{x:-320,y:-420,w:2560,h:1920});
  assert.deepEqual(frameRect(640,480,{scaleMode:'stretch',scalePercent:10}),{x:864,y:486,w:192,h:108});
  assert.deepEqual(frameRect(3840,2160,{scaleMode:'native',scalePercent:50}),{x:0,y:0,w:1920,h:1080});
  assert.deepEqual(frameRect(480,960,{scaleMode:'fill'}),{x:0,y:-1380,w:1920,h:3840});
  assert.deepEqual(frameRect(2560,1080,{scaleMode:'fill'}),{x:-320,y:0,w:2560,h:1080});
  for (const invalid of [{scaleMode:'fitx'},{scalePercent:'200'},{scalePercent:NaN},{scalePercent:401},
    {scalePercent:9},{scalePercent:25.5},{scaleMode:'stretch',scalePercent:null}])
    assert.deepEqual(frameRect(640,480,invalid),fit);
  for (const n of [0,-1,NaN,Infinity,undefined]) {
    assert.equal(frameRect(n,480),null);
    assert.equal(frameRect(640,n),null);
  }
});
test('playback, loop and scheduled copies carry individual scales without notes or audio styling',()=>{
  const a={...clip(),scaleMode:'native',scalePercent:200,notes:['private']};
  const b={...clip(),kind:'image',scalePercent:50};
  const c=clip();
  const list=freshList('Playlist',[a,b,c]);
  const scheduled={id:'event',...scheduleSelection(list,'range',a.id,c.id)};
  list.loops=[{id:'pair',rowIds:[a.id,b.id],count:2,after:'next'}];
  const copies=[block(list,a.id),scheduledItems(list,scheduled).rows,
    scheduledItems(list,scheduleSelection(list,'playlist',a.id)).rows];
  a.scalePercent=150;
  for (const rows of copies) {
    assert.deepEqual(rows.map(r=>[r.scaleMode,r.scalePercent]),[['native',200],[undefined,50],[undefined,undefined]]);
    assert.ok(!Object.hasOwn(rows[0],'notes'));
    assert.ok(!Object.hasOwn(rows[2],'scaleMode') && !Object.hasOwn(rows[2],'scalePercent'));
  }
  assert.equal(scheduledItems(list,scheduled).rows[0].scalePercent,150);
  const proxy=slot(a,{...media,src:'proxy'},{action:'prepare'});
  assert.equal(proxy.scaleMode,'native');
  assert.equal(proxy.scalePercent,150);
  Object.assign(a,slot(a,{...media,src:'bed',kind:'audio'}));
  assert.equal(a.scaleMode,undefined);
  assert.equal(a.scalePercent,undefined);
  const bad={...b,scalePercent:999};
  assert.equal(block({rows:[bad]},bad.id)[0].scalePercent,undefined);
});
test('range loops carry one pass, keep bounded schedules immutable and reject splits or overlapping rows',()=>{
  const list=freshList('A',[clip(),clip(),clip()]);
  const [a,b,c]=list.rows;
  const pin={...scheduleSelection(list,'range',a.id,b.id),id:'bounded'};
  const loop={id:'test',rowIds:[a.id,b.id],count:999,after:'next'};
  list.loops=[loop];
  const clips=block(list,a.id);
  assert.deepEqual(clips.map(x=>[x.id,x.end,x.range?.index]),[[a.id,'next',0],[b.id,'next',1],[c.id,'hold',undefined]]);
  assert.deepEqual(clips[0].range,{id:'test',index:0,size:2,count:999,pass:1});
  assert.equal(scheduledItems(list,pin).rows[1].end,'hold');
  assert.ok(!scheduledItems(list,pin).rows.some(x=>x.range));
  assert.equal(scheduledItems(list,{...pin,scope:'playlist'}).rows[0].range.count,999);
  assert.equal(loopIndex(list,[a,c,b]),null);
  assert.deepEqual(block(list,b.id),[]);
  for (const patch of [{count:-1},{count:1000},{count:1.1},{after:'cut'},{rowIds:[a.id]},{rowIds:[b.id,a.id]}])
    assert.equal(loopIndex({...list,loops:[{...loop,...patch}]}),null);
  assert.equal(loopIndex({...list,loops:[loop,{...loop,id:'other',rowIds:[b.id,c.id]}]}),null);
  b.missing=true;
  assert.deepEqual(block(list,a.id),[]);
  delete b.missing;
  list.loops=[];
  assert.equal(block(list,a.id)[0].end,'hold');
});
test('explicit skips bypass only selected disabled items, never a gap or a changed scheduled range',()=>{
  const first={...clip(),end:'next'},skip={...clip(),disabled:true,missing:true},last=clip();
  const list=freshList('Evening',[first,skip,last]);
  assert.equal(playable(skip),false);
  assert.deepEqual(block(list,skip.id),[]);
  assert.deepEqual(block(list,first.id).map(r=>r.id),[first.id,last.id]);
  const range={...scheduleSelection(list,'range',first.id,last.id),id:'cue-set'};
  assert.deepEqual(scheduledItems(list,range).rows.map(r=>r.id),[first.id,last.id]);
  assert.deepEqual(scheduledItems(list,scheduleSelection(list,'playlist',first.id)).rows.map(r=>r.id),[first.id,last.id]);
  skip.disabled=false;
  assert.ok(scheduledItems(list,range).error);
  assert.equal(scheduledItems(list,scheduleSelection(list,'playlist',first.id)).error,'gap');
  assert.deepEqual(block(list,first.id).map(r=>r.id),[first.id]);
});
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
  const broken=slot({},{...media,duration:0,error:'no decoder'});
  const repaired=slot(broken,media);
  assert.equal(playable(repaired),true);
  assert.deepEqual([repaired.inSec,repaired.outSec],[0,media.duration]);
  const previous={...clip(),inSec:2,outSec:8,end:'loop',missing:true};
  const restored=slot(previous,media);
  assert.equal(restored.inSec,2);assert.equal(restored.outSec,8);assert.equal(restored.missing,false);
  const short=slot(previous,{...media,src:'studio-2',duration:1});
  assert.equal(short.inSec,0);assert.equal(short.outSec,1);assert.equal(short.end,'loop');assert.equal(short.id,previous.id);
});
test('reimport creates independent rows and exposes only the two bulletin IDs to the engine',()=>{
  const data={title:'نشرة',items:[{title:'تقرير',reference:'file1',id:'story',kind:'video',downloadable:true,duration:20}]};
  const query={id:'show',date:'2026-12-29',kind:'bulletin',version:'v1'};
  const state=freshState(),a=importedList(data,query),b=importedList(data,query);
  state.lists.push(a,b);
  const row=a.rows[0]=slot(a.rows[0],media);
  assert.notEqual(row.id,b.rows[0].id);assert.equal(findRow(state,row.id).title,'تقرير');
  assert.equal(row.source.itemId,'story');assert.equal(block(b,b.rows[0].id).length,0);
  assert.equal(Object.hasOwn(block(a,row.id)[0],'source'),false);
  assert.deepEqual(block(a,row.id)[0].sync,{showId:'show',storyId:'story'});
  for (const source of [{...row.source,kind:'episode'}, {...row.source,itemId:'../bad'}, {...row.source,id:''}]) {
    const invalid = {...row,source,sync:{showId:'other',storyId:'fallback'}};
    assert(!Object.hasOwn(block({rows:[invalid]},row.id)[0],'sync'));
  }
});
test('preparation preserves a searchable original, relink replaces it and downloads remain identified',()=>{
  const source=slot({title:'Edited title'},media);
  assert.equal(source.fileName,media.title);
  const proxy=slot(source,{...media,src:'copy',title:'copy.mp4'},{action:'prepare',digest:'d'});
  assert.equal(proxy.originalSrc,media.src);
  assert.equal(proxy.fileName,media.title);
  const again=slot(proxy,{...media,src:'copy2'},{action:'prepare',digest:'e'});
  assert.equal(again.originalSrc,media.src);
  assert(!Object.hasOwn(block(freshList('Test',[proxy]),proxy.id)[0],'originalSrc'));
  const replacement=slot(again,{...media,src:'new',title:'replacement.mp4'});
  assert.equal(replacement.originalSrc,undefined);
  assert.equal(replacement.digest,undefined);
  assert.equal(replacement.fileName,'replacement.mp4');
  const cached=slot({mediaName:'download.mp4'},media,{action:'fetch',digest:'g'});
  assert.equal(cached.fileName,'download.mp4');
  assert.equal(cached.originalCached,true);
  assert.equal(slot(cached,{...media,src:'proxy'},{action:'prepare',digest:'g'}).originalCached,true);
});
test('Arabic newsroom search and time labels',()=>{
  assert.equal(norm('أخْبـارُ القَاهِرَة'),norm('اخبار القاهره'));
  assert.equal(norm('القُدْس ٠١٢٣٤٥٦٧٨٩ ۱۲۳۴۵۶۷۸۹۰'),norm('القدس 0123456789 1234567890'));
  assert.equal(duration(3640.2,true),'01:00:40.2');
  assert.equal(duration(-.1),'00:00');
});

test('bounded events override only the scheduled copies and never preload beyond the selected out point',()=>{
  const list=freshList('نشرة',['loop','hold','cue','next','loop'].map(end=>({...clip(),end})));
  const [a,b,c,d,e]=list.rows;
  const before=structuredClone(list);
  const event={id:'group',...scheduleSelection(list,'range',b.id,d.id)};
  const bounded=scheduledItems(list,JSON.parse(JSON.stringify(event)));
  assert.deepEqual(bounded.rows.map(r=>[r.id,r.end,r.scheduledId]),[[b.id,'next','group'],[c.id,'next','group'],[d.id,'hold','group']]);
  for(const r of [a,b,c,d,e]){
    const one={id:'single',...scheduleSelection(list,'single',r.id)};
    assert.deepEqual(scheduledItems(list,one).rows.map(row=>[row.id,row.end]),[[r.id,'hold']]);
  }
  assert.deepEqual(list,before);
});

test('ranged events reject stale order, gaps, removed endpoints, unmatched cuts and invalid choices',()=>{
  const list=freshList('نشرة',[clip(),clip(),clip(),clip(),clip(),clip()]);
  const [a,b,c,d,e,f]=list.rows;
  const event={id:'event',...scheduleSelection(list,'range',b.id,e.id)};
  for(const changed of [[a,b,d,c,e,f],[a,b,clip(),c,d,e,f],[a,b,d,e,f],[a,c,d,e,f],[a,b,c,d,f],
    [a,b,{...c,src:'studio-2'},d,e,f],[a,b,{...c,inSec:1},d,e,f],[a,b,{...c,missing:true},d,e,f]]){
    assert.ok(scheduledItems({...list,rows:changed},event).error);
  }
  assert.equal(scheduledItems({...list,rows:[a,b,c,d,e,{...f,missing:true}]},event).rows.length,4);
  assert.ok(scheduledItems(undefined,event).error);
  for(const [scope,first,last] of [['range',b,b],['range',d,c],['range',b,{}],['single',{},{}],['unknown',b,d]]){
    assert.ok(scheduledItems(list,{id:'bad',...scheduleSelection(list,scope,first.id,last.id)}).error);
  }
  assert.ok(scheduledItems(list,{...event,rowIds:undefined}).error);
});

test('legacy playlist schedules keep row end actions, stop at hard gaps and reject cue handoffs',()=>{
  const list=freshList('مساء',[clip(),{...clip(),end:'next'},{...clip(),end:'loop'},clip()]);
  const [,b,c,d]=list.rows;
  const legacy={id:'old',listId:list.id,rowId:b.id};
  const auto={id:'auto',...scheduleSelection(list,'playlist',b.id)};
  for (const event of [legacy,auto]) assert.deepEqual(scheduledItems(list,event).rows,block(list,b.id));
  c.missing=true;
  assert.ok(scheduledItems(list,legacy).error);
  b.end='hold';
  assert.deepEqual(scheduledItems(list,auto).rows.map(r=>r.id),[b.id]);
  c.missing=false;
  d.end='cue';
  assert.ok(scheduledItems(list,auto).error);
  assert.equal(scheduledItems(list,{id:'one',...scheduleSelection(list,'single',d.id)}).rows[0].end,'hold');
});
