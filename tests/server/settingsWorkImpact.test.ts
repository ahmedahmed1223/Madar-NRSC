import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { departmentsOf } from '../../src/shared/departments';
import { branchImpact } from '../../src/shared/settingsWorkImpact';
import { stepTypesOf, stepPoints, type CardStep } from '../../src/shared/productionCards';

it('counts five branch tasks and two flagged stories server-side and hands three decisions to the temporary leader', async () => {
  const server = await createTestServer();
  try {
    const { db, app } = server;
    const people = db.listCollection('users');
    const leader = people.find(row => row.d.email === 'editor@akhbar.tv')!;
    const deputy = people.find(row => row.d.email === 'journalist@akhbar.tv')!;
    const member = people.find(row => row.d.email === 'reporter@akhbar.tv')!;
    const settings = db.getRow('settings', 'singleton')!;
    const departments = [...departmentsOf(settings.d),
      { id: 'regional', name: 'قطاع الفروع', headUserId: leader.id },
      { id: 'studio-test', name: 'فرع الاختبار', parentId: 'regional' }];
    db.writeRow('settings', settings.id, { ...settings.d, departments }, settings.p, null);
    db.writeRow('users', 'studio-member', { ...member.d, id: 'studio-member', email: 'studio-member@example.test', departmentId: 'studio-test', stationId: 'gaza' }, member.p, null);
    for (let i = 0; i < 5; i++) {
      const id = 'branch-' + i;
      db.writeRow('tasks', id, { id, title: 'مهمة الفرع ' + i, assigneeId: 'studio-member', status: i < 3 ? 'IN_REVIEW' : 'TODO' }, i, null);
    }
    db.writeRow('bulletins', 'flag-test', { id: 'flag-test', stationId: 'gaza', readingWpm: 240 }, 0, null);
    for (const id of ['s1', 's2']) db.writeRow('bulletinStories', id, { id, bulletinId: 'flag-test',
      type: 'VO', script: 'كلمة '.repeat(100), clipSeconds: 30, editorialFlagId: 'bflag-video', status: 'READY' }, 0, null);
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const incoming = await loginAgent(app, deputy.d.email);
    await incoming.get('/api/v1/settings/work-impact').expect(403);
    const impact = await admin.get('/api/v1/settings/work-impact').expect(200);
    expect(branchImpact(impact.body.tasks, new Set(['regional', 'studio-test']))).toMatchObject({ open: 5, decisions: 3 });
    expect(impact.body.flags).toContainEqual({ id: 'bflag-video', count: 2, ready: 2, seconds: 60 });
    expect(impact.text).not.toContain('مهمة الفرع');
    const previous = db.getRow('settings', 'singleton')!;
    const types = stepTypesOf(previous.d);
    const before: CardStep = { id: 'a', type: types[0].id, complexity: 1, status: 'DONE', doneAt: '2020-01-01' };
    const result = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{
      c: 'settings', id: previous.id, baseV: previous.v, op: 'upsert', d: { ...previous.d,
        cardStepTypes: types.map((row, i) => i ? row : { ...row, weight: 9 }),
        departments: departments.map(row => row.id === 'regional'
          ? { ...row, actingHead: { userId: deputy.id, until: '2099-01-01T00:00:00.000Z' } } : row) },
    }] });
    expect(result.body.results[0]).toMatchObject({ ok: true });
    const updated = stepTypesOf(db.getRow('settings', 'singleton')!.d);
    expect(stepPoints(before, updated)).toBe(types[0].weight);
    expect(stepPoints({ ...before, status: 'TODO' }, updated)).toBe(9);
    const work = await incoming.get('/api/v1/work/department').expect(200);
    expect(work.body.data.items.filter((row: { status: string }) => row.status === 'IN_REVIEW')).toHaveLength(3);
    const notices = db.listCollection('notifications').filter(row => row.d.userId === deputy.id && row.d.title === 'انتقلت إليك متابعة قرارات القسم');
    expect(notices).toHaveLength(1);
    expect(notices[0].d.message).toContain('3');
    expect(db.listCollection('auditLogs').some(row => row.d.actionType === 'DEPARTMENT_CHANGE' && row.d.details.includes(deputy.id))).toBe(true);
  } finally { server.close(); }
});
