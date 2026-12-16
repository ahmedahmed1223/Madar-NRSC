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
  expect(reviewMontage(base, local, remote, {})).toMatchObject({ resolved: false, conflicts: ['title', 'cut:id:A'] });
  expect(reviewMontage(base, local, remote, { title: 'local' })?.resolved).toBe(false);
  expect(reviewMontage(base, local, remote, { title: 'local', 'cut:id:A': 'latest' })).toMatchObject({
    resolved: true, draft: { title: local.title, clips: remote.clips, shared: remote.shared },
  });
});

it('preserves cuts by material identity through a reorder and flags a competing deletion', () => {
  expect(reviewMontage(base, local, { ...latest, clips: latest.clips.slice(1) }, {})?.conflicts).toEqual(['clips']);
  const merged = reviewMontage(base, local, { ...latest, clips: [...latest.clips].reverse() }, {});
  expect(merged).toMatchObject({ resolved: true, draft: { clips: [{ id: 'B', startMs: 1000 }, { id: 'regenerated', endMs: 3000 }] } });
});

it('asks separately for competing orders and retains unrelated cuts', () => {
  const c = { ...base.clips[0], id: 'C', mediaId: 'id:C' };
  const original = { ...base, clips: [...base.clips, c] };
  const ours = { ...local, clips: [c, ...local.clips] };
  const theirs = { ...latest, clips: [...latest.clips].reverse().concat(c) };
  expect(reviewMontage(original, ours, theirs, {})?.conflicts).toEqual(['order']);
  expect(reviewMontage(original, ours, theirs, { order: 'local' })?.draft.clips).toMatchObject([
    { id: 'C' }, { id: 'regenerated', endMs: 3000 }, { id: 'B', startMs: 1000 },
  ]);
});

it('fails closed across projects, sources, revocation and ambiguous duplicate materials', () => {
  for (const remote of [{ ...latest, id: 'other' }, { ...latest, shared: { ...latest.shared, binding: 'b' } },
    { ...latest, shared: { ...latest.shared, editable: false } }, { ...latest, clips: [...latest.clips, latest.clips[0]] }]) {
    expect(reviewMontage(base, local, remote, {})).toBeUndefined();
  }
});
