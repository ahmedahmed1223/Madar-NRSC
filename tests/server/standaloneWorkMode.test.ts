import type request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { CARD_KINDS } from '../../src/shared/productionCards';
import { WORKFLOW_ROLE_LABEL, WORKFLOW_TRACK_LABEL, WORKFLOW_TRACKS } from '../../src/shared/workflowTracks';
import { cardFromTemplate, templateError } from '../../src/shared/workflowTemplates';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => { server = await createTestServer(); });
afterEach(() => server.close());

async function syncOp(agent: request.Agent, c: string, id: string, d: object, baseV?: number) {
  const { body } = await agent.post('/api/v1/data/sync')
    .set('X-NRCS-Client', 'web')
    .send({ ops: [{ c, id, op: 'upsert', d, baseV }] })
    .expect(200);
  return body.results[0];
}

describe('standalone low-privilege work mode — operations track', () => {
  it('exposes the operations workflow track, Arabic labels, and OPERATIONS card kind', () => {
    expect(WORKFLOW_TRACKS).toEqual(['news', 'programmes', 'operations']);
    expect(WORKFLOW_TRACK_LABEL.operations).toBe('الأعمال التشغيلية والعامة');
    expect(WORKFLOW_ROLE_LABEL.operations).toEqual({
      MANAGER: 'مدير العمليات والتكليفات',
      PREPARER: 'منسق تكليفات',
    });
    expect(CARD_KINDS).toContainEqual({ id: 'OPERATIONS', name: 'عمل تشغيلي / إداري' });
    expect(templateError({
      id: 'tpl-ops-shape',
      name: 'قالب تشغيلي',
      kind: 'OPERATIONS',
      track: 'operations',
      priority: 'NORMAL',
      steps: [{ id: 's1', type: 'prep', complexity: 1, rule: { kind: 'ASK' } }],
    })).toBeNull();
  });

  it('lets an operations coordinator publish templates and run cards with news, programmes, bulletins, and media disabled', async () => {
    // Configure custom work-only roles without any news/programmes/bulletins/media permissions
    server.db.writeRow('roles', 'role-ops-coord', {
      id: 'role-ops-coord',
      roleCode: 'OPS_COORD',
      nameAr: 'منسق عمليات',
      nameEn: 'Operations Coordinator',
      description: 'يدير المهام والتكليفات التشغيلية فقط',
      isSystem: false,
      permissions: ['tasks.view', 'tasks.create_assign', 'cards.view', 'cards.work', 'cards.manage'],
      allowedScreens: ['messages', 'cards', 'tasks'],
    }, 0, null);
    server.db.writeRow('roles', 'role-ops-exec', {
      id: 'role-ops-exec',
      roleCode: 'OPS_EXEC',
      nameAr: 'منفّذ عمليات',
      nameEn: 'Operations Executor',
      description: 'ينفّذ ما يُسند إليه فقط',
      isSystem: false,
      permissions: ['work.assigned_only', 'tasks.view', 'cards.view', 'cards.work'],
      allowedScreens: ['messages', 'cards', 'tasks'],
    }, 0, null);

    // Disable broadcast modules globally in settings
    const settingsRow = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', 'singleton', {
      ...settingsRow.d,
      moduleAccess: {
        news: { state: 'DISABLED' },
        programmes: { state: 'DISABLED' },
        bulletins: { state: 'DISABLED' },
        media: { state: 'DISABLED' },
      },
    }, settingsRow.p, null);

    // Assign usr-2 as operations coordinator and usr-6 as operations executor
    const u2 = server.db.getRow('users', 'usr-2')!;
    server.db.writeRow('users', 'usr-2', {
      ...u2.d,
      role: 'SUPPORT_SERVICES',
      customRoleId: 'role-ops-coord',
      customPermissions: [],
      workflowRoles: { operations: 'MANAGER' },
    }, u2.p, null);

    const u6 = server.db.getRow('users', 'usr-6')!;
    server.db.writeRow('users', 'usr-6', {
      ...u6.d,
      role: 'SUPPORT_SERVICES',
      customRoleId: 'role-ops-exec',
      customPermissions: [],
      workflowRoles: { operations: 'PREPARER' },
      stationId: u2.d.stationId,
    }, u6.p, null);

    const coord = await loginAgent(server.app, 'editor@akhbar.tv');
    const exec = await loginAgent(server.app, 'reporter@akhbar.tv');

    // Publishing with an unprivileged approver is rejected
    const badTpl = {
      id: 'tpl-ops-1',
      name: 'جرد وصيانة دورية',
      kind: 'OPERATIONS',
      track: 'operations',
      drafting: true,
      publishRequested: true,
      priority: 'NORMAL',
      steps: [
        { id: 'st-do', type: 'prep', title: 'تنفيذ الفحص', complexity: 1, rule: { kind: 'PERSON', userId: 'usr-6' } },
        { id: 'st-app', type: 'approve', title: 'اعتماد النتيجة', complexity: 1, rule: { kind: 'PERSON', userId: 'usr-6' } },
      ],
    };
    const rejected = await syncOp(coord, 'workflowTemplates', badTpl.id, badTpl);
    expect(rejected.ok).toBe(false);
    expect(rejected.message).toContain('جهة مخوّلة');

    // Publishing with operations coordinator as approver succeeds without news.approve/episodes.edit
    const validTpl = {
      ...badTpl,
      steps: [
        badTpl.steps[0],
        { id: 'st-app', type: 'approve', title: 'اعتماد النتيجة', complexity: 1, rule: { kind: 'PERSON', userId: 'usr-2' } },
      ],
    };
    const published = await syncOp(coord, 'workflowTemplates', validTpl.id, validTpl);
    expect(published.ok).toBe(true);
    expect(published.row.d.published).toMatchObject({ version: 1, kind: 'OPERATIONS' });

    // Create an assignment card from the published operations template
    const card = cardFromTemplate(
      published.row.d,
      { title: 'فحص مولدات المحطة', ownerId: 'usr-2', picks: { 'st-do': 'usr-6', 'st-app': 'usr-2' } },
      [{ id: 'usr-6', name: u6.d.fullName, load: 0 }, { id: 'usr-2', name: u2.d.fullName, load: 0 }],
      { cardId: 'crd-ops-1' },
    );
    const createdCard = await syncOp(coord, 'productionCards', card.id, card);
    expect(createdCard.ok).toBe(true);

    // Executor can read and complete their step on the operations card
    const execSnapshot = (await exec.get('/api/v1/data').expect(200)).body.collections;
    expect(execSnapshot.productionCards.map((r: { id: string }) => r.id)).toContain('crd-ops-1');
    const progressed = await syncOp(exec, 'productionCards', card.id, {
      ...createdCard.row.d,
      steps: createdCard.row.d.steps.map((s: any, idx: number) => idx === 0 ? { ...s, status: 'DONE', note: 'تم الفحص بنجاح' } : s),
    }, createdCard.row.v);
    expect(progressed.ok).toBe(true);
  });
});
