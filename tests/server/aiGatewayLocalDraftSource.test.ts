import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { authorizeGatewayLocalDraftSource, type LocalDraftSource } from '../../src/server/aiGatewayLocalDraftSource';
import { createTestServer } from '../helpers';

it('authorizes only a current local-only draft citation, without returning text or charging the attempt', async () => {
  const fixture = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  const { db } = fixture;
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No egress expected'));
  try {
    const editor = db.getRow('users', 'usr-2')!;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [{ id: 'gaza', name: 'غزة' }, { id: 'beirut', name: 'بيروت' }] }, settings.p, null);
    db.writeRow('users', editor.id, { ...editor.d, stationId: 'gaza' }, editor.p, null);
    const session = { userId: editor.id, sessionId: 'ai-local-source-editor' };
    db.createSession(session.sessionId, session.userId, 60_000, undefined, undefined);
    const id = 'gateway-private-draft';
    const draft = { id, title: 'خاص', content: 'سطر لا يغادر النظام', status: 'DRAFT', stationId: 'gaza', authorId: editor.id };
    db.writeRow('news', id, draft, 0, null);
    const pin = { databaseId: db.dbId, id, revision: db.getRow('news', id)!.v };
    const classification = vi.fn((_source: LocalDraftSource): 'local-only' | 'external' | undefined => 'local-only');
    const check = (source = pin) => authorizeGatewayLocalDraftSource(db, session, source, classification);
    const denied = { kind: 'unavailable' };
    const rev = db.currentRev();
    expect(check()).toEqual({ kind: 'authorized-local-only', source: pin });
    expect(check({ ...pin, databaseId: 'foreign-db' })).toEqual(denied);
    expect(check({ ...pin, revision: pin.revision + 1 })).toEqual(denied);
    classification.mockReturnValueOnce(undefined).mockReturnValueOnce('external');
    expect(check()).toEqual(denied);
    expect(check()).toEqual(denied);
    expect(classification).toHaveBeenCalledTimes(3);
    expect(db.currentRev()).toBe(rev);
    expect(db.getMeta('ai_gateway_one_attempt_quota_v1')).toBeNull();
    db.writeRow('news', id, { ...draft, content: 'تعديل لاحق' }, 0, null);
    expect(check()).toEqual(denied);
    const changedPin = { ...pin, revision: db.getRow('news', id)!.v };
    expect(check(changedPin)).toEqual({ kind: 'authorized-local-only', source: changedPin });
    db.writeRow('news', id, { ...draft, stationId: 'beirut' }, 0, null);
    expect(check({ ...pin, revision: db.getRow('news', id)!.v })).toEqual(denied);
    expect(classification).toHaveBeenCalledTimes(4);
    db.writeRow('news', id, draft, 0, null);
    const ownPin = { ...pin, revision: db.getRow('news', id)!.v };
    const sqlite = new DatabaseSync(resolve(fixture.dir, 'newsroom.sqlite'));
    try {
      const updateExpiry = sqlite.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?');
      const assertNoClassifier = () => {
        classification.mockClear();
        expect(check(ownPin)).toEqual(denied);
        expect(classification).not.toHaveBeenCalled();
      };
      updateExpiry.run('not-a-timestamp', session.sessionId);
      assertNoClassifier();
      updateExpiry.run(new Date(Date.now() - 60_000).toISOString(), session.sessionId);
      assertNoClassifier();
      updateExpiry.run(new Date(Date.now() + 60_000).toISOString(), session.sessionId);
      const currentAccount = db.getRow('users', editor.id)!;
      db.writeRow('users', editor.id, { ...currentAccount.d, customPermissions: ['!news.view'] }, currentAccount.p, null);
      assertNoClassifier();
      db.writeRow('users', editor.id, currentAccount.d, currentAccount.p, null);
      expect(check(ownPin)).toEqual({ kind: 'authorized-local-only', source: ownPin });
      db.setMeta('db_id', 'other-installation');
      assertNoClassifier();
      expect(db.getMeta('db_id')).toBe('other-installation');
      sqlite.prepare("DELETE FROM meta WHERE key = 'db_id'").run();
      expect(db.getMeta('db_id')).toBeNull();
      assertNoClassifier();
      expect(db.getMeta('db_id')).toBeNull();
      db.setMeta('db_id', ownPin.databaseId);
      expect(check(ownPin)).toEqual({ kind: 'authorized-local-only', source: ownPin });
    } finally { sqlite.close(); }
    db.deleteSession(session.sessionId);
    classification.mockClear();
    expect(check(ownPin)).toEqual(denied);
    expect(classification).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
    fixture.close();
  }
});
