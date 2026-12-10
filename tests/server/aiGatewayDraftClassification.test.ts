import { expect, it, vi } from 'vitest';
import { authorizeClassifiedGatewayDraft, setGatewayDraftClassification } from '../../src/server/aiGatewayDraftClassification';
import { NewsroomDatabase } from '../../src/server/db';
import { createTestServer } from '../helpers';

it('keeps one durable classification audit and terminal revocation only for the exact current private draft', async () => {
  const fixture = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  const { db } = fixture;
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No egress'));
  const prefix = 'ai_gateway_draft_local_v1:';
  try {
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d,
      stations: [{ id: 'gaza', name: 'غزة' }, { id: 'beirut', name: 'بيروت' }] }, settings.p, null);
    const admin = db.getRow('users', 'usr-1')!;
    const editor = db.getRow('users', 'usr-2')!;
    for (const row of [admin, editor]) db.writeRow('users', row.id, { ...row.d, stationId: 'gaza' }, row.p, null);
    const manager = { userId: admin.id, sessionId: 'aig-classifier' };
    const author = { userId: editor.id, sessionId: 'aig-editor' };
    for (const session of [manager, author]) db.createSession(session.sessionId, session.userId, 60_000, undefined, undefined);
    const id = 'classifiable-news-draft';
    const draft = { id, title: 'PRIVATE-TITLE', content: 'PRIVATE-CONTENT', stationId: 'gaza', status: 'DRAFT', authorId: editor.id };
    db.writeRow('news', id, draft, 0, null);
    const pin = { id, revision: db.getRow('news', id)!.v, databaseId: db.dbId };
    const deny = { kind: 'unavailable' };
    const review = (operation: 'local-only' | 'revoke', source = pin, actor = manager) => setGatewayDraftClassification(db, actor, source, operation);
    const audit = () => db.listMetadataWithPrefix(prefix);
    const rev = db.currentRev();
    expect(authorizeClassifiedGatewayDraft(db, author, pin)).toEqual(deny);
    expect(review('local-only', pin, author)).toEqual(deny);
    expect(review('local-only', { ...pin, databaseId: 'foreign' })).toEqual(deny);
    expect(review('local-only', { ...pin, revision: pin.revision + 1 })).toEqual(deny);
    expect(review('local-only', { ...pin, id: 'missing-draft' })).toEqual(deny);
    expect(review('revoke')).toEqual(deny);
    expect(audit()).toEqual([]);
    expect(review('local-only')).toEqual({ kind: 'classified' });
    expect(authorizeClassifiedGatewayDraft(db, author, pin)).toEqual({ kind: 'authorized-local-only', source: pin });
    const issued = audit();
    expect(issued).toHaveLength(1);
    expect(issued[0].value).not.toMatch(/PRIVATE-TITLE|PRIVATE-CONTENT|aig-classifier/);
    expect(JSON.parse(issued[0].value)).toMatchObject({ source: pin, stationId: 'gaza', approved: { actorId: admin.id } });
    expect(review('local-only')).toEqual({ kind: 'unchanged' });
    expect(audit()).toEqual(issued);
    expect(db.currentRev()).toBe(rev);
    const fresh = new NewsroomDatabase(fixture.dir);
    try {
      expect(authorizeClassifiedGatewayDraft(fresh, author, pin)).toEqual({ kind: 'authorized-local-only', source: pin });
    } finally { fresh.close(); }
    const savedEditor = db.getRow('users', editor.id)!;
    db.writeRow('users', editor.id, { ...savedEditor.d, customPermissions: ['!news.view'] }, savedEditor.p, null);
    expect(authorizeClassifiedGatewayDraft(db, author, pin)).toEqual(deny);
    db.writeRow('users', editor.id, savedEditor.d, savedEditor.p, null);
    const validStored = JSON.parse(issued[0].value);
    const historicalBytes = JSON.stringify({ ...validStored, approved: { ...validStored.approved, at: '2020-01-01T00:00:00.000Z' } });
    db.setMeta(issued[0].key, historicalBytes);
    expect(authorizeClassifiedGatewayDraft(db, author, pin)).toEqual({ kind: 'authorized-local-only', source: pin });
    expect(review('local-only')).toEqual({ kind: 'unchanged' });
    expect(db.getMeta(issued[0].key)).toBe(historicalBytes);
    for (const invalid of [
      { ...validStored, approved: { ...validStored.approved, at: new Date(Date.now() + 60_000).toISOString() } },
      { ...validStored, approved: { ...validStored.approved, at: '2025-01-01T00:00:00Z' } },
      { ...validStored, revoked: { actorId: admin.id, at: new Date(Date.now() + 60_000).toISOString() } },
      { ...validStored, revoked: { actorId: admin.id, at: '2099-01-01T00:00:00.000000Z' } },
      { ...validStored, revoked: { actorId: admin.id, at: 'not-a-timestamp' } },
    ]) {
      const bytes = JSON.stringify(invalid);
      db.setMeta(issued[0].key, bytes);
      expect(authorizeClassifiedGatewayDraft(db, author, pin)).toEqual(deny);
      expect(review('local-only')).toEqual(deny);
      expect(review('revoke')).toEqual(deny);
      expect(db.getMeta(issued[0].key)).toBe(bytes);
    }
    db.setMeta(issued[0].key, '{malformed');
    expect(authorizeClassifiedGatewayDraft(db, author, pin)).toEqual(deny);
    expect(review('local-only')).toEqual(deny);
    expect(db.getMeta(issued[0].key)).toBe('{malformed');
    db.setMeta(issued[0].key, issued[0].value);
    const afterFixtureChanges = db.currentRev();
    expect(review('revoke')).toEqual({ kind: 'revoked' });
    expect(authorizeClassifiedGatewayDraft(db, author, pin)).toEqual(deny);
    expect(review('local-only')).toEqual(deny);
    const revoked = audit();
    expect(review('revoke')).toEqual({ kind: 'unchanged' });
    expect(audit()).toEqual(revoked);
    expect(JSON.parse(revoked[0].value)).toMatchObject({ approved: JSON.parse(issued[0].value).approved, revoked: { actorId: admin.id } });
    expect(db.currentRev()).toBe(afterFixtureChanges);
    db.writeRow('news', id, { ...draft, content: 'EDITED-PRIVATE-CONTENT' }, 0, null);
    const next = { ...pin, revision: db.getRow('news', id)!.v };
    expect(authorizeClassifiedGatewayDraft(db, author, next)).toEqual(deny);
    expect(review('local-only', pin)).toEqual(deny);
    db.deleteSession(manager.sessionId);
    expect(review('local-only', next)).toEqual(deny);
    expect(audit()).toEqual(revoked);
    expect(db.getMeta('ai_gateway_one_attempt_quota_v1')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
    fixture.close();
  }
});
