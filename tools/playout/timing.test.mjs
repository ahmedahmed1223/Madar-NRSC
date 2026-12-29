import assert from 'node:assert/strict';
import test from 'node:test';
import { playTiming, clockTime } from './timing.mjs';

const now = new Date(2026, 10, 20, 23, 59, 40).getTime();
const item = (id, change) => ({ id, src:id, duration:30, inSec:5, outSec:15, end:'next', ...change });
const stage = { state:'playing', currentId:'a', position:10, cueId:'b', cueState:'ready', autoTake:true };
const rows = [item('a'), item('b'), item('c')];
const state = { lists:[{id:'L', rows}], events:[] };
const timing = (change = {}) => playTiming({ state, stage, selected:'c', now, ...change });
const finish = { mode:'finish', at:now + 5000, id:'a' };
const listWith = (...items) => ({ lists:[{id:'L',rows:items}], events:[] });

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
