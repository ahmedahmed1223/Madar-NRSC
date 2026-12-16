import { expect, it } from 'vitest';
import { reviewMontage, type MontageDraft } from '../../src/components/media/mediaProjectMerge';

const binding = 'a'.repeat(64);
const info = { binding, revision: 'v1', editable: true, description: 'نبذة' };
const base: MontageDraft = {
  id: 'shared', title: 'خبر', version: 0, shared: info,
  clips: ['A', 'B'].map(id => ({ source: 'archive', binding, id, mediaId: 'id:' + id, label: id, startMs: 0, endMs: 5000 })),
};
const local = { ...base, title: 'تقرير', clips: [{ ...base.clips[0], endMs: 3000 }, base.clips[1]] };
const latest = {
  ...base, shared: { ...info, revision: 'v2', description: 'وصف محدّث' },
  clips: [{ ...base.clips[0], id: 'regenerated' }, { ...base.clips[1], startMs: 1000 }],
};

it('combines independent edits on the latest revision without mutating either input', () => {
  const result = reviewMontage(base, local, latest, {});
  expect(result).toMatchObject({ resolved: true, conflicts: [], draft: {
    title: local.title, shared: latest.shared, clips: [{ id: 'regenerated', endMs: 3000 }, { startMs: 1000 }],
  } });
  expect(latest.clips[0].endMs).toBe(5000);
  expect(local.clips[1].startMs).toBe(0);
});

it('requires explicit selection for competing changes including opposite endpoints on one clip', () => {
  const remote = { ...latest, title: 'تغطية', clips: [{ ...latest.clips[0], startMs: 4000 }, latest.clips[1]] };
  expect(reviewMontage(base, local, remote, {})).toMatchObject({ resolved: false, conflicts: ['title', 'clips'] });
  expect(reviewMontage(base, local, remote, { title: 'local' })?.resolved).toBe(false);
  expect(reviewMontage(base, local, remote, { title: 'local', clips: 'latest' })).toMatchObject({
    resolved: true, draft: { title: local.title, clips: remote.clips, shared: remote.shared },
  });
});

it('does not silently resurrect removed clips or apply timings to reordered media', () => {
  for (const clips of [latest.clips.slice(1), [...latest.clips].reverse()]) {
    expect(reviewMontage(base, local, { ...latest, clips }, {})?.conflicts).toEqual(['clips']);
  }
});

it('fails closed across projects, sources, revocation and ambiguous duplicate materials', () => {
  for (const remote of [{ ...latest, id: 'other' }, { ...latest, shared: { ...latest.shared, binding: 'b' } },
    { ...latest, shared: { ...latest.shared, editable: false } }, { ...latest, clips: [...latest.clips, latest.clips[0]] }]) {
    expect(reviewMontage(base, local, remote, {})).toBeUndefined();
  }
});
