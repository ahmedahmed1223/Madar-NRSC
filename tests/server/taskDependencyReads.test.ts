import { describe, expect, it } from 'vitest';
import type { AuthContext } from '../../src/server/auth';
import { POLICIES } from '../../src/server/policy';

const auth: AuthContext = {
  user: {
    id: 'editor', role: 'EDITOR', fullName: 'Editor', email: 'editor@example.test',
    avatarUrl: '', department: '', jobTitle: '', isActive: true, createdAt: '2026-01-01',
  },
  sessionId: 'session', roles: [], permissions: ['tasks.view', 'tasks.create_assign'],
  can: permission => permission === 'tasks.view' || permission === 'tasks.create_assign',
  moduleAllowed: (_, stationId) => stationId !== 'hidden',
};

type Dependency = { id: string; status: string; dependsOnTaskIds?: string[]; stationId?: string };
const done = { id: 'first', status: 'COMPLETED' };
const second = { id: 'second', status: 'DONE' };

function check(afterIds?: string[], status = 'TODO', tasks: Dependency[] = [], beforeIds?: string[]) {
  let reads = 0;
  const before = { id: 'target', title: 'المهمة', status: 'TODO', dependsOnTaskIds: beforeIds };
  const error = POLICIES.tasks({
    auth, collection: 'tasks', kind: 'update', before,
    after: { ...before, status, dependsOnTaskIds: afterIds },
    list: collection => {
      if (collection !== 'tasks') return [];
      reads++;
      return tasks;
    },
  });
  return { error, reads };
}

describe('task dependency reads per policy decision', () => {
  it.each(['IN_PROGRESS', 'IN_REVIEW', 'COMPLETED', 'DONE'])('skips the collection for %s without dependencies', status => {
    expect(check(undefined, status)).toEqual({ error: null, reads: 0 });
  });

  it('skips reads when clearing all dependencies or leaving them unchanged without starting', () => {
    expect(check([], 'TODO', [], ['first'])).toEqual({ error: null, reads: 0 });
    expect(check(['first'], 'TODO', [], ['first'])).toEqual({ error: null, reads: 0 });
  });

  it('validates the schedule before reading tasks', () => {
    expect(check(['first', 'first'], 'IN_PROGRESS')).toEqual({ error: 'متطلبات المهمة غير صالحة', reads: 0 });
  });

  it('uses one snapshot to authorize all edited dependencies and check completion', () => {
    expect(check(['first', 'second'], 'IN_PROGRESS', [done, second])).toEqual({ error: null, reads: 1 });
  });

  it('rejects an indirect cycle on the same snapshot', () => {
    const chain = [{ ...done, dependsOnTaskIds: ['second'] }, { ...second, dependsOnTaskIds: ['target'] }];
    expect(check(['first'], 'TODO', chain)).toEqual({ error: 'تبعيات المهام لا تسمح بدائرة مغلقة', reads: 1 });
  });

  it('rejects missing or unreadable dependencies before reporting a cycle', () => {
    const cyclic = { ...done, dependsOnTaskIds: ['target'] };
    const denied = { error: 'أحد متطلبات المهمة غير متاح ضمن صلاحياتك', reads: 1 };
    expect(check(['first', 'second'], 'TODO', [cyclic])).toEqual(denied);
    expect(check(['first', 'second'], 'TODO', [cyclic, { ...second, stationId: 'hidden' }])).toEqual(denied);
  });

  it('rechecks unchanged dependencies at start and sees fresh results on each call', () => {
    const start = (tasks: Dependency[]) => check(['first'], 'IN_PROGRESS', tasks, ['first']);
    expect(start([])).toEqual({ error: 'أحد متطلبات المهمة غير متاح', reads: 1 });
    expect(start([{ ...done, status: 'TODO' }])).toEqual({ error: 'أكمل متطلبات المهمة قبل بدء العمل أو تسليمه', reads: 1 });
    expect(start([done])).toEqual({ error: null, reads: 1 });
  });
});
