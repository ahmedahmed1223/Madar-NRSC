import { expect, it } from 'vitest';
import { copyMatches, copyProgress, montageRequestForStory, requestsForBulletin } from '../../src/shared/montageRequests';
import type { DeptRequest } from '../../src/shared/production';

const now = Date.parse('2030-01-20T18:00:00Z');
function request(extra: Partial<DeptRequest> = {}): DeptRequest {
  return { id: 'r', type: 'MONTAGE', departmentId: 'montage', requesterId: 'r1', requesterName: 'محرر', status: 'OPEN',
    storyCopy: { storyId: 's', bulletinId: 'b', revision: 1 }, priority: 'NORMAL', title: 'نص', createdAt: new Date(now - 2000).toISOString(),
    updatedAt: new Date(now - 2000).toISOString(), dueAt: new Date(now + 60_000).toISOString(), ...extra };
}

it('scopes rundown badges to the bulletin and story, keeping active work above an old reviewed delivery', () => {
  const old = request({ id: 'old', status: 'DONE', reviewAccepted: true, updatedAt: new Date(now).toISOString() });
  const rows = [old, request({ id: 'deleted', deletedAt: new Date(now).toISOString() }), request({ id: 'unrelated', storyCopy: undefined }),
    request(), request({ id: 'other', storyCopy: { bulletinId: 'b2', storyId: 's', revision: 1 } })];
  expect(requestsForBulletin(rows, 'b').get('s')?.map(r => r.id)).toEqual(['r', 'old']);
  expect(montageRequestForStory(rows, 'b', 's')?.id).toBe('r');
  expect(montageRequestForStory(rows, 'b', 'other')).toBeUndefined();
});
it('reports the assigned editor and a late revision until acknowledged, then waits for its requester to review', () => {
  const accepted = request({ status: 'ACCEPTED', assigneeName: 'نور', storyCopy: { bulletinId: 'b', storyId: 's', revision: 2 } });
  expect(copyProgress(accepted, now)).toContain('نور');
  expect(copyMatches(accepted, 'UPDATED', 'r1', now)).toBe(true);
  expect(copyMatches(accepted, 'OPEN', 'r1', now)).toBe(false);
  expect(copyMatches(accepted, 'LATE', 'r1', now)).toBe(false);
  expect(copyMatches(accepted, 'LATE', 'r1', now + 61_000)).toBe(true);
  accepted.storyCopy!.acknowledgedRevision = 2;
  expect(copyMatches(accepted, 'UPDATED', 'r1', now)).toBe(false);
  const done = { ...accepted, status: 'DONE' as const };
  expect(copyMatches(done, 'LATE', 'r1', now + 61_000)).toBe(false);
  expect(copyMatches(done, 'REVIEW', 'r2', now)).toBe(false);
  expect(copyMatches(done, 'REVIEW', 'r1', now)).toBe(true);
  expect(copyMatches({ ...done, reviewAccepted: true }, 'REVIEW', 'r1', now)).toBe(false);
});
