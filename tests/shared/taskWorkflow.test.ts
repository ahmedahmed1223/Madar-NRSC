import { describe, expect, it } from 'vitest';
import { stampTaskWorkflow, taskOverdueLabel, taskOverdueMs, taskTiming, taskTransitionError, taskWorkflowError, taskWorkflowOptions } from '../../src/shared/taskWorkflow';
import type { EditorialTask } from '../../src/types';

const initial: EditorialTask = { id: 'task-duration', title: 'إعداد التقرير', priority: 'NORMAL', status: 'TODO' };
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 21, 12, minutes)).toISOString();

describe('task execution workflow', () => {
  it('pauses active work while blocked or awaiting review and accumulates earlier work after reopening', () => {
    const active = stampTaskWorkflow(initial, { ...initial, status: 'IN_PROGRESS' }, 'reporter', at(0));
    const blocked = stampTaskWorkflow(active, { ...active, status: 'BLOCKED', blockedReason: 'المقطع لم يصل' }, 'reporter', at(12));
    expect(taskTiming(blocked, Date.parse(at(20)))).toEqual({ activeSeconds: 720, elapsedSeconds: 1200 });
    const resumed = stampTaskWorkflow(blocked, { ...blocked, status: 'IN_PROGRESS' }, 'reporter', at(20));
    const review = stampTaskWorkflow(resumed, { ...resumed, status: 'IN_REVIEW' }, 'reporter', at(35));
    const completed = stampTaskWorkflow(review, { ...review, status: 'COMPLETED' }, 'editor', at(45));
    expect(taskTiming(completed, Date.parse(at(60)))).toEqual({ activeSeconds: 1620, elapsedSeconds: 2700 });
    const reopened = stampTaskWorkflow(completed, { ...completed, status: 'IN_PROGRESS' }, 'editor', at(60));
    expect(taskTiming(reopened, Date.parse(at(62))).activeSeconds).toBe(1740);
    expect(reopened.statusHistory?.find((entry) => entry.status === 'BLOCKED')?.reason).toBe('المقطع لم يصل');
  });

  it('keeps legacy tasks readable and enforces optional workflow gates', () => {
    const legacy: EditorialTask = { ...initial, status: 'DONE', completedAt: at(45) };
    expect(taskTiming(legacy, Date.parse(at(60)))).toEqual({ activeSeconds: 0, elapsedSeconds: null });
    expect(taskWorkflowOptions('IN_PROGRESS', { requireReview: true }, true)).not.toContain('COMPLETED');
    expect(taskWorkflowOptions('IN_REVIEW', { requireReview: true }, true)).toContain('COMPLETED');
    expect(taskWorkflowOptions('DONE', { reopenManagersOnly: true }, false)).toEqual([]);
    expect(taskTransitionError(initial, { ...initial, status: 'BLOCKED' }, { requireBlockedReason: true }, false)).toBeTruthy();
    expect(taskTransitionError(initial, { ...initial, status: 'CANCELLED' }, {}, false)).toBeTruthy();
  });

  it('validates extended TaskWorkflowRules and enforces checklist and deliverable completion gates', () => {
    expect(taskWorkflowError({
      requireReview: true,
      requireBlockedReason: true,
      reopenManagersOnly: false,
      requireChecklistComplete: true,
      requireDeliverableOrNote: true,
      allowSelfClaim: true,
      allowAssigneeCreateOwn: true,
    })).toBeNull();
    expect(taskWorkflowError({ unknownRule: true })).toBeTruthy();

    const withChecklist: EditorialTask = {
      ...initial,
      status: 'IN_PROGRESS',
      checklist: [
        { id: 'c1', text: 'التحقق من الصوت', done: true },
        { id: 'c2', text: 'التصدير النهائي', done: false },
      ],
    };
    expect(taskTransitionError(withChecklist, { ...withChecklist, status: 'IN_REVIEW' }, { requireChecklistComplete: true }, false)).toContain('قائمة التحقق');
    expect(taskTransitionError(withChecklist, { ...withChecklist, status: 'COMPLETED' }, { requireChecklistComplete: true }, true)).toContain('قائمة التحقق');
    const allDone = { ...withChecklist, checklist: withChecklist.checklist!.map((c) => ({ ...c, done: true })) };
    expect(taskTransitionError(withChecklist, { ...allDone, status: 'IN_REVIEW' }, { requireChecklistComplete: true }, false)).toBeNull();

    expect(taskTransitionError(withChecklist, { ...withChecklist, status: 'IN_REVIEW' }, { requireDeliverableOrNote: true }, false)).toContain('ملاحظة تسليم');
    expect(taskTransitionError(withChecklist, { ...withChecklist, status: 'IN_REVIEW', deliveryNote: 'تم التسليم على الخادم' }, { requireDeliverableOrNote: true }, false)).toBeNull();
    expect(taskTransitionError(withChecklist, {
      ...withChecklist,
      status: 'IN_REVIEW',
      deliverables: [{ id: 'd1', kind: 'LINK', label: 'النسخة النهائية', url: 'https://example.com/final.mp4' }],
    }, { requireDeliverableOrNote: true }, false)).toBeNull();
  });
});

describe('overdue tasks', () => {
  const dueDate = at(0);
  const active = { ...initial, dueDate };
  const due = Date.parse(dueDate);

  it.each([
    [-1, ''],
    [0, ''],
    [1, 'أقل من دقيقة'],
    [59_999, 'أقل من دقيقة'],
    [60_000, 'دقيقة واحدة'],
    [120_000, 'دقيقتين'],
    [3_599_999, '59 دقيقة'],
    [3_600_000, 'ساعة واحدة'],
    [86_399_999, '23 ساعة'],
    [86_400_000, 'يوم واحد'],
  ])('formats the elapsed duration at %d ms from the deadline', (offset, label) => {
    expect(taskOverdueLabel(taskOverdueMs(active, due + offset))).toBe(label);
  });

  it('leaves completed, cancelled and undated tasks out of overdue counts', () => {
    const now = due + 3_600_000;
    expect(taskOverdueMs({ ...active, status: 'COMPLETED' }, now)).toBe(0);
    expect(taskOverdueMs({ ...active, status: 'DONE' }, now)).toBe(0);
    expect(taskOverdueMs({ ...active, status: 'CANCELLED' }, now)).toBe(0);
    expect(taskOverdueMs(initial, now)).toBe(0);
    expect(taskOverdueMs({ ...active, dueDate: 'invalid' }, now)).toBe(0);
  });
});
