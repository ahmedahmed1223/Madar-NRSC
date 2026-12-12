import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let editor: request.Agent;
let worker: request.Agent;
let reviewer: request.Agent;

beforeAll(async () => {
  server = await createTestServer();
  const account = server.db.getRow('users', 'usr-10')!;
  server.db.writeRow('users', account.id, { ...account.d, role: 'QUALITY', departmentId: 'quality' }, account.p, null);
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
  worker = await loginAgent(server.app, 'journalist@akhbar.tv');
  reviewer = await loginAgent(server.app, 'crew@akhbar.tv');
});
afterAll(() => server.close());

const row = (id: string) => server.db.getRow('productionCards', id)!;
const save = async (agent: request.Agent, id: string, d: any, baseV?: number) => {
  const result = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
    ops: [{ c: 'productionCards', op: 'upsert', id, d, baseV }],
  });
  return result.body.results[0];
};
const append = async (agent: request.Agent, id: string, event: any, version = row(id)) => save(agent, id,
  { ...version.d, updatedAt: '2026-12-08T11:11:00Z', log: [...version.d.log, event] }, version.v);
const partial = (id: string, text: string, reviseOutputId?: string) => ({
  id, text, kind: 'NOTE', delivery: 'PARTIAL', stepId: 'copy',
  partial: { remaining: 'قيد العمل', ...(reviseOutputId ? { reviseOutputId } : {}) },
});
const decision = (id: string, outputId: string, outcome: string, text = 'راجع الصوت') => ({
  id, text, kind: 'NOTE', stepId: 'copy', partialReview: { outputId, outcome },
  byId: 'caller-claimed', at: '2000-01-01T00:00:00Z',
});
const seed = async (id: string, reviewerId?: string) => save(editor, id, {
  id, title: 'مراجعة تسليم جزئي', ownerId: 'usr-2', kind: 'PROGRAM', priority: 'NORMAL', status: 'OPEN', script: 'نص',
  steps: [{ id: 'copy', type: 'edit', status: 'IN_PROGRESS', complexity: 1, assigneeId: 'usr-3', reviewerId }],
});

describe('partial review and revision', () => {
  it('names exactly one authorized reviewer and preserves every revision and decision', async () => {
    const id = 'configured-partial-review';
    const original = 'reviewed-line-1';
    const other = 'unrelated-partial-review';
    expect(await seed(id, 'usr-10')).toMatchObject({ ok: true });
    expect(await seed(other, 'usr-10')).toMatchObject({ ok: true });
    expect(await append(worker, id, partial(original, 'النسخة الأولى'))).toMatchObject({ ok: true });
    expect(await append(worker, other, partial('other-output', 'تكليف آخر'))).toMatchObject({ ok: true });
    const originalEntry = row(id).d.log.find((e: any) => e.id === original);
    expect(await append(editor, id, decision('denied-manager', original, 'RETURNED'))).toMatchObject({ ok: false });
    expect(await append(worker, id, decision('denied-assignee', original, 'RETURNED'))).toMatchObject({ ok: false });
    expect(await append(reviewer, id, decision('wrong-card', 'other-output', 'RETURNED'))).toMatchObject({ ok: false });
    expect(await append(reviewer, id, decision('empty-reason', original, 'RETURNED', '   '))).toMatchObject({ ok: false });
    expect(await append(worker, id, partial('too-soon', 'تسليم قبل الإرجاع', original))).toMatchObject({ ok: false });

    const before = row(id);
    const returnEvent = decision('return-first', original, 'RETURNED');
    const noticeCount = server.db.listCollection('notifications').length;
    expect(await append(reviewer, id, returnEvent, before)).toMatchObject({ ok: true });
    expect(server.db.listCollection('notifications')).toHaveLength(noticeCount);
    expect(await append(reviewer, id, returnEvent, before)).toMatchObject({ ok: true });
    expect(server.db.listCollection('notifications')).toHaveLength(noticeCount);
    expect(await append(reviewer, id, decision('duplicate-decision', original, 'REVIEWED'))).toMatchObject({ ok: false });
    expect(await append(editor, id, partial('wrong-worker', 'محاولة مدير', original))).toMatchObject({ ok: false });
    const version = row(id);
    const second = partial('reviewed-line-2', 'النسخة الجديدة', original);
    expect(await append(worker, id, second, version)).toMatchObject({ ok: true });
    expect(await append(worker, id, second, version)).toMatchObject({ ok: true });
    expect(await append(worker, id, partial('revision-fork', 'نسخة مكررة', original))).toMatchObject({ ok: false });
    expect(await append(reviewer, id, decision('review-second', 'reviewed-line-2', 'REVIEWED'))).toMatchObject({ ok: true });
    const saved = row(id).d;
    expect(saved.log.find((e: any) => e.id === original)).toEqual(originalEntry);
    expect(saved.log.filter((e: any) => e.id === 'return-first')).toEqual([expect.objectContaining({
      kind: 'STEP', byId: 'usr-10', text: 'راجع الصوت', partialReview: { outputId: original, outcome: 'RETURNED' },
    })]);
    expect(saved.log.find((e: any) => e.id === 'return-first').at).not.toBe(returnEvent.at);
    expect(saved.log.filter((e: any) => e.id === 'reviewed-line-2')).toEqual([expect.objectContaining({
      byId: 'usr-3', partial: { remaining: 'قيد العمل', reviseOutputId: original, rootOutputId: original, revision: 2 },
    })]);
    expect(saved.steps).toEqual(before.d.steps);
    expect(saved.scriptApproved).toBe(false);
    expect(server.db.listCollection('workLogCompletions').some(item => item.d.source.id === id)).toBe(false);
  });

  it('retains partial versions and attributes one achievement only after the named reviewer accepts the final output', async () => {
    const id = 'partial-to-approved-final';
    expect(await seed(id, 'usr-10')).toMatchObject({ ok: true });
    expect(await append(worker, id, partial('first-version', 'النسخة الأولى'))).toMatchObject({ ok: true });
    expect(await append(reviewer, id, decision('first-return', 'first-version', 'RETURNED'))).toMatchObject({ ok: true });
    expect(await append(worker, id, partial('second-version', 'النسخة الثانية', 'first-version'))).toMatchObject({ ok: true });
    expect(await append(reviewer, id, decision('second-reviewed', 'second-version', 'REVIEWED'))).toMatchObject({ ok: true });
    const preFinal = row(id);
    const steps = (card: any, status: string, note?: string) => card.steps.map((step: any) =>
      step.id === 'copy' ? { ...step, status, ...(note ? { note } : {}) } : step);
    const achievements = () => server.db.listCollection('workLogCompletions').filter(item => item.d.source.id === id && item.d.stepId === 'copy');
    expect(await save(worker, id, { ...preFinal.d, steps: steps(preFinal.d, 'DONE') }, preFinal.v)).toMatchObject({ ok: false });
    expect(achievements()).toHaveLength(0);
    const final = { id: 'official-final', kind: 'NOTE', stepId: 'copy', delivery: 'FINAL', text: 'النسخة النهائية' };
    expect(await save(worker, id, { ...preFinal.d, steps: steps(preFinal.d, 'IN_REVIEW', final.text), log: [...preFinal.d.log, final] },
      preFinal.v)).toMatchObject({ ok: true });
    const awaiting = row(id);
    const withoutPendingStep = awaiting.d.steps.filter((step: { id: string }) => step.id !== 'copy');
    expect(await save(editor, id, { ...awaiting.d, steps: withoutPendingStep }, awaiting.v)).toMatchObject({
      ok: false, message: expect.stringContaining('المراجعة'),
    });
    expect(row(id)).toEqual(awaiting);
    expect(await save(editor, id, { ...awaiting.d, steps: steps(awaiting.d, 'DONE') }, awaiting.v)).toMatchObject({ ok: false });
    expect(achievements()).toHaveLength(0);
    expect(await save(reviewer, id, { ...awaiting.d, steps: steps(awaiting.d, 'DONE') }, awaiting.v)).toMatchObject({ ok: true });
    const approved = row(id);
    expect(approved.d.steps[0]).toMatchObject({ status: 'DONE', doneById: 'usr-10' });
    for (const entry of preFinal.d.log) expect(approved.d.log.find((candidate: any) => candidate.id === entry.id)).toEqual(entry);
    expect(approved.d.log.find((entry: any) => entry.id === final.id)).toMatchObject({ ...final, byId: 'usr-3' });
    expect(achievements().map(item => item.d)).toEqual([expect.objectContaining({
      employeeId: 'usr-3', reviewStatus: 'approved', source: { kind: 'productionCard', id }, stepId: 'copy',
    })]);
  });

  it('uses the current governing manager only if no named reviewer, and rejects stale dispositional authority', async () => {
    const id = 'governed-partial-review';
    expect(await seed(id)).toMatchObject({ ok: true });
    expect(await append(worker, id, partial('governed-output', 'إفادة'))).toMatchObject({ ok: true });
    const before = row(id);
    expect(await save(editor, id, { ...before.d, steps: before.d.steps.map((step: any) => ({ ...step, reviewerId: 'usr-10' })) }, before.v)).toMatchObject({ ok: true });
    expect(await append(editor, id, decision('expired-fallback', 'governed-output', 'REVIEWED'), before)).toMatchObject({ ok: false });
    const changed = row(id);
    expect(await save(editor, id, { ...changed.d, steps: changed.d.steps.map((step: any) => ({ ...step, reviewerId: undefined })) }, changed.v)).toMatchObject({ ok: true });
    expect(await append(reviewer, id, decision('revoked-named-reviewer', 'governed-output', 'REVIEWED'), changed)).toMatchObject({ ok: false });
    expect(await append(editor, id, decision('current-fallback', 'governed-output', 'REVIEWED'))).toMatchObject({ ok: true });
  });

  it('denies branches without governing scope and preserves a returned version on uploader reassignment', async () => {
    const settings = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', settings.id, { ...settings.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] }, settings.p, null);
    const adminAccount = server.db.getRow('users', 'usr-1')!;
    const editorAccount = server.db.getRow('users', 'usr-2')!;
    server.db.writeRow('users', adminAccount.id, { ...adminAccount.d, stationId: 'gaza' }, adminAccount.p, null);
    server.db.writeRow('users', editorAccount.id, { ...editorAccount.d, stationId: 'beirut', managedStationIds: [], managedGroupIds: [] }, editorAccount.p, null);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    try {
      const id = 'gaza-partial-review';
      expect(await save(admin, id, {
        id, title: 'تسليم محطة غزة', ownerId: 'usr-1', kind: 'PROGRAM', priority: 'NORMAL', status: 'OPEN',
        steps: [{ id: 'copy', type: 'edit', status: 'IN_PROGRESS', complexity: 1, assigneeId: 'usr-3' }],
      })).toMatchObject({ ok: true });
      expect(await append(worker, id, partial('gaza-output', 'إفادة سابقة'))).toMatchObject({ ok: true });
      expect(row(id).d.ownerStationId).toBe('gaza');
      expect(await append(editor, id, decision('wrong-branch', 'gaza-output', 'RETURNED'))).toMatchObject({ ok: false });
      expect(await append(admin, id, decision('allowed-branch', 'gaza-output', 'RETURNED'))).toMatchObject({ ok: true });
      const returned = row(id);
      expect(await save(admin, id, { ...returned.d, steps: returned.d.steps.map((step: any) => ({ ...step, assigneeId: 'usr-4' })) }, returned.v)).toMatchObject({ ok: true });
      expect(await append(worker, id, partial('stale-upload', 'إفادة بعد إعادة الإسناد', 'gaza-output'), returned)).toMatchObject({ ok: false });
      expect(row(id).d.log.filter((entry: any) => entry.delivery === 'PARTIAL').map((entry: any) => entry.id)).toEqual(['gaza-output']);
    } finally {
      server.db.writeRow('users', adminAccount.id, adminAccount.d, adminAccount.p, null);
      server.db.writeRow('users', editorAccount.id, editorAccount.d, editorAccount.p, null);
      server.db.writeRow('settings', settings.id, settings.d, settings.p, null);
    }
  });
});
