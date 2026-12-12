import { expect, it } from 'vitest';
import { resolveTaskOutput, stampTaskTimeline, taskEventLabel, taskTimeline } from '../../src/shared/taskTimeline';
import { stampTaskWorkflow } from '../../src/shared/taskWorkflow';
import type { EditorialTask } from '../../src/types';

const at = '2026-12-08T07:00:00.000Z';
const base: EditorialTask = { id: 'task-1', title: 'تحرير التقرير', status: 'TODO', priority: 'NORMAL' };
const actor = { id: 'worker', name: 'محرر المناوبة', now: at };
const apply = (before: EditorialTask | null, after: EditorialTask) =>
  stampTaskTimeline(before, stampTaskWorkflow(before, after, actor.id, at), actor);

it('orders accepted writes by server sequence when their timestamps tie', () => {
  const created = apply(null, base);
  const claimed = apply(created, { ...created, assigneeId: actor.id });
  const started = apply(claimed, { ...claimed, status: 'IN_PROGRESS' });
  const submitted = apply(started, { ...started, status: 'IN_REVIEW' });
  const approved = apply(submitted, { ...submitted, status: 'COMPLETED' });
  const reopened = apply(approved, { ...approved, status: 'IN_PROGRESS', historyReason: 'تعقيب من المحرر' });
  expect(taskTimeline(reopened).map(event => event.event))
    .toEqual(['reopened', 'approved', 'submitted', 'started', 'claimed', 'created']);
  expect(taskTimeline(reopened)[0].reason).toBe('تعقيب من المحرر');
  expect(taskTimeline(apply(reopened, reopened))).toEqual(taskTimeline(reopened));
});

it('does not manufacture timeline events from a legacy current state', () => {
  const legacy = { ...base, createdAt: at, creatorId: 'legacy', statusHistory: [{ status: 'COMPLETED', at, byId: 'old' }] } satisfies EditorialTask;
  expect(taskTimeline(base)).toEqual([]);
  expect(taskTimeline(legacy)).toHaveLength(1);
  expect(taskEventLabel(taskTimeline(legacy)[0])).toBe('مكتملة');
});

it('resolves only the same safe output incarnation still attached to this task', () => {
  const original = { id: 'output', kind: 'link', name: 'التقرير', url: 'https://example.test/first', addedAt: at } as const;
  const ref = { id: original.id, addedAt: at };
  expect(resolveTaskOutput([original], ref)).toBe(original);
  expect(resolveTaskOutput([{ ...original, addedAt: '2026-12-08T08:00:00Z' }], ref)).toBeUndefined();
  expect(resolveTaskOutput([{ ...original, url: 'javascript:invalid' }], ref)).toBeUndefined();
  expect(resolveTaskOutput([], ref)).toBeUndefined();
});

it('ignores reordered JSON object keys on a status change but records real attachment edits', () => {
  const file = { id: 'report', kind: 'link', name: 'تقرير', url: 'https://example.test/report', addedAt: at } as const;
  const submitted = apply(null, { ...base, status: 'IN_REVIEW', deliverables: [file] });
  const returned = apply(submitted, {
    ...submitted, status: 'IN_PROGRESS', historyReason: 'استكمال تصريح المصدر',
    deliverables: [{ name: file.name, url: file.url, kind: file.kind, addedAt: at, id: file.id }],
  });
  expect(taskTimeline(returned)[0].reason).toBe('استكمال تصريح المصدر');
  expect(returned.editHistory).toEqual(submitted.editHistory);
  const renamed = apply(returned, { ...returned, deliverables: [{ ...file, name: 'التقرير المحدّث' }] });
  expect(renamed.editHistory?.at(-1)?.fields).toEqual(['deliverables']);
});
