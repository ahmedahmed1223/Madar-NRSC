import { expect, it } from 'vitest';
import { anchorIssue, scriptCues } from '../../src/shared/ografScript';
import type { OgrafInstance } from '../../src/shared/ografInstances';

it('aligns Arabic presenter cues by spoken words, excluding production notes', () => {
  const script = '<p>أهلاً بكم [صورة عامة]</p><p>ما الجديد؟ هنا التقرير.</p>';
  const lines = scriptCues(script, 120);
  expect(lines.map(cue => cue.text)).toEqual(['أهلاً بكم', 'ما الجديد؟', 'هنا التقرير.']);
  expect(lines.map(cue => cue.startMs)).toEqual([0, 1000, 2000]);
  expect(scriptCues(script, 0)).toEqual(scriptCues(script));
  const cue = { startMs: lines[1].startMs, scriptAnchor: lines[1].anchor } as OgrafInstance;
  expect(anchorIssue([cue], lines)).toBeNull();
  for (const changed of ['أهلاً بكم. ما الخبر؟', 'مرحباً. ما الجديد؟', '']) {
    const current = scriptCues(changed, 120);
    expect(anchorIssue([cue], current)).toMatch(/تغيّر/);
    expect(anchorIssue([{ ...cue, hidden: true }], current)).toBeNull();
  }
});
