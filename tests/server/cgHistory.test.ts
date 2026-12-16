import express from 'express';
import supertest from 'supertest';
import { expect, it, vi } from 'vitest';
import { buildAuthContext } from '../../src/server/auth';
import { cgBridgeRouter } from '../../src/server/cgBridgeRouter';
import { recordAuditEntry } from '../../src/server/businessAudit';
import { createTestServer } from '../helpers';

it('lists sanitized graphics audit by station, actor and action without mistaking bridge acceptance for visibility', async () => {
  const fixture = await createTestServer();
  try {
    const admin = fixture.db.listCollection('users').find(row => row.d.role === 'SUPER_ADMIN')!.d;
    const employee = fixture.db.listCollection('users').find(row => row.d.role === 'JOURNALIST')!.d;
    const token = 'a'.repeat(64);
    const app = express();
    app.use(express.json());
    for (const user of [admin, employee]) fixture.db.createSession('cg-history-' + user.id, user.id, 3600000, undefined, undefined);
    app.use((req, res, next) => {
      if (req.get('X-No-Session')) { res.sendStatus(401); return; }
      const scope = req.get('X-Scope');
      const actor = scope ? { ...employee, stationId: 'gaza', managedStationIds: ['gaza'],
        customPermissions: ['cg.view', 'audit.view', ...(scope === 'all' ? ['audit.view_all'] : scope === 'station' ? ['audit.view_station'] : [])] }
        : req.get('X-Employee') ? employee : admin;
      req.auth = buildAuthContext(fixture.db, actor, 'cg-history-' + actor.id);
      next();
    });
    const transport = vi.fn(async () => ({
      status: 200, contentType: 'application/json', body: Buffer.from('{"id":"cg-3","sceneConfirmed":true}'),
    }));
    const audit = vi.fn((...args: Parameters<typeof recordAuditEntry> extends [unknown, ...infer Rest] ? Rest : never) =>
      recordAuditEntry(fixture.db, ...args));
    app.use('/api/v1/cg', cgBridgeRouter(fixture.db, audit, transport));
    const client = supertest(app);
    const base = '/api/v1/cg/gaza';
    await client.put(base + '/settings').send({ url: 'https://bridge.example.net', token, allowAir: true, modules: ['urgent'] }).expect(200);
    await client.post(base + '/urgent').send({ action: 'update', itemId: 'draft-1', actorId: 'imposter', text: 'PRIVATE-GRAPHIC' }).expect(200);
    await client.post(base + '/urgent/playback').send({ action: 'preview-selected', itemId: 'draft-1', review: 'PRIVATE-REVIEW' }).expect(200);
    await client.post(base + '/urgent/manual').send({ action: 'show', itemId: 'draft-1' }).expect(200);
    transport.mockRejectedValueOnce(new Error('PRIVATE-NETWORK-ERROR'));
    await client.post(base + '/urgent/manual').send({ action: 'hide', itemId: 'draft-1' }).expect(502);
    audit.mockImplementationOnce(() => { throw new Error('audit unavailable'); });
    await client.post(base + '/urgent').send({ action: 'add', text: 'text' }).expect(200);

    const before = transport.mock.calls.length;
    const history = (await client.get(base + '/history').expect(200)).body;
    expect(history.items).toHaveLength(4);
    expect(history.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: 'edit', action: 'update', actorName: admin.fullName, stationId: 'gaza', targetId: 'draft-1' }),
      expect.objectContaining({ category: 'preview', action: 'preview-selected', outcome: 'accepted' }),
      expect.objectContaining({ category: 'send', action: 'show', outcome: 'accepted' }),
      expect.objectContaining({ category: 'send', action: 'hide', outcome: 'uncertain' }),
    ]));
    expect(history.items.every((item: { at: string }) => /Z$/.test(item.at))).toBe(true);
    expect(JSON.stringify({ history, entries: fixture.db.listCollection('auditLogs') })).not.toMatch(/PRIVATE-(GRAPHIC|REVIEW|NETWORK-ERROR)|imposter|a{64}/);
    expect((await client.get(base + '/history?category=send&limit=1').expect(200)).body.hasMore).toBe(true);
    expect((await client.get(base + '/history?from=2099-01-01').expect(200)).body.items).toHaveLength(0);
    await client.get(base + '/history?category=invalid').expect(400);
    await client.get('/api/v1/cg/other-station/history').expect(403);
    await client.get(base + '/history').set('X-Employee', '1').expect(403);
    await client.get(base + '/history').set('X-No-Session', '1').expect(401);
    expect((await client.get(base + '/history').set('X-Scope', 'own').expect(200)).body.items).toEqual([]);
    const station = (await client.get(base + '/history').set('X-Scope', 'station').expect(200)).body.items;
    expect(station).toHaveLength(2);
    expect(station.every((item: { actorName: string; targetId?: string }) => item.actorName === 'عضو الفريق' && !item.targetId)).toBe(true);
    expect((await client.get(base + '/history').set('X-Scope', 'all').expect(200)).body.items).toHaveLength(4);
    await client.get('/api/v1/cg/beirut/history').set('X-Scope', 'all').expect(403);
    const pending = history.items.find((item: { action: string }) => item.action === 'hide');
    const path = base + '/history/' + pending.id + '/observation';
    expect(pending.canReview).toBe(true);
    const observation = { source: 'main', decision: 'observed' };
    await client.post(path).set('X-Scope', 'all').send(observation).expect(403);
    await client.post(path.replace('gaza', 'beirut')).send(observation).expect(404);
    await client.post(path).send({ ...observation, review: 'PRIVATE-REVIEW' }).expect(400);
    await client.post(path).send({ ...observation, evidenceId: pending.id }).expect(409);
    const digest = 'a'.repeat(64);
    recordAuditEntry(fixture.db, admin, 'CG_COMMAND', 'CG', 'gaza', 'SECURITY', 'لقطة', undefined, {
      stationId: 'gaza', category: 'capture', action: 'read-file', entity: '/output/captures/file', outcome: 'accepted', captureDigest: digest,
    });
    const evidence = (await client.get(base + '/history?category=capture').expect(200)).body.items[0];
    expect(evidence.captureDigest).toBe(digest);
    await client.post(path).send({ ...observation, evidenceId: evidence.id }).expect(200);
    await client.post(path).send(observation).expect(409);
    const updated = (await client.get(base + '/history').expect(200)).body.items;
    expect(updated).toHaveLength(5);
    expect(updated.find((item: { id: string }) => item.id === pending.id)).toMatchObject({
      outcome: 'uncertain', canReview: false, reviewed: { ...observation, by: admin.fullName, evidence: { sha256: digest, id: evidence.id } },
    });
    expect(transport.mock.calls).toHaveLength(before);
  } finally {
    fixture.close();
  }
});
