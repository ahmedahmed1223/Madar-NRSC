import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';
import { airRecoveryWait } from '../../src/shared/onair';

const reason = 'تعذّر التواصل مع المشغّل المناوب';
let server: Awaited<ReturnType<typeof createTestServer>>;
const recoveryEntries = (id: string) => server.db.listAuditEntriesForTarget('onAir', id, 20)
  .filter(row => row.d.actionType === 'ON_AIR_CONTROL_RECOVERED');
beforeEach(async () => { server = await createTestServer(); });
afterEach(() => server.close());

async function liveShow(stationId?: string) {
  const director = await loginAgent(server.app, 'director@akhbar.tv');
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const episode = server.db.listCollection('episodes').find(row => row.d.rundown?.length >= 2)!;
  const [first, second] = episode.d.rundown;
  const id = episode.id;
  if (stationId) server.db.writeRow('episodes', id, { ...episode.d, stationId }, episode.p, null);
  const current = () => server.db.getRow('onAir', id)!;
  const sync = async (actor: request.Agent, baseV: number | undefined, patch: Record<string, unknown>) => {
    const d = { id, episodeId: id, currentSegmentId: first.id, status: 'LIVE', ...patch };
    const response = await actor.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
      .send({ ops: [{ c: 'onAir', op: 'upsert', id, baseV, d }] }).expect(200);
    return response.body.results[0];
  };
  expect((await sync(director, undefined, {})).ok).toBe(true);
  // Change only the isolated fixture's timestamps. PostgreSQL writes run in
  // a separate worker, where a mocked Date in the test would have no effect.
  const backdate = () => {
    const { d, p } = current();
    const previous = new Date(Date.now() - 180_000).toISOString();
    server.db.writeRow('onAir', id, {
      ...d, startedAt: previous, segmentStartedAt: previous,
      log: d.log.map((entry: object) => ({ ...entry, startedAt: previous })),
      ...(d.controlRequest && { controlRequest: { ...d.controlRequest, at: previous } }),
    }, p, null);
    return current();
  };
  const requestControl = async (actor = admin) => {
    expect((await sync(actor, current().v, { controlAction: 'request' })).ok).toBe(true);
  };
  const recover = (actor = admin, patch = {}, version = current().v) =>
    sync(actor, version, { currentSegmentId: current().d.currentSegmentId, controlAction: 'recover', recoveryReason: reason, ...patch });
  return { director, admin, sync, backdate, current, requestControl, recover, second, id };
}

describe('manual recovery of live control', () => {
  it('records the authenticated operator at start, movement and end without logging duplicates', async () => {
    const { director, current, sync, second, id } = await liveShow();
    const operator = current().d.operatorId;
    const version = current().v;
    expect((await sync(director, version, { currentSegmentId: second.id })).ok).toBe(true);
    expect((await sync(director, version, { currentSegmentId: second.id })).ok).toBe(false);
    expect((await sync(director, current().v, { currentSegmentId: second.id, status: 'ENDED' })).ok).toBe(true);
    const entries = server.db.listAuditEntriesForTarget('onAir', id, 20).filter(row => row.d.actionType.startsWith('ON_AIR_'));
    expect(entries.map(row => row.d.actionType).sort()).toEqual(['ON_AIR_ENDED', 'ON_AIR_SEGMENT', 'ON_AIR_STARTED']);
    expect(entries.every(row => row.d.userId === operator)).toBe(true);
  });

  it('requires an outstanding request and two minutes of server time, then changes only the operator', async () => {
    const { director, admin, sync, backdate, current, requestControl, recover, second, id } = await liveShow();
    backdate();
    expect((await recover()).ok).toBe(false);
    await requestControl();
    const fresh = current();
    const threshold = Date.parse(fresh.d.controlRequest.at) + 120_000;
    expect(airRecoveryWait(fresh.d, threshold - 1)).toBe(1);
    expect(airRecoveryWait(fresh.d, threshold)).toBe(0);
    expect((await recover(admin, { controlRequest: { ...fresh.d.controlRequest, at: new Date(0).toISOString() } })).ok).toBe(false);
    expect(current().v).toBe(fresh.v);
    const pending = backdate();
    for (const recoveryReason of [undefined, '  قصير    ', 'ا          ب', 'س'.repeat(301)]) {
      expect((await recover(admin, { recoveryReason })).code).toBe('INVALID');
    }
    expect((await recover(admin, { status: 'ENDED' })).ok).toBe(false);
    expect((await recover(admin, { currentSegmentId: second.id })).ok).toBe(false);
    expect(current().v).toBe(pending.v);
    expect(recoveryEntries(id)).toHaveLength(0);
    const episodeVersion = server.db.getRow('episodes', id)!.v;
    const cues = server.db.listCollection('cues');
    const now = Date.now();
    const recovered = await recover(admin, { operatorId: 'ignored', operatorName: 'ignored', log: [], startedAt: 'ignored', transferredAt: 'ignored' });
    expect(recovered.ok).toBe(true);
    const { controlRequest, ...prior } = pending.d;
    expect(current().d).toEqual({
      ...prior, operatorId: controlRequest.userId, operatorName: controlRequest.name, transferredAt: expect.any(String),
    });
    expect(Date.parse(current().d.transferredAt)).toBeGreaterThanOrEqual(now);
    expect(JSON.stringify(recovered.row.d)).not.toContain(reason);
    expect(server.db.getRow('episodes', id)!.v).toBe(episodeVersion);
    expect((await recover(admin, {}, pending.v)).code).toBe('CONFLICT');
    expect(current().v).toBe(recovered.row.v);
    expect(server.db.listCollection('cues')).toEqual(cues);
    const entries = recoveryEntries(id);
    expect(entries).toHaveLength(1);
    expect(entries[0].d).toMatchObject({ severity: 'WARNING', userId: controlRequest.userId, details: expect.stringContaining(reason) });
    expect(entries[0].d.details).toContain(prior.operatorId);
    expect((await sync(director, current().v, { status: 'ENDED' })).code).toBe('CONFLICT');
    expect((await sync(admin, current().v, { currentSegmentId: second.id })).ok).toBe(true);
  });

  it('rejects a stale snapshot, restarts the wait after a segment change and preserves ordinary handover', async () => {
    const { director, admin, sync, backdate, current, requestControl, recover, second } = await liveShow();
    await requestControl();
    const pending = backdate();
    expect((await sync(director, pending.v, { currentSegmentId: second.id })).ok).toBe(true);
    expect((await recover(admin, {}, pending.v)).code).toBe('CONFLICT');
    const moved = current();
    expect((await recover()).ok).toBe(false);
    expect(current().v).toBe(moved.v);
    const accepted = await sync(director, moved.v, { currentSegmentId: second.id, controlAction: 'accept' });
    expect(accepted.ok).toBe(true);
    expect(current().d.operatorId).toBe(pending.d.controlRequest.userId);
    expect(current().d.log).toEqual(moved.d.log);
    expect(current().d.controlRequest).toBeUndefined();
  });

  it('does not grant recovery to an ordinary controller and never assigns control to a third-party requester', async () => {
    const { backdate, current, requestControl, recover } = await liveShow();
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    await requestControl(producer);
    const pending = backdate();
    expect((await recover(producer)).ok).toBe(false);
    expect(current().v).toBe(pending.v);
    expect((await recover()).ok).toBe(true);
    expect(current().d.operatorId).toBe('usr-1');
    expect(current().d.controlRequest).toBeUndefined();
    expect(recoveryEntries(pending.id)[0].d.details).toContain(pending.d.controlRequest.userId);
  });

  it('rejects a request predating a more recent transfer, and cannot reopen a finished show', async () => {
    const { backdate, current, requestControl, recover, sync, director } = await liveShow();
    await requestControl();
    const pending = backdate();
    server.db.writeRow('onAir', pending.id, { ...pending.d, transferredAt: new Date().toISOString() }, pending.p, null);
    const latest = current();
    expect((await recover()).ok).toBe(false);
    expect(current().v).toBe(latest.v);
    expect((await sync(director, latest.v, { status: 'ENDED' })).ok).toBe(true);
    const ended = current();
    expect((await recover()).ok).toBe(false);
    expect(current().v).toBe(ended.v);
    expect(current().d.status).toBe('ENDED');
  });

  it.each(['global', 'station'])('rechecks %s air module access after the request', async (scope) => {
    const { backdate, current, requestControl, recover } = await liveShow('beirut');
    await requestControl();
    const pending = backdate();
    const settings = server.db.getRow('settings', 'singleton')!;
    const air = scope === 'global' ? { mode: 'disabled' }
      : { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'disabled' }] };
    server.db.writeRow('settings', 'singleton', {
      ...settings.d, moduleAccess: { ...settings.d.moduleAccess, air },
    }, settings.p, null);
    expect((await recover(undefined, { stationId: 'gaza' })).code).toBe('FORBIDDEN');
    expect(current().v).toBe(pending.v);
    expect(recoveryEntries(pending.id)).toHaveLength(0);
  });
});

describe('immediate administrative takeover of live control', () => {
  const takeoverEntries = (id: string) => server.db.listAuditEntriesForTarget('onAir', id, 20)
    .filter(row => row.d.actionType === 'ON_AIR_CONTROL_TAKEOVER');
  const takeover = { controlAction: 'takeover', recoveryReason: reason };

  it('transfers a fresh live session without a request, preserving its rundown and timing', async () => {
    const { admin, director, current, sync, second, id } = await liveShow('beirut');
    const before = current();
    expect(before.d.controlRequest).toBeUndefined();
    const started = Date.now();
    const result = await sync(admin, before.v, {
      ...takeover, recoveryReason: `   ${reason}   `, operatorId: 'ignored', operatorName: 'ignored',
      startedAt: 'ignored', segmentStartedAt: 'ignored', transferredAt: 'ignored', log: [],
    });
    expect(result.ok).toBe(true);
    const after = current();
    expect(after.d).toEqual({
      ...before.d, operatorId: 'usr-1', operatorName: server.db.getRow('users', 'usr-1')!.d.fullName,
      transferredAt: expect.any(String),
    });
    expect(Date.parse(after.d.transferredAt)).toBeGreaterThanOrEqual(started);
    expect(JSON.stringify(result.row.d)).not.toContain(reason);
    const entries = takeoverEntries(id);
    expect(entries).toHaveLength(1);
    expect(entries[0].d).toMatchObject({ severity: 'WARNING', userId: 'usr-1', details: expect.stringContaining(reason) });
    expect(entries[0].d.details).toContain(before.d.operatorId);
    expect(entries[0].d.details).not.toContain(`   ${reason}`);
    expect(entries[0].d.details).not.toContain(`${reason}   `);
    expect(recoveryEntries(id)).toHaveLength(0);
    expect((await sync(director, after.v, { status: 'ENDED' })).code).toBe('CONFLICT');
    expect((await sync(admin, after.v, { currentSegmentId: second.id })).ok).toBe(true);
  });

  it('rejects a stale version and clears a fresh third-party request only on successful takeover', async () => {
    const { admin, current, sync, requestControl, id } = await liveShow();
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    const stale = current().v;
    await requestControl(producer);
    const pending = current();
    expect((await sync(admin, stale, takeover)).code).toBe('CONFLICT');
    expect(current().v).toBe(pending.v);
    expect(takeoverEntries(id)).toHaveLength(0);
    expect((await sync(admin, pending.v, { ...takeover, recoveryReason: 'س'.repeat(300) })).ok).toBe(true);
    expect(current().d.operatorId).toBe('usr-1');
    expect(current().d.controlRequest).toBeUndefined();
    expect(takeoverEntries(id)[0].d.details).toContain(pending.d.controlRequest.userId);
  });

  it('requires a super admin and a reason of 10 to 300 characters after trimming', async () => {
    const { admin, current, sync, id } = await liveShow();
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    const version = current().v;
    expect((await sync(producer, version, takeover)).code).toBe('FORBIDDEN');
    for (const recoveryReason of [undefined, '  123456789  ', 'ا          ب', 'س'.repeat(301)]) {
      expect((await sync(admin, version, { ...takeover, recoveryReason })).code).toBe('INVALID');
    }
    expect(current().v).toBe(version);
    expect(takeoverEntries(id)).toHaveLength(0);
    expect((await sync(admin, version, { ...takeover, recoveryReason: '  1234567890  ' })).ok).toBe(true);
  });

  it('checks the actual station again when air access is withdrawn', async () => {
    const { admin, current, sync, id } = await liveShow('beirut');
    const version = current().v;
    const settings = server.db.getRow('settings', 'singleton')!;
    const air = { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'disabled' }] };
    server.db.writeRow('settings', 'singleton', {
      ...settings.d, moduleAccess: { ...settings.d.moduleAccess, air },
    }, settings.p, null);
    expect((await sync(admin, version, { ...takeover, stationId: 'gaza' })).code).toBe('FORBIDDEN');
    expect(current().v).toBe(version);
    expect(takeoverEntries(id)).toHaveLength(0);
  });
});
