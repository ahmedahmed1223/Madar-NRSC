import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import type { PracticeSession } from '../../src/shared/academyHandoff';

it('keeps the report bound to its station, participants, turn and revision without production writes', async () => {
  const server = await createTestServer();
  try {
    const { db, app } = server;
    for (const id of ['usr-2', 'usr-4', 'usr-6']) {
      const row = db.getRow('users', id)!;
      db.writeRow('users', id, { ...row.d, stationId: id === 'usr-4' ? 'south' : 'north' }, row.p, null);
    }
    const reporter = await loginAgent(app, 'reporter@akhbar.tv');
    const desk = await loginAgent(app, 'editor@akhbar.tv');
    const other = await loginAgent(app, 'producer@akhbar.tv');
    const initial = db.currentRev();
    const url = '/api/v1/academy/handoff';
    const run = (agent: typeof reporter, action: string, session?: PracticeSession, source?: string) =>
      agent.post(url).set('X-NRCS-Client', 'web').send({ action, id: session?.id, revision: session?.revision, invite: session?.invite, source });
    const created = (await run(reporter, 'create').expect(200)).body.session;
    await run(other, 'join', created).expect(409);
    await run(reporter, 'join', created).expect(409);
    const joined = (await run(desk, 'join', created).expect(200)).body.session;
    expect(joined.invite).toBeUndefined();
    await run(desk, 'send', joined).expect(409);
    const first = (await run(reporter, 'send', joined).expect(200)).body.session;
    await run(reporter, 'send', joined).expect(409);
    const blocked = (await run(desk, 'approve', first).expect(200)).body.session;
    const returned = (await run(desk, 'reject', blocked).expect(200)).body.session;
    const restored = (await run(reporter, 'restore', returned, 'بلدية المدينة').expect(200)).body.session;
    const done = (await run(desk, 'confirm', restored).expect(200)).body.session;
    const report = (await reporter.get(url).expect(200)).body.session.log;
    expect(report).toEqual(done.log);
    expect(report.map((item: {action: string}) => item.action)).toEqual(['send', 'blocked', 'reject', 'restore', 'confirm']);
    expect(report[3].name).toBe(db.getRow('users', 'usr-6')!.d.fullName);
    expect(report[4].name).toBe(db.getRow('users', 'usr-2')!.d.fullName);
    expect((await other.get(url).expect(200)).body.session).toBeNull();
    await run(desk, 'close', done).expect(200);
    expect((await reporter.get(url).expect(200)).body.session).toBeNull();
    expect(db.currentRev()).toBe(initial);
  } finally { server.close(); }
});
