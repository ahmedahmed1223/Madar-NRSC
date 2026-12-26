import { memo } from 'react';
import type { Track } from './transport';

// A bounded amplitude overview. Sample the decoded track only when its timing changes.
export const AudioWave = memo(function AudioWave({track,start,length,duration,loop}: {
  track:Track; start:number; length:number; duration:number; loop?:boolean;
}) {
  const samples = track.buffer.getChannelData(0);
  let path = '';
  for (let i = 0; i < 300; i++) {
    let peak = 0;
    for (let j = 0; j < 48; j++) {
      const offset = (i + j/48) * duration/300 - start;
      if (offset < 0 || (!loop && offset >= length)) continue;
      const index = Math.floor((offset % length) / length * samples.length);
      peak = Math.max(peak,Math.abs(samples[index] || 0));
    }
    if (peak || (i*duration/300 >= start && (loop || i*duration/300 < start + length))) {
      const h = Math.max(1,Math.min(10,Math.round(peak * 10)));
      path += 'M'+i+' '+(10-h)+'v'+2*h;
    }
  }
  return <svg viewBox="0 0 300 20" preserveAspectRatio="none" aria-hidden="true" className="block h-5 w-full text-teal-600 dark:text-teal-300">
    <path d={path} stroke="currentColor" strokeWidth=".8"/>
  </svg>;
});
