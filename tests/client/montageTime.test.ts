import { describe, expect, it } from 'vitest';
import { locateMontageFrame, montageSegments, montageTimecode } from '../../src/components/media/montageTime';
import type { MediaProjectClip } from '../../src/shared/mediaProjects';

const clip = (id: string, startMs: number, endMs: number): MediaProjectClip => ({
  id, source: 'library', mediaId: id, startMs, endMs,
});

describe('montage timeline', () => {
  it('translates a sequence position into the correct trimmed source, skipping an empty range', () => {
    const segments = montageSegments([clip('first', 400, 1400), clip('empty', 800, 800), clip('second', 2000, 4500)]);
    expect(locateMontageFrame(segments, 0)).toEqual({ id: 'first', sourceMs: 400 });
    expect(locateMontageFrame(segments, 1000)).toEqual({ id: 'second', sourceMs: 2000 });
    expect(locateMontageFrame(segments, 3500)).toEqual({ id: 'second', sourceMs: 4499 });
    expect(locateMontageFrame([], 100)).toBeUndefined();
  });

  it('preserves seconds and milliseconds in the timecode', () => {
    expect(montageTimecode(0)).toBe('0:00');
    expect(montageTimecode(1050)).toBe('0:01.05');
    expect(montageTimecode(63000)).toBe('1:03');
  });
});
