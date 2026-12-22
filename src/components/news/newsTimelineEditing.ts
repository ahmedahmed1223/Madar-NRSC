import type { NewsMediaCue } from '../../shared/newsMediaTimeline';

export const clipEnd = (cue: NewsMediaCue) => cue.startMs + cue.durationMs;
export const mediaTrack = (cue: NewsMediaCue) => (cue.kind === 'audio' ? 'صوت ' : 'صورة ') + ((cue.layer ?? 0) + 1);
export const movingSource = (cue: NewsMediaCue) => cue.kind === 'video' || cue.kind === 'audio';

/** Keep both halves on their original track and preserve source-relative trims. */
export function splitCue(cues: NewsMediaCue[], target: NewsMediaCue, at: number, id: string) {
  const offset = at - target.startMs;
  if (offset <= 0 || offset >= target.durationMs) return cues;
  return cues.flatMap(cue => cue.id !== target.id ? [cue] : [
    { ...cue, durationMs: offset },
    { ...cue, id, startMs: at, durationMs: cue.durationMs - offset, inMs: movingSource(cue) ? cue.inMs + offset : 0 },
  ]);
}

export function trackConflict(cues: NewsMediaCue[]) {
  const ends = new Map<string, number>();
  for (const cue of [...cues].sort((a, b) => a.startMs - b.startMs)) {
    const track = mediaTrack(cue);
    if (cue.startMs < (ends.get(track) ?? 0)) return track;
    ends.set(track, clipEnd(cue));
  }
}
