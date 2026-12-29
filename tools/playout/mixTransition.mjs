// All durations are integer frames on the 25p programme clock.
const kinds = new Set(['cut','dissolve','dip']);
const frameCount = n => Number.isInteger(n) && n >= 1 && n <= 125;
export function transition(value) {
  if (!value || !kinds.has(value.kind) || !frameCount(value.frames) ||
      !(value.audio === 'link' || kinds.has(value.audio)) || !frameCount(value.audioFrames)) return null;
  return {kind:value.kind,frames:value.frames,audio:value.audio,audioFrames:value.audioFrames};
}
export const cut = Object.freeze({kind:'cut',frames:10,audio:'link',audioFrames:10});
export function durations(value) {
  const t = transition(value) || cut;
  const linked=t.audio==='link';
  const audio=linked?t.kind:t.audio;
  const videoMs=t.kind==='cut'?0:t.frames*40;
  const audioMs=audio==='cut'?0:linked?videoMs:t.audioFrames*40;
  return {video:t.kind,audio,videoMs,audioMs,totalMs:Math.max(videoMs,audioMs)};
}
// Each item can lend up to half its duration to each neighbouring transition.
// When the handles are insufficient do not silently shorten a selected effect.
export function overlap(prev, next) {
  if (!prev || !next?.transition) return 0;
  const ms=durations(next.transition).totalMs;
  return ms>0 && Math.min(prev.outSec-prev.inSec,next.outSec-next.inSec)*500+.001>=ms ? ms/1000 : 0;
}
export function weights(kind, progress) {
  const p=Math.min(1,Math.max(0,progress));
  if(kind==='cut')return [0,1];
  if(kind==='dip')return [Math.max(0,1-2*p),Math.max(0,2*p-1)];
  return [1-p,p];
}
export function ramp(param, time, kind, ms, incoming) {
  param.cancelScheduledValues(time);
  const end=incoming ? 1 : 0, start=1-end;
  if (!ms || kind==='cut') { param.setValueAtTime(end,time); return; }
  param.setValueAtTime(start,time);
  if (kind==='dip') param.linearRampToValueAtTime(0,time+ms/2000);
  param.linearRampToValueAtTime(end,time+ms/1000);
}
// Paint opaque images with source-over. Using 1-p on the bottom layer too
// would darken every dissolve. Dip alone goes through true black.
export function paintMix(ctx,kind,progress,from,to) {
  const [outgoing,incoming]=weights(kind,progress);
  ctx.save();
  try {
    if(outgoing>0){
      from();
      if (kind==='dip') {
        ctx.fillStyle='#000';
        ctx.globalAlpha=1-outgoing;
        ctx.fillRect(0,0,ctx.canvas.width,ctx.canvas.height);
      }
    } else if (incoming<1) {
      ctx.fillStyle='#000';
      ctx.fillRect(0,0,ctx.canvas.width,ctx.canvas.height);
    }
    if(incoming>0){ctx.globalAlpha=incoming;to();}
  } finally {ctx.restore();}
}
