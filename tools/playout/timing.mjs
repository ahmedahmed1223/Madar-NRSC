import {overlap} from './mixTransition.mjs';
import { length, playable, scheduledItems, loopIndex } from './model.mjs';

const millis = seconds => Math.round(seconds * 1000);

// The engine may trim one TAKE or extend a still beyond its saved duration.
// Only the current occurrence uses these marks. A replay, the next loop pass
// and a pinned schedule must all keep their original clips.
function liveWindow(row, stage, now) {
  const {currentIn:inSec=row.inSec, currentOut:outSec=row.outSec}=stage;
  const override = Number.isFinite(inSec) && Number.isFinite(outSec) && inSec >= 0 && outSec > inSec &&
    (inSec !== row.inSec || outSec !== row.outSec);
  const item = override ? {...row,inSec,outSec,duration:Math.max(row.duration,outSec)} : row;
  const position = Math.max(item.inSec,Math.min(item.outSec,stage.position));
  const at = now + millis(item.outSec-position);
  // Anchor on the same rounded OUT for the desk clock and rundown timing.
  return {item,at,start:at-millis(length(item))};
}

// The scheduler publishes pending IDs, not the linked media. Resolve the exact
// snapshot with the same pin, disabled-row and trim checks used when arming.
function scheduledRun(state, event) {
  const saved = state.events?.find(entry => entry.id === event.id) || event;
  if (event.listId && event.listId !== saved.listId) return;
  const list = state.lists.find(entry => entry.id === saved.listId);
  const selection = scheduledItems(list,saved);
  if (selection.rows) return { list, clips:selection.rows };
}

// One clock reading for every row. Times are epoch milliseconds. Only an
// explicit previewId asks "what if I TAKE now?" on a stopped, unarmed desk.
export function rundownTiming({state,stage={},plan,now,list,previewId}) {
  const rows = new Map();
  let last, finish;
  for (const item of list.rows) {
    rows.set(item.id,{mode:item.disabled ? 'skipped' : playable(item) ? 'manual' : 'gap'});
    if (!item.disabled) last = item.id;
  }
  if (!Number.isFinite(now) || stage.taking || !['idle','held','paused','playing'].includes(stage.state))
    return {rows};

  const locate = id => {
    if (!id) return;
    for (const source of state.lists) {
      const index = source.rows.findIndex(item => item.id === id);
      if (index >= 0) return {source,index,item:source.rows[index]};
    }
  };
  const visible = source => source === list || (source.id != null && source.id === list.id);
  const events = plan?.armed ? (plan.events || []).filter(e => Number.isSafeInteger(e.at) && e.at > now)
    .sort((a,b)=>a.at-b.at) : [];
  let cutoff = events.find(event => event.policy === 'cut')?.at ?? Infinity;
  let busyUntil = stage.cueState === 'loading' || (stage.cueState === 'ready' && !stage.cueAuto)
    ? Infinity : now;

  // A cut from another list also interrupts the active rundown. Never invent
  // the end of a loop, or project an end past an earlier armed cut.
  function trace(source, clips, index, start, mode, firstEnd, frozen = false) {
    if (visible(source)) finish = undefined;
    // A pinned single/range schedule is deliberately played once. A playlist
    // can include loops, but the clock must never expand an unbounded run.
    const loops=clips===source.rows || (frozen && clips.some(r=>r.range)) ? loopIndex(source) : new Map();
    if (!loops) return;
    const livePass=mode==='auto' ? stage.cueRange : undefined;
    const anchor = start;
    let elapsed = 0, previous;
    for (let i=index; i<clips.length && start<cutoff; i++) {
      const clip = clips[i];
      if (clip.disabled) {
        if (i === index) return;
        continue;
      }
      if (!frozen && !playable(clip)) return;
      const shared=overlap(previous,clip);
      elapsed-=shared;
      start-=millis(shared);
      previous=clip;
      const mark=loops.get(clip.id);
      const final=mark && mark.index===mark.loop.rowIds.length-1;
      if (mark && (!mark.index || i===index)) {
        if (i===index && mark.index && livePass?.id!==mark.loop.id) return;
        if (!source.rows.slice(mark.first,mark.first+mark.loop.rowIds.length).every(playable)) return;
      }
      const rule = mark ? (final ? mark.loop.after : 'next') :
        i === index && firstEnd ? firstEnd : clip.end;
      // Round only the accumulated duration. Rounding each 29.97 fps cut
      // individually drifts by whole seconds over a long running order.
      elapsed += length(clip);
      const natural = rule === 'loop' ? Infinity : anchor + millis(elapsed);
      const end = Math.min(cutoff,natural);
      busyUntil = end;
      if (visible(source)) {
        const entry = {mode:rule === 'loop' ? 'loop' : mode,start};
        if (Number.isFinite(end)) entry.end = end;
        // Preserve the currently playing occurrence if a row is scheduled again.
        const old = rows.get(clip.id);
        if (old?.mode === 'manual' && old.start === undefined) rows.set(clip.id,entry);
        if (clip.id === last && natural <= cutoff && Number.isFinite(natural)) finish = natural;
      }
      // A cut exactly on a pass boundary can still pre-empt further passes.
      if (final && natural<=cutoff) {
        const {loop,first}=mark;
        const pass=livePass?.id===loop.id ? livePass.pass : 1;
        const exiting=[stage.currentRange,livePass].some(r=>r?.id===loop.id && r.exiting);
        const extra=exiting ? 0 : loop.count ? Math.max(0,loop.count-pass) : Infinity;
        const period=source.rows.slice(first,first+loop.rowIds.length)
          .reduce((n,item,j,rows)=>n+length(item)-overlap(rows[j-1] || rows.at(-1),item),0);
        elapsed+=period*extra;
        const until=anchor+millis(elapsed);
        busyUntil=Math.min(until,cutoff);
        if (visible(source) && clip.id===last)
          finish=Number.isFinite(until) && until<=cutoff ? until : undefined;
      }
      if (rule !== 'next' || busyUntil >= cutoff) return;
      start = busyUntil;
      mode = 'auto';
    }
  }

  const current = locate(stage.currentId);
  if (stage.state === 'paused') {
    if (current && visible(current.source)) rows.set(current.item.id,{mode:'paused'});
    busyUntil = Infinity;
  } else if (stage.state === 'playing') {
    busyUntil = Infinity;
    if (current && Number.isFinite(stage.position)) {
      const {source} = current;
      const {item,start} = liveWindow(current.item,stage,now);
      const rule = stage.currentEnd || (stage.scheduledTail ? 'hold' : item.end);
      trace(source,[item],0,start,'live',rule);
      if (stage.currentRange && !stage.currentRange.exiting && stage.currentRange.count!==stage.currentRange.pass)
        finish=undefined;
      const cue = locate(stage.cueId);
      if (rule !== 'loop' && stage.autoTake && stage.cueState === 'ready' && cue && busyUntil < cutoff) {
        busyUntil=Math.max(now,busyUntil-millis(overlap(item,cue.item)));
        if (stage.scheduledTail) {
          // The scheduler can disarm immediately after dispatch. Never extend
          // its frozen range using the operator's editable playlist.
          const run = stage.scheduledId && scheduledRun(state,{id:stage.scheduledId});
          const next = run ? run.clips.findIndex(r=>r.id===item.id)+1 : -1;
          if (next > 0 && run.clips[next]?.id === stage.cueId)
            trace(run.list,run.clips,next,busyUntil,'auto',stage.cueEnd,true);
          else trace(cue.source,[cue.item],0,busyUntil,'auto',stage.cueEnd);
        } else trace(cue.source,cue.source.rows,cue.index,busyUntil,'auto',stage.cueEnd);
      } else if (stage.cueState === 'loading' || (stage.cueState === 'ready' && !stage.cueAuto)) {
        busyUntil = Infinity;
      }
    }
  } else if (stage.state==='idle' && !plan?.armed && previewId) {
    const index = list.rows.findIndex(r=>r.id===previewId);
    if (index >= 0) trace(list,list.rows,index,now,'manual');
  }

  for (let i=0;i<events.length;i++) {
    const event = events[i];
    if (event.policy !== 'cut' && event.at < busyUntil) continue;
    const run = scheduledRun(state,event);
    if (!run) continue;
    cutoff = events.slice(i+1).find(e=>e.policy==='cut')?.at ?? Infinity;
    trace(run.list,run.clips,0,event.at,'scheduled',undefined,true);
  }
  return finish === undefined ? {rows} : {rows,finish};
}

// The engine owns transitions. A selected row is not a promise to play it:
// the first hand-off must have an actual prepared, automatic cue.
function forecast(state, stage, selected, now) {
  if (stage.state === 'paused') return { mode:'paused' };
  if (stage.state !== 'playing' || stage.taking || !Number.isFinite(stage.position)) return { mode:'manual' };
  const current = state.lists.find(list => list.rows.some(row => row.id === stage.currentId))
    ?.rows.find(row => row.id === stage.currentId);
  if (!current || !Number.isFinite(current.outSec)) return { mode:'manual' };
  if ((stage.currentEnd || (!stage.scheduledTail && current.end)) === 'loop') return { mode:'loop' };
  const {at} = liveWindow(current,stage,now);
  const finish = { mode:'finish', at, id:current.id };
  if (!selected || selected === current.id || !stage.autoTake || stage.cueState !== 'ready') return finish;
  const list = state.lists.find(source => source.rows.some(row => row.id === stage.cueId));
  const target = list && rundownTiming({state,stage,now,list}).rows.get(selected);
  if (target?.start !== undefined) return {mode:'start',at:target.start,id:selected};
  return finish;
}

export function playTiming({ state, stage, plan, selected, now }) {
  const estimate = forecast(state, stage, selected, now);
  if (!plan?.armed) return estimate;
  // Only pending scheduler events count. Saved events may be disarmed, spent
  // or missed while asleep. A protected event can still be skipped as busy.
  for (const event of plan.events) {
    if (event.at <= now) continue;
    const id = state.events?.find(entry => entry.id === event.id)?.rowId;
    const cut = event.policy === 'cut';
    if (id && id === selected && (estimate.mode !== 'start' || event.at <= estimate.at)) {
      return { mode:cut ? 'scheduled' : 'protect', at:event.at, id };
    }
    if (cut && event.at <= estimate.at) return { mode:'cut', at:event.at, id };
  }
  return estimate;
}

export function clockTime(at, now) {
  const date = new Date(at);
  const time = date.toTimeString().slice(0, 8);
  if (date.toDateString() === new Date(now).toDateString()) return time;
  const pad = n => String(n).padStart(2, '0');
  return pad(date.getDate()) + '/' + pad(date.getMonth()+1) + ' ' + time;
}
