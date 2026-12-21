import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { workspaceScopeKey } from '../../src/server/aiWorkspace/threads';
import { workspaceTurnJournal } from '../../src/server/aiWorkspace/turnJournal';
import { runScheduledWrites } from '../../src/server/scheduledBusinessWrites';

const threads = '/api/v1/ai-workspace/threads';
const review = '/api/v1/ai-workspace/oversight';
const settings = '/api/v1/admin/ai/service-settings';
const web = { 'X-NRCS-Client': 'web' };

it('keeps retention and oversight off by default even for an administrator', async () => {
  const server = await createTestServer();
  try {
    const owner = await loginAgent(server.app, 'admin@akhbar.tv');
    const initial = (await owner.get(settings)).body.data;
    expect(initial.canSetConversationDays).toBeUndefined();
    const values = { ...initial.values, finOps: { ...initial.values.finOps, conversationDays: 90 } };
    await owner.put(settings).set(web).send({ expectedVersion: initial.version, values, confirmConversationDays: 90 }).expect(403);
    expect((await owner.get(threads)).body.canReview).toBeUndefined();
    await owner.post(review).set(web).send({ reason: 'quality' }).expect(404);
    expect(await runScheduledWrites(server.db, { job: 'aiConversationRetention', now: Date.now() })).toEqual({ skipped: 'disabled' });
  } finally { server.close(); }
});

it('requires notice, reason, and a current exact scope, and never exposes legacy chats, drafts or incomplete turns', async () => {
  const server = await createTestServer({ AI_WORKSPACE_SUPERVISION_ENABLED: 'true' });
  try {
    const { db } = server;
    const cfg = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', 'singleton', { ...cfg.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'other', name: 'أخرى', linkedIds: [] },
    ] }, cfg.p, null);
    for (const id of ['usr-1', 'usr-2', 'usr-3']) {
      const user = db.getRow('users', id)!;
      db.writeRow('users', id, { ...user.d, stationId: id === 'usr-3' ? 'other' : 'gaza', departmentId: 'newsroom' }, user.p, null);
    }
    const owner = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const other = await loginAgent(server.app, 'journalist@akhbar.tv');
    const create = { requestId: randomUUID(), title: 'محادثة خاصة' };
    const blocked = await editor.post(threads).set(web).send(create).expect(409);
    expect(blocked.body.code).toBe('AI_SUPERVISION_NOTICE');
    expect((await editor.get(threads)).body.data).toEqual([]);
    const ack = { ...create, supervisionAcknowledged: 'notice-v1' };
    const thread = (await editor.post(threads).set(web).send(ack).expect(201)).body.data;
    const foreign = (await other.post(threads).set(web).send(ack).expect(201)).body.data;
    expect(thread.supervised).toBe(true);
    await editor.put(threads + '/' + thread.id + '/draft').set(web).send({ version: 0, text: 'سر المسودة' }).expect(200);
    const scope = workspaceScopeKey(db.getRow('users', 'usr-2')!.d);
    const oldId = 'ai-thread-' + '3'.repeat(64);
    db.setMeta('aiWorkspace:thread:' + scope + ':' + oldId, JSON.stringify({
      initialTitle: 'قديم', thread: { ...thread, id: oldId, supervised: undefined },
    }));
    const journal = workspaceTurnJournal(db, scope, thread.id);
    const sent = journal.begin('first', { input: 'سؤال مكتمل', model: 'fixture', provider: 'ollama' });
    journal.write(sent.turn.id, 'جواب مكتمل', 'complete');
    journal.begin('pending', { input: 'طلب معلّق', model: 'fixture', provider: 'ollama' });
    expect((await owner.get(threads)).body.canReview).toBe(true);
    await editor.post(review).set(web).send({ reason: 'quality' }).expect(403);
    await owner.post(review).set(web).send({}).expect(400);
    const list = await owner.post(review).set(web).send({ reason: 'quality' }).expect(200);
    expect(list.body.data.threads.map((item: { id: string }) => item.id)).toEqual([thread.id]);
    const read = (id: string, ownerId = 'usr-2') => owner.post(review).set(web).send({ reason: 'quality', selection: { id, ownerId } });
    await read(oldId).expect(404);
    await read(foreign.id, 'usr-3').expect(404);
    const result = await read(thread.id).expect(200);
    expect(result.body.data.turns).toEqual([{ input: 'سؤال مكتمل', output: 'جواب مكتمل', createdAt: sent.turn.createdAt }]);
    expect(result.text).not.toContain('سر المسودة');
    const events = db.listCollection('auditLogs').map(row => row.d).filter(item => item.actionType.startsWith('AI_SUPERVISION_'));
    expect(events).toHaveLength(2);
    expect(events[0].details).toContain('جودة');
    expect(JSON.stringify(events)).not.toContain('مكتمل');
    expect(JSON.stringify(events)).not.toContain(thread.id);
    const admin = db.getRow('users', 'usr-1')!;
    db.writeRow('users', 'usr-1', { ...admin.d, role: 'ADMIN' }, admin.p, null);
    await read(thread.id).expect(403);
  } finally { server.close(); }
});

it('requires explicit dual activation and removes only idle intact journals, preserving drafts and pending work', async () => {
  const server = await createTestServer({ AI_WORKSPACE_RETENTION_ENABLED: 'true' });
  try {
    const { db } = server;
    const owner = await loginAgent(server.app, 'admin@akhbar.tv');
    const initial = (await owner.get(settings)).body.data;
    const values = { ...initial.values, finOps: { ...initial.values.finOps, conversationDays: 90 } };
    const payload = { expectedVersion: initial.version, values };
    await owner.put(settings).set(web).send(payload).expect(403);
    await owner.put(settings).set(web).send({ ...payload, confirmConversationDays: 90 }).expect(200);
    const now = Date.now();
    const old = now - 100 * 86400000;
    const scope = workspaceScopeKey(db.getRow('users', 'usr-1')!.d);
    const make = async (kind: string) => {
      const { id } = (await owner.post(threads).set(web).send({ requestId: randomUUID() }).expect(201)).body.data;
      const suffix = scope + ':' + id;
      const key = 'aiWorkspace:thread:' + suffix;
      const saved = JSON.parse(db.getMeta(key)!);
      if (kind !== 'recent') {
        saved.thread.createdAt = saved.thread.updatedAt = new Date(old).toISOString();
        db.setMeta(key, JSON.stringify(saved));
      }
      const journal = workspaceTurnJournal(db, scope, id);
      const { turn } = journal.begin(kind, { input: 'نص سري', model: 'demo', provider: 'ollama' }, old);
      if (kind !== 'pending') journal.write(turn.id, 'رد سري', 'complete');
      if (kind === 'draft') db.setMeta('aiWorkspace:draft:' + suffix, JSON.stringify({ version: 1, text: 'مسودة' }));
      return { key, suffix };
    };
    const expired = await make('expire');
    const draft = await make('draft');
    const pending = await make('pending');
    const recent = await make('recent');
    const run = () => runScheduledWrites(db, { job: 'aiConversationRetention', now });
    expect(await run()).toMatchObject({ scanned: 4, deleted: 1 });
    expect(await run()).toEqual({ skipped: 'complete' });
    expect(db.getMeta(expired.key)).toBeNull();
    expect(db.listMetadataWithPrefix('aiWorkspace:turn:' + expired.suffix)).toHaveLength(0);
    expect(db.getMeta('aiWorkspace:turnIndex:' + expired.suffix)).toBeNull();
    for (const item of [draft, pending, recent]) expect(db.getMeta(item.key)).not.toBeNull();
    expect(db.listCollection('auditLogs').some(row => row.d.actionType === 'AI_CONVERSATION_RETENTION')).toBe(true);
  } finally { server.close(); }
});
