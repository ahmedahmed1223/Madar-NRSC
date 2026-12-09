import assert from 'node:assert/strict';
import { it } from 'vitest';
import { readSupervisorTaskCohort } from '../../src/server/postgres/supervisorTaskQueryPlan';
import type { AsyncReadSession } from '../../src/server/postgres/readPool';

const scope = { ownerIds: ['self', 'teammate'], unassignedDepartmentIds: ['desk'] };
const row = (id: string, position: number, task = '{}') => ({ id, position, task });
function fake(fixtures: unknown[][]) {
  const calls: Array<{ sql: string; args: unknown[] }> = [];
  const session: AsyncReadSession = {
    async all<T>(sql: string, ...args: unknown[]) {
      calls.push({ sql, args });
      const next = fixtures.shift();
      if (!next) throw Error('unexpected query');
      return next as T[];
    },
  };
  return { session, calls };
}

it('selects disjoint canonical owner and genuine unassigned departments and merges in C order', async () => {
  const { session, calls } = fake([[row('own', 1)], [row('team', 2)], [row('pool', 2)]]);
  assert.deepEqual(await readSupervisorTaskCohort(session, scope),
    { kind: 'complete', rows: [row('own', 1), row('pool', 2), row('team', 2)] });
  assert.deepEqual(calls.map(c => c.args), [['self', 257], ['teammate', 256], ['desk', 255]]);
  assert.match(calls[0].sql, /'assignedToId' END[\s\S]*'assigneeId' END/);
  assert.match(calls[2].sql, /jsonb_typeof\(data::jsonb->'assigneeId'\)[\s\S]*jsonb_typeof\(data::jsonb->'assignedToId'\)[\s\S]*jsonb_typeof\(data::jsonb->'departmentId'\)/);
  assert.doesNotMatch(calls[2].sql, /\) COLLATE "C" IS NULL/);
  for (const c of calls) {
    assert.match(c.sql, /LIMIT \?$/);
    assert.match(c.sql, /THEN jsonb_build_object\(/);
    assert.doesNotMatch(c.sql, /THEN data END AS task/);
  }
});

it('distinguishes genuine complete empty from malformed scope without issuing task SQL', async () => {
  const accepted = fake([[], [], []]);
  assert.deepEqual(await readSupervisorTaskCohort(accepted.session, scope), { kind: 'complete', rows: [] });
  const denied = fake([]);
  for (const bad of [
    { ownerIds: [], unassignedDepartmentIds: ['desk'] },
    { ownerIds: ['self', 'self'], unassignedDepartmentIds: ['desk'] },
    { ownerIds: ['self'], unassignedDepartmentIds: [' '] },
    { ownerIds: Array.from({length:33}, (_,i) => 'owner-'+i), unassignedDepartmentIds: ['desk'] },
  ]) assert.deepEqual(await readSupervisorTaskCohort(denied.session, bad), { kind: 'unavailable' });
  assert.equal(denied.calls.length, 0);
});

it('uses one global row-and-byte budget and never releases a partial or duplicate cohort', async () => {
  const many = Array.from({length:256}, (_,i) => row('task-'+i, i));
  const accepted = fake([many, [], []]);
  const full = await readSupervisorTaskCohort(accepted.session, scope);
  assert.equal(full.kind === 'complete' && full.rows.length, 256);
  const overflow = fake([many, [row('extra', 256)]]);
  assert.deepEqual(await readSupervisorTaskCohort(overflow.session, scope), { kind: 'unavailable' });
  assert.equal(overflow.calls.length, 2);
  const large = fake([Array.from({length:49}, (_,i) => row('big-'+i, i, 'é'.repeat(2048)))]);
  assert.deepEqual(await readSupervisorTaskCohort(large.session, scope), { kind: 'unavailable' });
  const dup = fake([[row('own', 1)], [], [row('own', 1)]]);
  assert.deepEqual(await readSupervisorTaskCohort(dup.session, scope), { kind: 'unavailable' });
});

it('checks the reader deadline and stops on unknown or oversized evidence', async () => {
  const noTime = fake([]);
  noTime.session.checkpoint = () => { throw Error('deadline'); };
  assert.deepEqual(await readSupervisorTaskCohort(noTime.session, scope), { kind: 'unavailable' });
  assert.equal(noTime.calls.length, 0);
  const oversize = fake([[{ ...row('oversize', 1), task: null }]]);
  assert.deepEqual(await readSupervisorTaskCohort(oversize.session, scope), { kind: 'unavailable' });
  const invalidPos = fake([[row('task', Infinity)]]);
  assert.deepEqual(await readSupervisorTaskCohort(invalidPos.session, scope), { kind: 'unavailable' });
});
