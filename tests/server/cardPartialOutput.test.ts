import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let editor: request.Agent;
let worker: request.Agent;
let reviewer: request.Agent;
const cardId = 'card-partial-output';

beforeAll(async () => {
  server = await createTestServer();
  const account = server.db.getRow('users', 'usr-10')!;
  server.db.writeRow('users', account.id, { ...account.d, role: 'QUALITY', departmentId: 'quality' }, account.p, null);
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
  worker = await loginAgent(server.app, 'journalist@akhbar.tv');
  reviewer = await loginAgent(server.app, 'crew@akhbar.tv');
});
afterAll(() => server.close());

const current = () => server.db.getRow('productionCards', cardId)!;
const save = async (agent: request.Agent, d: any, baseV?: number) => {
  const result = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
    ops: [{ c: 'productionCards', op: 'upsert', id: cardId, d, baseV }],
  });
  return result.body.results[0];
};
const edit = async (agent: request.Agent, fn: (d: any) => any) => {
  const row = current();
  return save(agent, fn(row.d), row.v);
};
describe('structured partial output', () => {
  it('keeps partial writes separate even when the assignee also manages the card', async () => {
    const id = 'partial-manager-output-only';
    const stored = await editor.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{ c: 'productionCards', op: 'upsert', id, d: {
      id, title: 'إفادة في تكليف المدير', kind: 'PROGRAM', priority: 'NORMAL', status: 'OPEN', ownerId: 'usr-2',
      script: 'نص غير معتمد', steps: [
        { id: 'copy', type: 'edit', status: 'IN_PROGRESS', complexity: 1, assigneeId: 'usr-2' },
        { id: 'followup', type: 'prep', status: 'TODO', complexity: 1, assigneeId: 'usr-2' },
      ],
    } }] });
    expect(stored.body.results[0]).toMatchObject({ ok: true });
    const savePartial = async (patch: (card: any) => any, extraLog: any[] = []) => {
      const row = server.db.getRow('productionCards', id)!;
      const d = { ...patch(row.d), log: [...row.d.log, {
        id: 'manager-partial-a', kind: 'NOTE', stepId: 'copy', text: 'إفادة المدير بصفته مكلّفًا', delivery: 'PARTIAL', partial: {},
      }, ...extraLog] };
      const result = await editor.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{ c: 'productionCards', op: 'upsert', id, d, baseV: row.v }] });
      return result.body.results[0];
    };
    expect(await savePartial(card => ({ ...card, scriptApproved: true }))).toMatchObject({ ok: false });
    expect(await savePartial(card => ({ ...card, steps: card.steps.map((step: any) => step.id === 'copy' ? { ...step, assigneeId: 'usr-3' } : step) }))).toMatchObject({ ok: false });
    expect(await savePartial(card => ({ ...card, steps: card.steps.map((step: any) => step.id === 'followup' ? { ...step, status: 'DONE' } : step) }))).toMatchObject({ ok: false });
    expect(await savePartial(card => card, [{ id: 'extra-decision', kind: 'NOTE', text: 'قرار منفصل', decision: true }])).toMatchObject({ ok: false });
    expect(await savePartial(card => ({ ...card, updatedAt: '2026-12-08T00:15:00.000Z' }))).toMatchObject({ ok: true });
    const card = server.db.getRow('productionCards', id)!.d;
    expect(card.scriptApproved).toBe(false);
    expect(card.updatedAt).not.toBe('2026-12-08T00:15:00.000Z');
    expect(card.steps.map((step: any) => [step.status, step.assigneeId])).toEqual([['IN_PROGRESS', 'usr-2'], ['TODO', 'usr-2']]);
  });

  const sourceId = 'partial-source-video';
  const otherId = 'partial-other-video';
  const link = { label: 'ملاحظات التصوير', url: 'https://example.com/shot-notes' };
  const metadata = { remaining: 'ينقص تسجيل الاستديو', range: { mediaId: sourceId, startSeconds: 3, endSeconds: 12 } };
  const append = (card: any, partial = metadata, id = 'partial-a') => ({
    ...card, log: [...card.log, { id, kind: 'NOTE', delivery: 'PARTIAL', stepId: 'copy',
      text: 'إفادة التصوير', mediaIds: [sourceId], deliveryLinks: [link], partial }],
  });

  it('stores only valid authorized source context, keeps step open and survives a lost acknowledgment', async () => {
    for (const id of [sourceId, otherId]) server.db.writeRow('media', id, {
      id, mediaType: 'VIDEO', title: 'لقطة اختبار', durationSeconds: 30,
    }, 0, null);
    expect(await save(editor, {
      id: cardId, title: 'مخرجات التصوير', kind: 'PROGRAM', priority: 'NORMAL', status: 'OPEN',
      mediaIds: [sourceId], links: [link],
      steps: [{ id: 'copy', type: 'edit', status: 'IN_PROGRESS', complexity: 1, assigneeId: 'usr-3', reviewerId: 'usr-10' }],
    })).toMatchObject({ ok: true });
    expect(await edit(reviewer, append)).toMatchObject({ ok: false });
    expect(await edit(worker, card => append(card, { ...metadata, range: { ...metadata.range, endSeconds: 31 } }))).toMatchObject({ ok: false });
    expect(await edit(worker, card => append(card, { ...metadata, range: { ...metadata.range, mediaId: otherId } }))).toMatchObject({ ok: false });
    expect(await edit(worker, card => append(card, { ...metadata, range: { ...metadata.range, startSeconds: 12 } }))).toMatchObject({ ok: false });
    const foreignLink = { label: 'رابط غير مرتبط', url: 'https://example.com/not-attached' };
    expect(await edit(worker, card => {
      const output = append(card);
      return { ...output, log: [...card.log, { ...output.log.at(-1), deliveryLinks: [foreignLink] }], links: [...card.links, foreignLink] };
    })).toMatchObject({ ok: false });
    expect(await edit(worker, card => ({ ...append(card), steps: card.steps.map((step: any) => ({ ...step, status: 'BLOCKED', blockedReason: 'سبب' })) }))).toMatchObject({ ok: false });
    const asset = server.db.getRow('media', sourceId)!;
    server.db.writeRow('media', sourceId, { ...asset.d, deletedAt: '2026-01-01T10:00:00Z' }, 0, null);
    expect(await edit(worker, append)).toMatchObject({ ok: false });
    server.db.writeRow('media', sourceId, { ...asset.d, durationSeconds: undefined }, 0, null);
    expect(await edit(worker, card => append(card, { ...metadata, range: { ...metadata.range, endSeconds: 50 } }, 'partial-unverified'))).toMatchObject({ ok: true });
    expect(current().d.log.at(-1).partial.range.endSeconds).toBe(50);
    server.db.writeRow('media', sourceId, asset.d, 0, null);
    const before = current();
    // Reuse the same stale request after its first response was lost.
    expect(await save(worker, append(before.d), before.v)).toMatchObject({ ok: true });
    const notices = server.db.listCollection('notifications').length;
    expect(await save(worker, append(before.d), before.v)).toMatchObject({ ok: true });
    expect(server.db.listCollection('notifications')).toHaveLength(notices);
    expect(current().d.steps[0].status).toBe('IN_PROGRESS');
    expect(current().d.log.filter((entry: any) => entry.id === 'partial-a')).toEqual([
      expect.objectContaining({ id: 'partial-a', partial: metadata, byId: 'usr-3', mediaIds: [sourceId], deliveryLinks: [link] }),
    ]);
    expect(await edit(worker, card => ({ ...card, log: card.log.map((entry: any) => entry.id === 'partial-a' ? { ...entry, partial: { remaining: 'تغيير' } } : entry) }))).toMatchObject({ ok: false });
    const delayed = current();
    expect(await edit(editor, card => ({ ...card, title: 'اسم راجعه المدير أثناء انقطاع الاتصال' }))).toMatchObject({ ok: true });
    expect(await save(worker, append(delayed.d, { ...metadata, remaining: 'ينقص التعليق' }, 'partial-b'), delayed.v)).toMatchObject({ ok: true });
    expect(current().d.title).toBe('اسم راجعه المدير أثناء انقطاع الاتصال');
    expect(current().d.log.filter((entry: any) => ['partial-a', 'partial-b'].includes(entry.id)).map((entry: any) => entry.partial.remaining)).toEqual(['ينقص تسجيل الاستديو', 'ينقص التعليق']);
    expect(server.db.listCollection('workLogCompletions').some(row => row.d.source.id === cardId)).toBe(false);
  });
});
