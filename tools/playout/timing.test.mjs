import assert from 'node:assert/strict';
import test from 'node:test';
import { playTiming, clockTime, rundownTiming } from './timing.mjs';
import { scheduleSelection } from './model.mjs';

const now = new Date(2026, 10, 20, 23, 59, 40).getTime();
const item = (id, change) => ({ id, src:id, duration:30, inSec:5, outSec:15, end:'next', ...change });
const stage = { state:'playing', currentId:'a', position:10, cueId:'b', cueState:'ready', autoTake:true };
const rows = [item('a'), item('b'), item('c')];
const state = { lists:[{id:'L', rows}], events:[] };
const timing = (change = {}) => playTiming({ state, stage, selected:'c', now, ...change });
const finish = { mode:'finish', at:now + 5000, id:'a' };
const listWith = (...items) => ({ lists:[{id:'L',rows:items}], events:[] });

test('range times include complete passes, exit and infinite wait without multiplying the playlist',()=>{
  const state=listWith(item('a',{end:'hold'}),item('b',{end:'hold'}),item('c'));
  const list=state.lists[0];
  const loop={id:'R',rowIds:['a','b'],count:3,after:'next'};
  list.loops=[loop];
  const preview=()=>rundownTiming({state,stage:{state:'idle'},list,now,previewId:'a'});
  assert.equal(preview().finish,now+70000);
  assert.equal(preview().rows.get('c').start,now+60000);
  const range={id:'R',pass:2,count:3,size:2};
  const running={state:'playing',position:10,currentId:'a',currentEnd:'next',cueId:'b',cueEnd:'next',cueState:'ready',autoTake:true,
    currentRange:{...range,index:0},cueRange:{...range,index:1}};
  const liveClock=()=>rundownTiming({state,stage:running,list,now});
  assert.equal(liveClock().finish,now+45000);
  running.currentRange.exiting=true;
  assert.equal(liveClock().finish,now+25000);
  loop.count=0;
  assert.equal(preview().finish,undefined);
  assert.equal(preview().rows.get('c').start,undefined);
  loop.count=999;
  assert.equal(preview().finish,now+19990000);
  loop.after='hold';
  assert.equal(preview().finish,undefined);
  list.rows.pop();
  assert.equal(preview().finish,now+19980000);
});

test('estimates use absolute engine position and trimmed marks, skipping disabled rows', () => {
  assert.deepEqual(timing(), { mode:'start', at:now + 15000, id:'c' });
  assert.deepEqual(timing({selected:'a'}), finish);
  const state = listWith(item('a'), item('b',{inSec:9}), item('x',{disabled:true,missing:true}), item('c'));
  assert.deepEqual(timing({state}), { mode:'start', at:now + 11000, id:'c' });
  assert.deepEqual(timing({state,selected:'x'}), finish);
});

test('never extrapolates beyond a missing source, hold, loop, manual cue or frozen scheduled tail', () => {
  for (const change of [{end:'hold'}, {end:'loop'}, {end:'cue'}, {missing:true}, {error:'decode'}]) {
    assert.deepEqual(timing({state:listWith(item('a'),item('b',change),item('c'))}), finish);
  }
  for (const change of [{autoTake:false}, {cueState:'loading'}, {cueState:'error'}, {scheduledTail:true}]) {
    assert.deepEqual(timing({stage:{...stage,...change}}), finish);
  }
  assert.deepEqual(timing({stage:{...stage,scheduledTail:true},selected:'b'}), {mode:'start',at:now+5000,id:'b'});
});

test('a ready AUTO cue supersedes a hold even across lists, but a loop has no finish', () => {
  const state = {lists:[{rows:[item('a',{end:'hold'})]},{rows:[item('b'),item('c')]}]};
  assert.deepEqual(timing({state}), {mode:'start',at:now+15000,id:'c'});
  state.lists[0].rows[0].end = 'loop';
  assert.deepEqual(timing({state}), { mode:'loop' });
});

test('manual, paused, switching and offline states do not invent a wall time', () => {
  assert.deepEqual(timing({stage:{...stage,state:'paused'}}),{mode:'paused'});
  for (const change of [{state:'idle'}, {state:'held'}, {state:'offline'}, {taking:true}, {position:NaN}]) {
    assert.deepEqual(timing({stage:{...stage,...change}}), {mode:'manual'});
  }
});

test('an armed event is a scheduled time, a protected event is conditional, and an earlier cut interrupts forecasts', () => {
  const event = {id:'slot', listId:'L', rowId:'c', at:now+12000, policy:'protect'};
  const state = {lists:[{id:'L',rows}], events:[event]};
  const plan = {armed:true,events:[{id:event.id,listId:'L',at:event.at,policy:event.policy}]};
  assert.deepEqual(timing({state,plan}), {mode:'protect',at:event.at,id:'c'});
  plan.events[0].policy = 'cut';
  assert.deepEqual(timing({state,plan}), {mode:'scheduled',at:event.at,id:'c'});
  assert.deepEqual(timing({state,plan,selected:'a'}), finish);
  plan.events[0].at = now + 2000;
  assert.deepEqual(timing({state,plan,selected:'a'}), {mode:'cut',at:now+2000,id:'c'});
  for (const inactive of [{...plan,armed:false}, {...plan,events:[]}, {...plan,events:[{...event,at:now-1}]}]) {
    assert.deepEqual(timing({state,plan:inactive}), timing());
  }
});

test('a new system date is explicit at midnight', () => {
  assert.equal(clockTime(now,now), '23:59:40');
  assert.equal(clockTime(now+25000,now), '21/11 00:00:05');
});

const rundown = (change={}) => rundownTiming({state,stage,now,list:(change.state||state).lists[0],...change});
const scheduled = (list, start, end, at, policy='cut') => ({
  ...scheduleSelection(list,start===end?'single':'range',start,end), id:'event-'+start, at, policy,
});
const armed = (...events) => ({armed:true,events:events.map(({id,listId,at,policy})=>({id,listId,at,policy}))});

test('live trim adjusts the current IN, OUT, AUTO start and finish without changing the saved playlist',()=>{
  const snapshot=structuredClone(state);
  const live={...stage,currentIn:8,currentOut:12};
  const result=rundown({stage:live});
  assert.deepEqual(result.rows.get('a'),{mode:'live',start:now-2000,end:now+2000});
  assert.equal(result.rows.get('b').start,now+2000);
  assert.equal(result.finish,now+22000);
  assert.deepEqual(timing({stage:live,selected:'a'}),{mode:'finish',id:'a',at:now+2000});
  assert.deepEqual(timing({stage:live}),{mode:'start',id:'c',at:now+12000});
  assert.equal(timing({stage:{...live,autoTake:false}}).at,now+2000);
  assert.deepEqual(state,snapshot);
  assert.equal(rundown().finish,now+25000);
  for (const invalid of [{currentIn:12,currentOut:12},{currentIn:-1,currentOut:13},{currentIn:7,currentOut:Infinity}]) {
    assert.deepEqual(timing({stage:{...stage,...invalid},selected:'a'}),finish);
  }
});

test('live trim extending an image applies once, even across another pass of the same saved range',()=>{
  const state=listWith(item('a',{kind:'image',duration:10,inSec:0,outSec:10}),item('b'),item('c'));
  const list=state.lists[0], range={id:'R',pass:1,count:2,size:2};
  list.loops=[{id:'R',rowIds:['a','b'],count:2,after:'next'}];
  const live={...stage,position:4,currentIn:0,currentOut:17,currentEnd:'next',
    currentRange:{...range,index:0},cueRange:{...range,index:1}};
  const result=rundown({state,stage:live});
  assert.deepEqual(result.rows.get('a'),{mode:'live',start:now-4000,end:now+13000});
  assert.equal(result.rows.get('c').start,now+43000);
  assert.equal(timing({state,stage:live}).at,now+43000);
  assert.equal(result.finish,now+53000);
  assert.deepEqual([list.rows[0].duration,list.rows[0].outSec],[10,10]);
  assert.equal(rundown({state,stage:{state:'idle'},previewId:'a'}).finish,now+50000);
});

test('live trim respects armed cuts, pinned marks and the actual remaining time at a protected event',()=>{
  const state=listWith(item('a'),item('b'),item('c'));
  const list=state.lists[0], event=scheduled(list,'c','c',now+7000);
  state.events.push(event);
  const live={...stage,currentIn:2,currentOut:21,cueAuto:true};
  const plan=armed(event);
  const result=rundown({state,stage:live,plan});
  assert.equal(result.rows.get('a').end,event.at);
  assert.deepEqual(result.rows.get('b'),{mode:'manual'});
  assert.equal(result.finish,event.at+10000);
  assert.deepEqual(timing({state,stage:live,plan,selected:'a'}),{mode:'cut',at:event.at,id:'c'});
  const protectedPlan=armed({...event,policy:'protect'});
  const waiting=rundown({state,stage:{...live,autoTake:false},plan:protectedPlan});
  assert.deepEqual(waiting.rows.get('c'),{mode:'manual'});
  const ready=rundown({state,stage:{...live,autoTake:false,currentOut:12},plan:protectedPlan});
  assert.equal(ready.rows.get('c').start,event.at);
  const pin=scheduled(list,'a','b',now+20000);
  state.events.push(pin);
  const frozen=rundown({state,stage:{...live,scheduledTail:true,scheduledId:pin.id,currentEnd:'next'}});
  assert.equal(frozen.rows.get('b').start,now+11000);
  assert.deepEqual(frozen.rows.get('c'),{mode:'manual'});
  assert.deepEqual(pin.cuts,[['a',5,15],['b',5,15]]);
});

test('live trim never predicts an automatic transition while paused or holding the last frame',()=>{
  for (const mode of ['paused','held']) {
    const live={...stage,state:mode,currentIn:8,currentOut:12,position:mode==='held'?12:10};
    const result=rundown({stage:live,previewId:'a'});
    assert.equal(result.finish,undefined);
    assert.deepEqual(result.rows.get('b'),{mode:'manual'});
    assert.deepEqual(timing({stage:live}),{mode:mode==='held'?'manual':'paused'});
  }
});

test('rundown: no imaginary TAKE, explicitly preview from a selected starting row, show midnight',()=>{
  const stage={state:'idle'};
  const stopped=rundown({stage});
  assert.deepEqual(stopped.rows.get('a'),{mode:'manual'});
  assert.equal(stopped.finish,undefined);
  const preview=rundown({stage,previewId:'b'});
  assert.deepEqual(preview.rows.get('a'),{mode:'manual'});
  assert.deepEqual(preview.rows.get('b'),{mode:'manual',start:now,end:now+10000});
  assert.deepEqual(preview.rows.get('c'),{mode:'auto',start:now+10000,end:now+20000});
  assert.equal(clockTime(preview.finish,now),'21/11 00:00:00');
});

test('rundown: actual AUTO cue wins over list order, catches trimmed marks and disabled items',()=>{
  const state=listWith(item('a',{end:'hold'}),item('b'),item('x',{disabled:true}),item('c',{inSec:11}),item('z',{disabled:true}));
  const result=rundown({state});
  assert.deepEqual(result.rows.get('a'),{mode:'live',start:now-5000,end:now+5000});
  assert.deepEqual(result.rows.get('x'),{mode:'skipped'});
  assert.deepEqual(result.rows.get('c'),{mode:'auto',start:now+15000,end:now+19000});
  assert.equal(result.finish,now+19000);
  const override=rundown({state,stage:{...stage,cueId:'c'}});
  assert.deepEqual(override.rows.get('b'),{mode:'manual'});
  assert.equal(override.finish,now+9000);
});

test('rundown: pause, missing, manual TAKE, LOOP, loading and unknown break predictions',()=>{
  for(const change of [{state:'paused'},{state:'held'},{taking:true},{autoTake:false},{cueState:'loading'},{position:NaN},{state:'offline'}]){
    const result=rundown({stage:{...stage,...change},previewId:change.state==='held'?undefined:'a'});
    assert.equal(result.finish,undefined);
    assert.deepEqual(result.rows.get('c'),{mode:'manual'});
    if(change.state==='paused')assert.deepEqual(result.rows.get('a'),{mode:'paused'});
  }
  for(const change of [{end:'hold'},{end:'loop'},{end:'cue'},{missing:true}]){
    const result=rundown({state:listWith(item('a'),item('b',change),item('c'))});
    assert.equal(result.finish,undefined);
    assert.deepEqual(result.rows.get('c'),{mode:'manual'});
    if(change.end==='loop')assert.deepEqual(result.rows.get('b'),{mode:'loop',start:now+5000});
    if(change.missing)assert.deepEqual(result.rows.get('b'),{mode:'gap'});
  }
});

test('rundown: explicit groups override holds, skip disabled items and never extend into the editable tail',()=>{
  const state=listWith(item('a',{end:'loop'}),item('x',{disabled:true}),item('b',{end:'hold'}),item('c'),item('d'));
  const group=scheduled(state.lists[0],'a','c',now+20000);
  state.events.push(group);
  const forecast=rundown({state,stage:{state:'idle'},plan:armed(group),previewId:'d'});
  assert.deepEqual(forecast.rows.get('a'),{mode:'scheduled',start:group.at,end:group.at+10000});
  assert.equal(forecast.rows.get('c').start,group.at+20000);
  assert.deepEqual(forecast.rows.get('d'),{mode:'manual'});
  assert.equal(forecast.finish,undefined);
  const live={...stage,scheduledTail:true,scheduledId:group.id,currentEnd:'next',cueEnd:'next'};
  const running=rundown({state,stage:live});
  assert.equal(running.rows.get('a').mode,'live');
  assert.equal(running.rows.get('c').end,now+25000);
  assert.deepEqual(timing({state,stage:live}),{mode:'start',at:now+15000,id:'c'});
  assert.deepEqual(running.rows.get('d'),{mode:'manual'});
  state.lists[0].rows[2].outSec--;
  assert.equal(rundown({state,stage:live}).rows.get('c').start,undefined);
});

test('rundown: cut truncates an estimate, protect cannot interrupt a busy operator and disarmed events stay inert',()=>{
  const event=scheduled(state.lists[0],'c','c',now+3000);
  const saved={...state,events:[event]};
  const result=rundown({state:saved,plan:armed(event)});
  assert.equal(result.rows.get('a').end,event.at);
  assert.deepEqual(result.rows.get('b'),{mode:'manual'});
  assert.equal(result.rows.get('c').mode,'scheduled');
  assert.equal(result.finish,event.at+10000);
  const protect={...event,policy:'protect'};
  assert.deepEqual(rundown({state:saved,plan:armed(protect)}),rundown());
  assert.deepEqual(rundown({state:saved,plan:{...armed(event),armed:false}}),rundown());
  const other={id:'X',rows:[item('z')]};
  const cut=scheduled(other,'z','z',now+3000);
  const interrupted=rundown({state:{lists:[state.lists[0],other],events:[cut]},plan:armed(cut)});
  assert.equal(interrupted.rows.get('a').end,cut.at);
  assert.deepEqual(interrupted.rows.get('b'),{mode:'manual'});
  assert.equal(interrupted.finish,undefined);
});

test('rundown: the running clock follows cross-list CUE and does not accumulate per-frame rounding',()=>{
  const source = {id:'news',rows:[item('a')]};
  const list = {id:'reports',rows:Array.from({length:3000},(_,i)=>
    item('x'+i,{inSec:0,outSec:1001/30000}))};
  const state = {lists:[source,list],events:[]};
  const forecast = rundown({list,state,stage:{...stage,cueId:'x0'}});
  assert.equal(forecast.rows.get('x0').start,now+5000);
  assert.equal(forecast.finish,now+105100);
  assert.equal(forecast.rows.size,list.rows.length);
});

test('rundown: a protected event can start on an idle desk but does not override a manual cue',()=>{
  const event = scheduled(state.lists[0],'c','c',now+5000,'protect');
  const options = {state:{...state,events:[event]},stage:{state:'idle'},plan:armed(event)};
  const open = rundown(options);
  assert.deepEqual(open.rows.get('c'),{mode:'scheduled',start:event.at,end:event.at+10000});
  assert.equal(open.finish,event.at+10000);
  const busy=rundown({...options,stage:{state:'idle',cueState:'ready',cueId:'a',cueAuto:false}});
  assert.equal(busy.finish,undefined);
  assert.deepEqual(busy.rows.get('c'),{mode:'manual'});
});

test('a cut exactly on a range pass boundary only counts as the end of the list on its final pass',()=>{
  const list={id:'news',rows:[item('a'),item('b')],loops:[{id:'R',rowIds:['a','b'],count:0,after:'next'}]};
  const other={id:'other',rows:[item('z')]};
  const range={id:'R',pass:1,size:2};
  for (const count of [0,3,1]) {
    list.loops[0].count=count;
    const live={...stage,currentEnd:'next',cueEnd:'next',cueAuto:true,
      currentRange:{...range,index:0,count},cueRange:{...range,index:1,count}};
    for (const offset of [14999,15000,15001]) {
      const cut=scheduled(other,'z','z',now+offset);
      const state={lists:[list,other],events:[cut]};
      const result=rundown({list,state,stage:live,plan:armed(cut)});
      assert.equal(result.finish,count===1 && offset>=15000 ? now+15000 : undefined,'count='+count+' cut='+offset);
    }
  }
});
