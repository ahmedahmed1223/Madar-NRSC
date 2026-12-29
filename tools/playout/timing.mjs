import { length, playable } from './model.mjs';

// The engine owns transitions. A selected row is not a promise to play it:
// the first hand-off must have an actual prepared, automatic cue.
function forecast(lists, stage, selected, now) {
  if (stage.state === 'paused') return { mode:'paused' };
  if (stage.state !== 'playing' || stage.taking || !Number.isFinite(stage.position)) return { mode:'manual' };
  const current = lists.find(list => list.rows.some(row => row.id === stage.currentId))
    ?.rows.find(row => row.id === stage.currentId);
  if (!current || !Number.isFinite(current.outSec)) return { mode:'manual' };
  if (current.end === 'loop' && !stage.scheduledTail) return { mode:'loop' };
  let at = now + Math.round(Math.max(0, current.outSec - stage.position) * 1000);
  const finish = { mode:'finish', at, id:current.id };
  if (!selected || selected === current.id || !stage.autoTake || stage.cueState !== 'ready') return finish;
  for (const list of lists) {
    const start = list.rows.findIndex(row => row.id === stage.cueId);
    if (start < 0) continue;
    for (let i = start; i < list.rows.length; i++) {
      const row = list.rows[i];
      if (row.disabled) {
        if (i === start) break;
        continue;
      }
      if (!playable(row)) break;
      if (row.id === selected) return { mode:'start', at, id:selected };
      // A frozen schedule may end earlier than the editable playlist.
      if (stage.scheduledTail || row.end !== 'next') break;
      at += Math.round(length(row) * 1000);
    }
    break;
  }
  return finish;
}

export function playTiming({ state, stage, plan, selected, now }) {
  const estimate = forecast(state.lists, stage, selected, now);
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
