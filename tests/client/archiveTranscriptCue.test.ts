import { describe, expect, it } from 'vitest';
import { parseTranscriptCue, transcriptCuePath, transcriptTimecode } from '../../src/components/archive/archiveTranscriptCue';
import { parsePath, routeToPath } from '../../src/services/router';

describe('archive transcript addresses', () => {
  const binding = 'ac'.repeat(32);
  it('preserves material identity, zero and exact millisecond offsets after navigation', () => {
    const id = 'clip:hour-one.2';
    for (const startMs of [0, 1, 60_000, 3_723_456]) {
      const path = transcriptCuePath(binding, id, startMs);
      const { view, id: focusId } = parsePath(path);
      expect(view).toBe('media-archive');
      expect(parseTranscriptCue(focusId!)).toEqual({ id, startMs, binding });
      expect(routeToPath({ nav: 'media-archive', focusId })).toBe(path);
    }
    expect(transcriptTimecode(0)).toBe('00:00');
    expect(transcriptTimecode(1)).toBe('00:00.001');
    expect(transcriptTimecode(3_723_456)).toBe('01:02:03.456');
  });

  it('rejects invalid source identities, ambiguous material IDs and invalid offsets', () => {
    expect(parseTranscriptCue('cue:unknown:0:clip')).toBeUndefined();
    for (const suffix of ['0:', '0:..', '0:a/b', '0:clip?q=1', '-1:clip', '1.5:clip', '9007199254740992:clip']) {
      expect(parseTranscriptCue('cue:' + binding + ':' + suffix)).toBeUndefined();
    }
  });
});
