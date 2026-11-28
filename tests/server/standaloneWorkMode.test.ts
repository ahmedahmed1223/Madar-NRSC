import type request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { CARD_KINDS } from '../../src/shared/productionCards';
import { WORKFLOW_ROLE_LABEL, WORKFLOW_TRACK_LABEL, WORKFLOW_TRACKS } from '../../src/shared/workflowTracks';
import { cardFromTemplate, templateError } from '../../src/shared/workflowTemplates';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => { server = await createTestServer(); });
afterEach(() => {
  vi.restoreAllMocks();
  server.close();
});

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
        news: { mode: 'disabled' },
        programmes: { mode: 'disabled' },
        bulletins: { mode: 'disabled' },
        media: { mode: 'disabled' },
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

describe('standalone low-privilege work mode — safe contextSnapshot bridge & dead-link prevention', () => {
  it('stamps authoritative contextSnapshot on tasks and cards, ignores client forgery, and preserves snapshot when source is later deleted', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');

    // Restrict reporter to assigned work only without news/episodes access
    const u6 = server.db.getRow('users', 'usr-6')!;
    server.db.writeRow('users', 'usr-6', {
      ...u6.d,
      role: 'SUPPORT_SERVICES',
      customPermissions: [],
    }, u6.p, null);

    const longHtml = `<p>${'تفاصيل الخبر الميداني المهمة جداً '.repeat(15)}</p>`;
    server.db.writeRow('news', 'news-ctx-1', {
      id: 'news-ctx-1',
      title: 'تغطية القمة الاقتصادية',
      shortTitle: 'القمة',
      slug: 'summit',
      content: longHtml,
      summary: '',
      mainImageUrl: '',
      sourceId: 'src-1',
      categoryId: 'cat-1',
      categoryName: 'اقتصاد',
      locationName: 'الدوحة',
      authorId: 'usr-1',
      priority: 'HIGH',
      status: 'IN_PROGRESS',
      keywords: [],
      eventDate: '2026-11-29T10:00:00.000Z',
      isBreaking: false,
      workflowLogs: [],
      viewsCount: 0,
      createdAt: '2026-11-28T08:00:00.000Z',
      updatedAt: '2026-11-28T08:00:00.000Z',
    }, 0, null);

    // Create task with client-forged contextSnapshot -> server overwrites with authoritative DB values
    const forgedTask = {
      id: 'tsk-ctx-1',
      title: 'تجهيز ملف الأرقام للقمة',
      status: 'TODO',
      priority: 'HIGH',
      assigneeId: 'usr-6',
      dueDate: '2026-11-29T09:00:00.000Z',
      relatedEntityType: 'NEWS',
      relatedEntityId: 'news-ctx-1',
      relatedEntityTitle: 'عنوان قديم',
      contextSnapshot: { kind: 'NEWS', id: 'forged', title: 'عنوان مزور', excerpt: 'نص مزور' },
    };
    const savedTask = await syncOp(admin, 'tasks', forgedTask.id, forgedTask);
    expect(savedTask.ok).toBe(true);
    expect(savedTask.row.d.contextSnapshot).toMatchObject({
      kind: 'NEWS',
      id: 'news-ctx-1',
      title: 'تغطية القمة الاقتصادية',
      subtitle: 'اقتصاد · الدوحة',
      targetAt: '2026-11-29T10:00:00.000Z',
    });
    expect(savedTask.row.d.contextSnapshot.excerpt).not.toContain('<p>');
    expect(savedTask.row.d.contextSnapshot.excerpt.length).toBeLessThanOrEqual(280);

    // Soft-delete source news, then have low-privilege assignee progress task while attempting forgery -> preserves original snapshot
    const newsRow = server.db.getRow('news', 'news-ctx-1')!;
    server.db.writeRow('news', 'news-ctx-1', { ...newsRow.d, deletedAt: '2026-11-28T12:00:00.000Z' }, newsRow.p, null);

    const progressed = await syncOp(reporter, 'tasks', forgedTask.id, {
      ...savedTask.row.d,
      status: 'IN_PROGRESS',
      contextSnapshot: { kind: 'NEWS', id: 'forged-2', title: 'تزوير من المنفذ' },
    }, savedTask.row.v);
    expect(progressed.ok).toBe(true);
    expect(progressed.row.d.contextSnapshot).toEqual(savedTask.row.d.contextSnapshot);

    // Also stamps contextSnapshot on productionCards targeting an episode
    server.db.writeRow('episodes', 'ep-ctx-1', {
      id: 'ep-ctx-1',
      programId: 'prg-1',
      programName: 'ما وراء الخبر',
      seasonNumber: 1,
      episodeNumber: 12,
      title: 'مستقبل الطاقة المتجددة',
      description: 'نقاش موسع مع الخبراء حول التحول الطاقي.',
      broadcastDate: '2026-11-30',
      startTime: '21:00',
      endTime: '22:00',
      durationMinutes: 60,
      studioName: 'استوديو 2',
      status: 'PREPARING',
    }, 0, null);

    const savedCard = await syncOp(admin, 'productionCards', 'crd-ctx-1', {
      id: 'crd-ctx-1',
      title: 'إعداد جرافيك الحلقة',
      kind: 'PROGRAM',
      priority: 'NORMAL',
      status: 'OPEN',
      ownerId: 'usr-1',
      target: { kind: 'episode', id: 'ep-ctx-1', title: 'مستقبل الطاقة المتجددة' },
      contextSnapshot: { kind: 'EPISODE', id: 'fake', title: 'عنوان مزور' },
      steps: [{ id: 's1', type: 'graphics', status: 'TODO', complexity: 1, assigneeId: 'usr-6' }],
    });
    expect(savedCard.ok).toBe(true);
    expect(savedCard.row.d.contextSnapshot).toMatchObject({
      kind: 'EPISODE',
      id: 'ep-ctx-1',
      title: 'مستقبل الطاقة المتجددة',
      subtitle: 'ما وراء الخبر · استوديو 2',
      excerpt: 'نقاش موسع مع الخبراء حول التحول الطاقي.',
    });
  });

  it('validates CARD, REQUEST, DIARY, and BOOKING relatedEntityType links in tasksPolicy and stamps their snapshots', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');

    // Missing target record is rejected
    const missingCardLink = await syncOp(admin, 'tasks', 'tsk-bad-card', {
      id: 'tsk-bad-card',
      title: 'متابعة تكليف مفقود',
      status: 'TODO',
      priority: 'NORMAL',
      assigneeId: 'usr-2',
      relatedEntityType: 'CARD',
      relatedEntityId: 'non-existent-card',
    });
    expect(missingCardLink.ok).toBe(false);
    expect(missingCardLink.message).toContain('موضع التكليف غير متاح');

    // Existing CARD, REQUEST, DIARY, BOOKING targets succeed and stamp contextSnapshot
    server.db.writeRow('productionCards', 'crd-link-1', {
      id: 'crd-link-1', title: 'بطاقة تغطية خاصة', kind: 'OPERATIONS', priority: 'NORMAL', status: 'OPEN',
      brief: 'تنسيق دخول الطواقم', dueAt: '2026-11-30T15:00:00.000Z', steps: [],
    }, 0, null);
    server.db.writeRow('requests', 'req-link-1', {
      id: 'req-link-1', type: 'MONTAGE', departmentId: 'montage', title: 'مونتاج برومو',
      details: 'نسخة 30 ثانية', priority: 'URGENT', status: 'OPEN', requesterId: 'usr-1', requesterName: 'أحمد',
      dueAt: '2026-11-30T16:00:00.000Z', createdAt: '2026-11-28T10:00:00.000Z', updatedAt: '2026-11-28T10:00:00.000Z',
    }, 0, null);
    server.db.writeRow('diary', 'dry-link-1', {
      id: 'dry-link-1', title: 'المؤتمر السنوي للتقنية', date: '2026-12-01', startTime: '11:00',
      kind: 'PRESSER', coverage: 'COVER', priority: 'HIGH', location: 'مركز المؤتمرات',
      notes: 'تأكيد التصاريح الأمنية', assigneeIds: ['usr-2'], createdAt: '2026-11-28T10:00:00.000Z', updatedAt: '2026-11-28T10:00:00.000Z',
    }, 0, null);
    server.db.writeRow('resources', 'res-link-1', {
      id: 'res-link-1', name: 'عربة البث 1', kind: 'LIVE_UNIT', location: 'البوابة الشمالية',
      isActive: true, createdAt: '2026-11-28T10:00:00.000Z', updatedAt: '2026-11-28T10:00:00.000Z',
    }, 0, null);
    server.db.writeRow('bookings', 'bkg-link-1', {
      id: 'bkg-link-1', resourceId: 'res-link-1', title: 'حجز عربة البث للمؤتمر',
      start: '2026-12-01T09:00:00.000Z', end: '2026-12-01T14:00:00.000Z', status: 'CONFIRMED',
      notes: 'مع مهندس الصوت', createdAt: '2026-11-28T10:00:00.000Z', updatedAt: '2026-11-28T10:00:00.000Z',
    }, 0, null);

    for (const [kind, targetId, expectedTitle] of [
      ['CARD', 'crd-link-1', 'بطاقة تغطية خاصة'],
      ['REQUEST', 'req-link-1', 'مونتاج برومو'],
      ['DIARY', 'dry-link-1', 'المؤتمر السنوي للتقنية'],
      ['BOOKING', 'bkg-link-1', 'حجز عربة البث للمؤتمر'],
    ] as const) {
      const res = await syncOp(admin, 'tasks', `tsk-link-${kind}`, {
        id: `tsk-link-${kind}`,
        title: `مهمة مرتبطة بـ ${kind}`,
        status: 'TODO',
        priority: 'NORMAL',
        assigneeId: 'usr-2',
        relatedEntityType: kind,
        relatedEntityId: targetId,
      });
      expect(res.ok, `${kind} failed: ${res.message}`).toBe(true);
      expect(res.row.d.contextSnapshot).toMatchObject({ kind, id: targetId, title: expectedTitle });
    }
  });

  it('prevents dead target links in UI via canOpenWorkTarget and renders a safe context badge instead', async () => {
    const { canOpenWorkTarget } = await import('../../src/services/workTargetAccess');
    const { dataStore } = await import('../../src/services/dataStore');
    const { COLLECTIONS } = await import('../../src/shared/collections');

    const roles = [
      {
        id: 'role-work-exec',
        roleCode: 'WORK_EXEC',
        nameAr: 'منفذ مهام',
        nameEn: 'Work Executor',
        description: '',
        isSystem: false,
        permissions: ['work.assigned_only', 'tasks.view', 'cards.view', 'cards.work'],
        screens: ['messages', 'cards', 'requests', 'tasks'],
      },
      {
        id: 'role-editor-ui',
        roleCode: 'EDITOR',
        nameAr: 'محرر',
        nameEn: 'Editor',
        description: '',
        isSystem: true,
        permissions: ['news.view', 'tasks.view', 'tasks.create_assign'],
        screens: ['news', 'tasks'],
      },
    ];
    let settings: any = { id: 'singleton', moduleAccess: {} };
    let newsModuleAvailable: boolean | undefined = undefined;

    vi.spyOn(dataStore, 'get').mockImplementation(((key: string, fallback: unknown) => {
      if (key === COLLECTIONS.roles.storageKey) return roles;
      if (key === COLLECTIONS.settings.storageKey) return settings;
      return fallback;
    }) as any);
    vi.spyOn(dataStore, 'getSnapshot').mockImplementation(((key: string, fallback: unknown) => {
      if (key === COLLECTIONS.roles.storageKey) return roles;
      if (key === COLLECTIONS.settings.storageKey) return settings;
      return fallback;
    }) as any);
    vi.spyOn(dataStore, 'moduleAvailability').mockImplementation((_userId: string, mod: string) => {
      if (mod === 'news') return newsModuleAvailable;
      return undefined;
    });

    const execUser: any = { id: 'u-exec', fullName: 'منفذ', role: 'SUPPORT_SERVICES', customRoleId: 'role-work-exec', isActive: true };
    const editorUser: any = { id: 'u-ed', fullName: 'محرر', role: 'EDITOR', isActive: true };

    expect(canOpenWorkTarget(execUser, '/news/news-1')).toBe(false);
    expect(canOpenWorkTarget(execUser, '/episodes/ep-1')).toBe(false);
    expect(canOpenWorkTarget(execUser, '/bulletins/bul-1')).toBe(false);
    expect(canOpenWorkTarget(execUser, '/messages/general/entry/m-1')).toBe(false);
    expect(canOpenWorkTarget(editorUser, '/news/news-1')).toBe(true);

    // Disabling news module via moduleAvailability or settings.moduleAccess makes /news/news-1 unopenable even for editorUser
    newsModuleAvailable = false;
    expect(canOpenWorkTarget(editorUser, '/news/news-1')).toBe(false);
    newsModuleAvailable = undefined;
    settings = { id: 'singleton', moduleAccess: { news: { mode: 'disabled' } } };
    expect(canOpenWorkTarget(editorUser, '/news/news-1')).toBe(false);

    // Rendering TasksView for restricted user renders informative non-clickable badge instead of dead link button
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { TasksView } = await import('../../src/views/TasksView');
    const html = renderToStaticMarkup(React.createElement(TasksView, {
      currentUser: execUser,
      tasks: [{
        id: 'tsk-ui-1',
        title: 'مراجعة الأرقام الاقتصادية',
        status: 'TODO',
        priority: 'HIGH',
        assigneeId: execUser.id,
        relatedEntityType: 'NEWS',
        relatedEntityId: 'news-1',
        relatedEntityTitle: 'القمة الاقتصادية',
        contextSnapshot: {
          kind: 'NEWS',
          id: 'news-1',
          title: 'تغطية القمة الاقتصادية',
          subtitle: 'اقتصاد · الدوحة',
          excerpt: 'ملخص تنفيذي آمن للمهمة',
        },
      }],
      onSaveTask: () => true,
      onDeleteTask: () => undefined,
      onOpenLink: () => undefined,
    }));
    expect(html).toContain('data-testid="work-context-badge"');
    expect(html).toContain('تغطية القمة الاقتصادية');
    expect(html).toContain('اقتصاد · الدوحة');
    expect(html).toContain('ملخص تنفيذي آمن للمهمة');
    expect(html).not.toContain('title="فتح خبر: تغطية القمة الاقتصادية"');
  });
});

