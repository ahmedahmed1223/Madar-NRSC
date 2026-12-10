import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { reserveAuthenticatedGatewayAttempt } from '../../src/server/aiGatewayCurrentActor';
import type { GatewayAttemptPin } from '../../src/server/aiGatewayAttemptQuota';
import { createTestServer } from '../helpers';

it('reserves one no-egress attempt only for the current employee, installation, and feature', async () => {
  const fixture = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  const { db } = fixture;
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No egress expected'));
  try {
    const editor = db.listCollection('users').find(row => row.d.email === 'editor@akhbar.tv')!;
    const settings = db.getRow('settings', 'singleton')!;
    const policy = ['news.view', 'news.edit_own', '!episodes.create', '!episodes.edit'];
    db.writeRow('users', editor.id, { ...editor.d, customPermissions: policy }, editor.p, null);
    const actor = { userId: editor.id, sessionId: 'ai-test-editor' };
    db.createSession(actor.sessionId, actor.userId, 60_000, undefined, undefined);
    const now = Date.now();
    const pin = {
      databaseId: db.dbId, actorId: editor.id, stationId: editor.d.stationId ?? null, departmentId: editor.d.departmentId ?? null,
      feature: 'newsroom', requestId: 'req-1', attemptId: 'attempt-1', utcDay: new Date(now).toISOString().slice(0, 10),
    } as const;
    const call = (input: GatewayAttemptPin = pin, principal = actor) => reserveAuthenticatedGatewayAttempt(db, principal, input, 1, now);
    const unavailable = { kind: 'unavailable' };
    expect(call(pin, { ...actor, userId: 'foreign-actor' })).toEqual(unavailable);
    expect(call({ ...pin, actorId: 'foreign-actor' })).toEqual(unavailable);
    expect(call({ ...pin, stationId: 'foreign-station' })).toEqual(unavailable);
    expect(call({ ...pin, departmentId: 'foreign-department' })).toEqual(unavailable);
    expect(call({ ...pin, databaseId: 'other-installation' })).toEqual(unavailable);
    expect(reserveAuthenticatedGatewayAttempt(db, actor, { ...pin, feature: 'programmes' }, 1, now)).toEqual(unavailable);
    const sqlite = new DatabaseSync(resolve(fixture.dir, 'newsroom.sqlite'));
    const ledger = 'ai_gateway_one_attempt_quota_v1';
    try {
      const updateExpiry = sqlite.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?');
      updateExpiry.run('not-a-timestamp', actor.sessionId);
      expect(call()).toEqual(unavailable);
      expect(db.getMeta(ledger)).toBeNull();
      updateExpiry.run(new Date(Date.now() - 60_000).toISOString(), actor.sessionId);
      expect(call()).toEqual(unavailable);
      expect(db.getMeta(ledger)).toBeNull();
      updateExpiry.run(new Date(Date.now() + 60_000).toISOString(), actor.sessionId);
      sqlite.prepare("DELETE FROM meta WHERE key = 'db_id'").run();
      expect(call()).toEqual(unavailable);
      expect(db.getMeta('db_id')).toBeNull();
      expect(db.getMeta(ledger)).toBeNull();
      db.setMeta('db_id', pin.databaseId);
    } finally { sqlite.close(); }
    expect(call()).toEqual({ kind: 'recorded' });
    const recordedLedger = db.getMeta(ledger);
    expect(JSON.parse(recordedLedger!)).toEqual({ day: pin.utcDay, receipts: [pin] });
    expect(call()).toEqual({ kind: 'duplicate' });
    expect(call({ ...pin, requestId: 'req-2', attemptId: 'attempt-2' })).toEqual({ kind: 'budget-exhausted' });
    db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { news: { mode: 'disabled' } } }, settings.p, null);
    expect(call()).toEqual(unavailable);
    db.writeRow('settings', settings.id, settings.d, settings.p, null);
    db.writeRow('users', editor.id, { ...editor.d, customPermissions: ['!news.create', '!news.edit_any', '!news.edit_own'] }, editor.p, null);
    expect(call()).toEqual(unavailable);
    db.writeRow('users', editor.id, { ...editor.d, customPermissions: policy }, editor.p, null);
    expect(call()).toEqual({ kind: 'duplicate' });
    db.deleteSession(actor.sessionId);
    expect(call()).toEqual(unavailable);
    expect(db.getMeta(ledger)).toBe(recordedLedger);
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
    fixture.close();
  }
});
