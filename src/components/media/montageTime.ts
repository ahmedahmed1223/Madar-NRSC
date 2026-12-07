import type { MediaProjectClip } from '../../shared/mediaProjects';

export const clipLength = (clip: MediaProjectClip) => Math.max(0, clip.endMs - clip.startMs);

export function montageTimecode(value: number) {
  const time = Math.max(0, Math.floor(value));
  const minutes = Math.floor(time / 60_000);
  const seconds = (time % 60_000 / 1000).toFixed(3).padStart(6, '0').replace(/\.?0+$/, '');
  return `${minutes}:${seconds}`;
}

export function montageSegments(clips: readonly MediaProjectClip[]) {
  let offset = 0;
  return clips.map(clip => {
    const start = offset;
    offset += clipLength(clip);
    return { clip, start, end: offset };
  });
}

export type MontageSegment = ReturnType<typeof montageSegments>[number];

export function locateMontageFrame(segments: readonly MontageSegment[], position: number) {
  const playable = segments.filter(segment => segment.end > segment.start);
  if (!playable.length) return undefined;
  const end = playable[playable.length - 1].end;
  const cursor = Math.max(0, Math.min(position, end - 1));
  const segment = playable.find(item => cursor < item.end);
  if (segment) return { id: segment.clip.id, sourceMs: segment.clip.startMs + cursor - segment.start };
}
