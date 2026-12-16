import { expect, it } from 'vitest';
import { endingShift, suggestedReferences } from '../../src/shared/handoverSuggestion';
import type { RosterEntry } from '../../src/shared/roster';

const scope = { userId: 'u', stationId: 'gaza', departmentId: 'newsroom' };
const night: RosterEntry = { ...scope, id: '1', userName: 'محرر', date: '2026-12-15', shift: 'NIGHT', startTime: '20:45', endTime: '05:25' };
const next: RosterEntry = { ...scope, userId: 'v', id: '2', userName: 'مناوب', date: '2026-12-16', shift: 'MORNING' };
const at = (time: string) => new Date('2026-12-16T' + time + ':00Z');
const zone = 'Asia/Gaza';

it('suggests the named overnight shift in the last 30 station minutes only', () => {
  const preview = (time: string) => endingShift(at(time), zone, scope, [night, next], []);
  expect(preview('02:54')).toBeUndefined();
  expect(preview('02:55')).toMatchObject({ end: '05:25', shifts: { sourceShift: 'NIGHT', sourceDate: night.date, recipientShift: 'MORNING', recipientDate: next.date } });
  expect(preview('03:25')).toBeUndefined();
});

it('requires a known recipient slot at this station and skips an existing handover', () => {
  for (const rows of [[next], [night], [night, { ...next, stationId: 'other' }], [night, { ...next, deletedAt: '2026-12-14' }], [night, night, next]]) {
    expect(endingShift(at('03:10'), zone, scope, rows, [])).toBeUndefined();
  }
  expect(endingShift(at('03:10'), zone, scope, [night, next], [{
    authorId: scope.userId, departmentId: scope.departmentId, sourceDate: night.date, sourceShift: night.shift,
  }])).toBeUndefined();
});

it('keeps open personal references in scope without offering an automatic transfer', () => {
  const deskReceipt = { userId: 'u', userName: 'محرر', at: at('03:00').toISOString() };
  const n = { id: 'n', deskReceipt, status: 'UNDER_REVIEW', stationId: scope.stationId } as const;
  const t = { id: 't', assigneeId: 'u', status: 'IN_PROGRESS', stationId: scope.stationId } as const;
  expect(suggestedReferences(scope, [n, { ...n, status: 'PUBLISHED' }, { ...n, stationId: 'other' },
    { ...n, deskAssignment: { ...deskReceipt, userId: 'v' } }], [t, { ...t, status: 'DONE' }, { ...t, departmentId: 'other' },
    { ...t, assigneeId: 'v' }])).toEqual([{ collection: 'news', id: 'n', note: '' }, { collection: 'tasks', id: 't', note: '' }]);
});
