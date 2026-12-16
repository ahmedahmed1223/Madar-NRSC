import { expect, it } from 'vitest';
import { buildUnifiedWorkItems, groupUnifiedWork, type UnifiedWorkInput } from '../../src/services/unifiedWorkInbox';
import { orderDecisions } from '../../src/shared/approvalQueue';

it('groups a task, a step and a report request while retaining three separate links, owners and dates', () => {
  const base = { title: 'طلب', assigneeId: 'u', assigneeName: 'المحرر', priority: 'NORMAL', status: 'TODO' };
  const due = '2026-12-09T15:30:00Z';
  const task = { ...base, id: 't', dueDate: due, relatedEntityId: 'origin', relatedEntityTitle: 'موضوع مشترك', relatedEntityType: 'NEWS' };
  const card = { ...base, id: 'c', status: 'OPEN', target: { kind: 'news', id: 'origin', title: 'موضوع مشترك' },
    steps: [{ ...base, id: 's', type: 'edit', dueAt: due }] };
  const request = { ...base, id: 'r', type: 'REPORT', status: 'ACCEPTED', link: { kind: 'news', newsId: 'origin', title: 'موضوع مشترك' }, dueAt: due };
  const options = { userId: 'u', now: Date.parse(due), tasks: [task], requests: [request], cards: [card], personalTasks: [],
    searchQuery: 'موضوع مشترك', stepTypes: [], enabledModules: { tasks: true, requests: true, assignments: true, personalTasks: false } } as unknown as UnifiedWorkInput;
  const groups = groupUnifiedWork(buildUnifiedWorkItems(options), true);
  expect(groups).toHaveLength(1);
  expect(new Set(groups[0].map(row => row.path)).size).toBe(3);
  expect(groups[0].every(row => row.assigneeName === 'المحرر' && row.dueAt === due)).toBe(true);
  expect(groupUnifiedWork(buildUnifiedWorkItems({ ...options, assignedOnly: true }), true)[0].some(row => row.source === 'REQUEST')).toBe(false);
});

it('puts a bulletin airing in ten minutes first, then restores the oldest request', () => {
  const now = Date.parse('2026-12-10T10:00Z');
  const rows = [{ id: 'later', requestedAt: '2026-12-09', air: Infinity }, { id: 'old', requestedAt: '2026-12-08', air: Infinity },
    { id: 'air', requestedAt: '2026-12-10', air: now + 600000 }];
  const sorted = orderDecisions(rows, true);
  expect(sorted[0].id).toBe('air');
  expect(orderDecisions(sorted, false)[0].id).toBe('old');
});
