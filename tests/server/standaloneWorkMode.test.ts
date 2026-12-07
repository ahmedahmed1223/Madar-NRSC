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
      categoryId: 'cat-2',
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

describe('standalone low-privilege work mode — isolated work_uploads deliverables', () => {
  it('includes work_uploads in DB migrations, CRUD helpers, TRANSFER_TABLES, and verifyLocalUploadInventory', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { MIGRATIONS } = await import('../../src/server/dbMigrations');
    const { POSTGRES_SCHEMA_VERSION } = await import('../../src/server/postgres/schema');
    const { TRANSFER_TABLES } = await import('../../src/server/databaseTransfer');
    const { uploadsDir } = await import('../../src/server/uploads');

    expect(MIGRATIONS.at(-1)?.version).toBeGreaterThanOrEqual(18);
    expect(POSTGRES_SCHEMA_VERSION).toBeGreaterThanOrEqual(10);
    expect(TRANSFER_TABLES).toContain('work_uploads');

    const dir = uploadsDir(server.config.dataDir);
    fs.mkdirSync(dir, { recursive: true });
    const storedName = 'wupl-test.pdf';
    fs.writeFileSync(path.join(dir, storedName), Buffer.from('%PDF-1.4 sample'));

    server.db.insertWorkUpload({
      id: 'wupl-test',
      storedName,
      originalName: 'تقرير-إنجاز.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 15,
      uploadedBy: 'usr-6',
      createdAt: '2026-11-28T12:00:00.000Z',
    });
    expect(server.db.getWorkUpload('wupl-test')).toMatchObject({
      id: 'wupl-test',
      storedName,
      originalName: 'تقرير-إنجاز.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 15,
      uploadedBy: 'usr-6',
    });
    expect(() => server.db.verifyLocalUploadInventory()).not.toThrow();

    // Altered file size fails inventory verification, and missing file fails lstat
    fs.writeFileSync(path.join(dir, storedName), Buffer.from('short'));
    expect(() => server.db.verifyLocalUploadInventory()).toThrow(/Upload inventory/);
    fs.rmSync(path.join(dir, storedName));
    expect(() => server.db.verifyLocalUploadInventory()).toThrow();

    server.db.deleteWorkUpload('wupl-test');
    expect(server.db.getWorkUpload('wupl-test')).toBeNull();
    expect(() => server.db.verifyLocalUploadInventory()).not.toThrow();
  });

  it('allows low-privilege executors without media access to upload deliverables, blocks SVG/HTML, and enforces task/card read ACL on download', async () => {
    // Disable media, news, programmes, bulletins globally
    const settingsRow = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', 'singleton', {
      ...settingsRow.d,
      moduleAccess: {
        media: { mode: 'disabled' },
        news: { mode: 'disabled' },
        programmes: { mode: 'disabled' },
        bulletins: { mode: 'disabled' },
      },
    }, settingsRow.p, null);

    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const executor = await loginAgent(server.app, 'reporter@akhbar.tv');
    const otherExec = await loginAgent(server.app, 'producer@akhbar.tv');
    const execId = (await executor.get('/api/v1/auth/me')).body.user.id as string;
    const otherId = (await otherExec.get('/api/v1/auth/me')).body.user.id as string;

    // Restrict both executor and otherExec to SUPPORT_SERVICES (work.assigned_only, NO media permissions)
    for (const uid of [execId, otherId]) {
      const row = server.db.getRow('users', uid)!;
      server.db.writeRow('users', uid, {
        ...row.d,
        role: 'SUPPORT_SERVICES',
        customRoleId: undefined,
        customPermissions: [],
      }, row.p, null);
    }

    // Confirm /api/v1/media/upload is 403 for executor
    await executor.post('/api/v1/media/upload')
      .set('X-NRCS-Client', 'web')
      .set('Content-Type', 'application/pdf')
      .send(Buffer.from('%PDF-1.4'))
      .expect(403);

    // Rejects script-capable SVG and HTML on /api/v1/work/upload
    for (const mime of ['image/svg+xml', 'text/html']) {
      await executor.post('/api/v1/work/upload')
        .set('X-NRCS-Client', 'web')
        .set('Content-Type', mime)
        .send(Buffer.from('<svg></svg>'))
        .expect(415);
    }

    // Executor uploads DOCX (attachment disposition) and PDF (inline disposition) without media module
    const docxUpload = await executor.post('/api/v1/work/upload')
      .set('X-NRCS-Client', 'web')
      .set('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      .set('X-File-Name', encodeURIComponent('تقرير-تشغيلي.docx'))
      .send(Buffer.from('PK-fake-docx-bytes'))
      .expect(201);
    expect(docxUpload.body).toMatchObject({
      success: true,
      deliverable: {
        name: 'تقرير-تشغيلي.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        sizeBytes: 18,
        uploadedById: execId,
      },
    });
    const docxDeliv = docxUpload.body.deliverable;
    expect(docxDeliv.url).toBe(`/api/v1/work/files/${docxDeliv.id}`);

    const pdfUpload = await executor.post('/api/v1/work/upload')
      .set('X-NRCS-Client', 'web')
      .set('Content-Type', 'application/pdf')
      .set('X-File-Name', encodeURIComponent('ملخص.pdf'))
      .send(Buffer.from('%PDF-1.4-deliverable'))
      .expect(201);
    const pdfDeliv = pdfUpload.body.deliverable;

    // Uploader can download own files immediately with nosniff + proper Content-Disposition
    const ownDocx = await executor.get(docxDeliv.url).expect(200);
    expect(ownDocx.headers['x-content-type-options']).toBe('nosniff');
    expect(ownDocx.headers['content-disposition']).toMatch(/^attachment;/);

    const ownPdf = await executor.get(pdfDeliv.url).expect(200);
    expect(ownPdf.headers['x-content-type-options']).toBe('nosniff');
    expect(ownPdf.headers['content-disposition']).toMatch(/^attachment;/);

    // Admin and otherExec CANNOT download unattached private work upload yet
    await admin.get(docxDeliv.url).expect(404);
    await otherExec.get(docxDeliv.url).expect(404);

    // Admin creates a task assigned to execId
    const createdTask = await syncOp(admin, 'tasks', 'tsk-deliv-1', {
      id: 'tsk-deliv-1',
      title: 'تسليم التقرير التشغيلي',
      status: 'TODO',
      priority: 'NORMAL',
      assigneeId: execId,
    });
    expect(createdTask.ok).toBe(true);

    // Other user cannot hijack execId's upload onto their own task
    const otherTask = await syncOp(admin, 'tasks', 'tsk-other-1', {
      id: 'tsk-other-1',
      title: 'مهمة منفصلة',
      status: 'TODO',
      priority: 'NORMAL',
      assigneeId: otherId,
    });
    const hijack = await syncOp(otherExec, 'tasks', 'tsk-other-1', {
      ...otherTask.row.d,
      deliverables: [docxDeliv],
    }, otherTask.row.v);
    expect(hijack.ok).toBe(false);

    // Executor attaches deliverable to their assigned task
    const attached = await syncOp(executor, 'tasks', 'tsk-deliv-1', {
      ...createdTask.row.d,
      status: 'IN_PROGRESS',
      deliverables: [docxDeliv, pdfDeliv],
    }, createdTask.row.v);
    expect(attached.ok).toBe(true);

    // Now admin (who canRead tsk-deliv-1) CAN download, while otherExec (assigned_only to otherId) still gets 404!
    await admin.get(docxDeliv.url).expect(200);
    await admin.get(pdfDeliv.url).expect(200);
    await otherExec.get(docxDeliv.url).expect(404);
  });
});

describe('standalone low-privilege work mode — Work-First DashboardView & role presets', () => {
  it('saves WORK_ONLY_ROLE_PRESETS through server sync and renders 1-click preset buttons in RoleEditModal', async () => {
    const { WORK_ONLY_ROLE_PRESETS: presets } = await import('../../src/shared/rbac');
    expect(presets).toHaveLength(2);
    expect(presets[0]).toMatchObject({
      id: 'WORK_EXECUTOR',
      nameAr: 'منفّذ مهام وتكليفات — مقيّد بعمله',
      permissions: ['work.assigned_only', 'tasks.view', 'cards.view', 'cards.work', 'requests.create', 'handover.view'],
      screens: ['cards', 'requests', 'tasks'],
    });
    expect(presets[1]).toMatchObject({
      id: 'WORK_COORDINATOR',
      nameAr: 'منسق مهام وتكليفات تشغيلي',
      permissions: ['tasks.view', 'tasks.create_assign', 'cards.view', 'cards.work', 'cards.manage', 'requests.create', 'requests.manage', 'workload.view_department', 'handover.view', 'handover.publish'],
      screens: ['messages', 'cards', 'requests', 'tasks', 'roster', 'workload'],
    });

    // Both presets pass server role policy via /api/v1/data/sync
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    for (const preset of presets) {
      const saved = await syncOp(admin, 'roles', `role-${preset.id.toLowerCase()}`, {
        id: `role-${preset.id.toLowerCase()}`,
        roleCode: preset.roleCode,
        nameAr: preset.nameAr,
        nameEn: preset.nameEn,
        description: preset.description,
        color: preset.color,
        badgeBg: preset.badgeBg,
        badgeText: preset.nameAr,
        isSystemRole: false,
        permissions: preset.permissions,
        screens: preset.screens,
      });
      expect(saved.ok, `${preset.id}: ${saved.message}`).toBe(true);
    }

    // RoleEditModal shows preset buttons when creating a custom role, and hides them when editing
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { RoleEditModal } = await import('../../src/components/users/RoleEditModal');
    const createHtml = renderToStaticMarkup(React.createElement(RoleEditModal, {
      canGrantPermission: () => true,
      isOpen: true,
      onClose: () => undefined,
      onSave: () => undefined,
      roleToEdit: null,
    }));
    expect(createHtml).toContain('data-testid="work-role-presets"');
    expect(createHtml).toContain('منفّذ مهام وتكليفات — مقيّد بعمله');
    expect(createHtml).toContain('منسق مهام وتكليفات تشغيلي');

    const editHtml = renderToStaticMarkup(React.createElement(RoleEditModal, {
      canGrantPermission: () => true,
      isOpen: true,
      onClose: () => undefined,
      onSave: () => undefined,
      roleToEdit: {
        id: 'role-existing',
        roleCode: 'EXISTING_ROLE',
        nameAr: 'دور قائم',
        nameEn: 'Existing Role',
        description: '',
        color: '#2563eb',
        badgeBg: 'bg-blue-50 text-blue-700 border-blue-200',
        badgeText: 'دور قائم',
        isSystemRole: false,
        permissions: ['tasks.view'],
      },
    }));
    expect(editHtml).not.toContain('data-testid="work-role-presets"');
  });

  it('renders Work-First primaryAction, todaySummary, and operational metrics in DashboardView when news and episodes are unavailable', async () => {
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { DashboardView } = await import('../../src/views/DashboardView');
    const { dataStore } = await import('../../src/services/dataStore');
    const { apiService } = await import('../../src/services/api');
    const { COLLECTIONS } = await import('../../src/shared/collections');
    const { WORK_ONLY_ROLE_PRESETS: presets } = await import('../../src/shared/rbac');

    const roles = presets.map((p) => ({
      id: `role-${p.id.toLowerCase()}`,
      roleCode: p.roleCode,
      nameAr: p.nameAr,
      nameEn: p.nameEn,
      description: p.description,
      color: p.color,
      badgeBg: p.badgeBg,
      badgeText: p.nameAr,
      isSystemRole: false,
      permissions: p.permissions,
      screens: p.screens,
    }));
    const nowIso = new Date().toISOString();
    const cards = [{
      id: 'crd-dash-1',
      title: 'فحص التجهيزات',
      kind: 'OPERATIONS',
      priority: 'NORMAL',
      status: 'OPEN',
      steps: [
        { id: 's-open', type: 'prep', status: 'IN_PROGRESS', complexity: 1, assigneeId: 'u-exec' },
        { id: 's-done', type: 'verify', status: 'DONE', complexity: 1, assigneeId: 'u-exec', doneAt: nowIso },
      ],
    }];
    const requests = [{
      id: 'req-dash-1',
      type: 'MONTAGE',
      departmentId: 'production',
      title: 'تجهيز ملف عرض',
      priority: 'URGENT',
      status: 'OPEN',
      requesterId: 'u-coord',
      requesterName: 'منسق',
      createdAt: nowIso,
      updatedAt: nowIso,
    }];
    const settings = { id: 'singleton', defaultTimezone: 'UTC', moduleAccess: { news: { mode: 'disabled' }, programmes: { mode: 'disabled' } } };

    const getFromFixture = (key: string, fallback: unknown) => {
      if (key === COLLECTIONS.roles.storageKey) return roles;
      if (key === COLLECTIONS.settings.storageKey) return settings;
      if (key === COLLECTIONS.productionCards.storageKey) return cards;
      if (key === COLLECTIONS.requests.storageKey) return requests;
      return fallback;
    };
    vi.spyOn(dataStore, 'get').mockImplementation(getFromFixture as any);
    vi.spyOn(dataStore, 'getSnapshot').mockImplementation(getFromFixture as any);
    vi.spyOn(apiService, 'getPersonalTasks').mockReturnValue([]);
    vi.spyOn(apiService, 'getPersonalNotes').mockReturnValue([]);

    const coordUser: any = { id: 'u-coord', fullName: 'سارة المنسقة', role: 'SUPPORT_SERVICES', customRoleId: 'role-work_coordinator', departmentId: 'production', isActive: true };
    const execUser: any = { id: 'u-exec', fullName: 'خالد المنفذ', role: 'SUPPORT_SERVICES', customRoleId: 'role-work_executor', departmentId: 'production', isActive: true };

    const coordHtml = renderToStaticMarkup(React.createElement(DashboardView, {
      newsList: [],
      episodes: [],
      tasks: [
        { id: 't-open', title: 'متابعة التوريد', status: 'TODO', priority: 'NORMAL', assigneeId: 'u-coord' },
        { id: 't-done', title: 'جرد المستودع', status: 'COMPLETED', priority: 'NORMAL', assigneeId: 'u-exec', completedAt: nowIso },
      ],
      guests: [],
      currentUser: coordUser,
      onNavigate: () => undefined,
    }));
    expect(coordHtml).toContain('إسناد مهمة جديدة');
    expect(coordHtml).toContain('مهام مفتوحة');
    expect(coordHtml).toContain('تكليفات جارية');
    expect(coordHtml).toContain('طلبات القسم');
    expect(coordHtml).toContain('أُنجز اليوم');

    // Executor with an open task sees «متابعة مهامي المفتوحة» and personal task + step summary
    const execWithTaskHtml = renderToStaticMarkup(React.createElement(DashboardView, {
      newsList: [],
      episodes: [],
      tasks: [{ id: 't-exec-1', title: 'تسليم التقرير', status: 'IN_PROGRESS', priority: 'HIGH', assigneeId: 'u-exec' }],
      guests: [],
      currentUser: execUser,
      onNavigate: () => undefined,
    }));
    expect(execWithTaskHtml).toContain('متابعة مهامي المفتوحة');
    expect(execWithTaskHtml).toContain('مهمة واحدة مفتوحة بانتظارك');
    expect(execWithTaskHtml).toContain('خطوة تكليف واحدة بانتظارك');

    // Executor with no open tasks falls back to «فتح تكليفاتي»
    const execCardsOnlyHtml = renderToStaticMarkup(React.createElement(DashboardView, {
      newsList: [],
      episodes: [],
      tasks: [],
      guests: [],
      currentUser: execUser,
      onNavigate: () => undefined,
    }));
    expect(execCardsOnlyHtml).toContain('فتح تكليفاتي');
  });
});

describe('Wave 1 security regression tests', () => {
  it('blocks work_uploads IDOR via Vector A (kind=link id spoofing / mismatched file url) and Vector B (soft-delete smuggling)', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const victim = await loginAgent(server.app, 'reporter@akhbar.tv');
    const attacker = await loginAgent(server.app, 'editor@akhbar.tv');
    const victimId = (await victim.get('/api/v1/auth/me')).body.user.id as string;
    const attackerId = (await attacker.get('/api/v1/auth/me')).body.user.id as string;

    // Give attacker tasks.create_assign + cards.manage so they can soft-delete tasks & cards
    const attRow = server.db.getRow('users', attackerId)!;
    server.db.writeRow('users', attackerId, {
      ...attRow.d,
      customPermissions: ['tasks.view', 'tasks.create_assign', 'cards.view', 'cards.work', 'cards.manage'],
    }, attRow.p, null);

    // Victim uploads a confidential deliverable without attaching it to any task
    const uploadRes = await victim.post('/api/v1/work/upload')
      .set('X-NRCS-Client', 'web')
      .set('Content-Type', 'text/plain')
      .set('X-File-Name', encodeURIComponent('confidential.txt'))
      .send(Buffer.from('TOP-SECRET-DELIVERABLE'))
      .expect(201);
    const victimUpload = uploadRes.body.deliverable;
    const victimUploadId = victimUpload.id as string;

    await attacker.get(victimUpload.url).expect(404);

    // Vector A1: kind='link' carrying id: victimUploadId must NOT grant access to victim's upload
    const linkSpoofTask = await syncOp(attacker, 'tasks', 'tsk-idor-link-id', {
      id: 'tsk-idor-link-id',
      title: 'محاولة رابط خارجي بنفس المعرّف',
      status: 'TODO',
      priority: 'NORMAL',
      assigneeId: attackerId,
      deliverables: [{
        id: victimUploadId,
        kind: 'link',
        name: 'رابط خارجي',
        url: 'https://example.com/public-note',
      }],
    });
    expect(linkSpoofTask.ok).toBe(true);
    await attacker.get(victimUpload.url).expect(404);

    // Vector A2: kind='link' with uploadId or /api/v1/work/files/ URL is rejected
    const linkWithUploadId = await syncOp(attacker, 'tasks', 'tsk-idor-link-uid', {
      id: 'tsk-idor-link-uid',
      title: 'محاولة رابط مع uploadId',
      status: 'TODO',
      priority: 'NORMAL',
      assigneeId: attackerId,
      deliverables: [{
        id: 'dlv-link-1',
        kind: 'link',
        name: 'رابط مشبوه',
        url: 'https://example.com/public-note',
        uploadId: victimUploadId,
      }],
    });
    expect(linkWithUploadId.ok).toBe(false);

    const linkWithInternalUrl = await syncOp(attacker, 'tasks', 'tsk-idor-link-internal', {
      id: 'tsk-idor-link-internal',
      title: 'محاولة رابط بمسار داخلي',
      status: 'TODO',
      priority: 'NORMAL',
      assigneeId: attackerId,
      deliverables: [{
        id: 'dlv-link-2',
        kind: 'link',
        name: 'رابط داخلي مزيف',
        url: `https://evil.example/api/v1/work/files/${victimUploadId}`,
      }],
    });
    expect(linkWithInternalUrl.ok).toBe(false);

    // Vector A3: kind='file' with disagreeing uploadId and /api/v1/work/files/<id> URL is rejected
    const ownUploadRes = await attacker.post('/api/v1/work/upload')
      .set('X-NRCS-Client', 'web')
      .set('Content-Type', 'text/plain')
      .set('X-File-Name', encodeURIComponent('own.txt'))
      .send(Buffer.from('OWN-FILE'))
      .expect(201);
    const ownUploadId = ownUploadRes.body.deliverable.id as string;

    const mismatchedFile = await syncOp(attacker, 'tasks', 'tsk-idor-mismatch', {
      id: 'tsk-idor-mismatch',
      title: 'محاولة تعارض uploadId و url',
      status: 'TODO',
      priority: 'NORMAL',
      assigneeId: attackerId,
      deliverables: [{
        id: 'dlv-mismatch',
        kind: 'file',
        name: 'ملف متعارض',
        uploadId: ownUploadId,
        url: `/api/v1/work/files/${victimUploadId}`,
      }],
    });
    expect(mismatchedFile.ok).toBe(false);

    // Vector B: Soft-delete smuggling on tasks AND productionCards must be rejected
    const cleanTask = await syncOp(attacker, 'tasks', 'tsk-idor-softdel', {
      id: 'tsk-idor-softdel',
      title: 'مهمة عادية',
      status: 'TODO',
      priority: 'NORMAL',
      assigneeId: attackerId,
    });
    expect(cleanTask.ok).toBe(true);

    const smuggleTask = await syncOp(attacker, 'tasks', 'tsk-idor-softdel', {
      ...cleanTask.row.d,
      deletedAt: new Date().toISOString(),
      deliverables: [victimUpload],
    }, cleanTask.row.v);
    expect(smuggleTask.ok).toBe(false);
    await attacker.get(victimUpload.url).expect(404);

    const cleanCard = await syncOp(attacker, 'productionCards', 'crd-idor-softdel', {
      id: 'crd-idor-softdel',
      title: 'تكليف عادي',
      kind: 'OPERATIONS',
      priority: 'NORMAL',
      status: 'OPEN',
      ownerId: attackerId,
      steps: [{ id: 'st-1', type: 'prep', status: 'TODO', complexity: 1, assigneeId: attackerId }],
    });
    expect(cleanCard.ok).toBe(true);

    const smuggleCard = await syncOp(attacker, 'productionCards', 'crd-idor-softdel', {
      ...cleanCard.row.d,
      deletedAt: new Date().toISOString(),
      deliverables: [victimUpload],
    }, cleanCard.row.v);
    expect(smuggleCard.ok).toBe(false);
    await attacker.get(victimUpload.url).expect(404);

    // Confirm victim and admin (once victim attaches legitimately) still work normally
    expect(victimId).toBeTruthy();
    await victim.get(victimUpload.url).expect(200);
    await admin.get(victimUpload.url).expect(404);
  });

  it('prevents contextSnapshot info disclosure when user lacks news.view and preserves snapshot on unchanged links', async () => {
    server.db.writeRow('roles', 'role-no-news-mgr', {
      id: 'role-no-news-mgr',
      roleCode: 'NO_NEWS_MGR',
      nameAr: 'منسق بدون أخبار',
      nameEn: 'Coordinator Without News',
      description: 'يدير المهام والتكليفات بدون صلاحية عرض الأخبار',
      isSystem: false,
      permissions: ['tasks.view', 'tasks.create_assign', 'cards.view', 'cards.work', 'cards.manage'],
      allowedScreens: ['messages', 'cards', 'tasks'],
    }, 0, null);

    const u2 = server.db.getRow('users', 'usr-2')!;
    server.db.writeRow('users', 'usr-2', {
      ...u2.d,
      role: 'SUPPORT_SERVICES',
      customRoleId: 'role-no-news-mgr',
      customPermissions: [],
      workflowRoles: { news: 'MANAGER', operations: 'MANAGER' },
    }, u2.p, null);

    // Seed a confidential news item
    server.db.writeRow('news', 'news-secret-1', {
      id: 'news-secret-1',
      title: 'تقرير استقصائي سري للغاية',
      shortTitle: 'سري',
      slug: 'secret-investigation',
      content: '<p>محتوى سري يجب ألا يتسرب عبر contextSnapshot</p>',
      summary: 'ملخص سري للغاية',
      mainImageUrl: '',
      sourceId: 'src-1',
      categoryId: 'cat-1',
      categoryName: 'تحقيقات',
      locationName: 'خاص',
      authorId: 'usr-1',
      priority: 'HIGH',
      status: 'DRAFT',
      keywords: [],
      isBreaking: false,
      workflowLogs: [],
      viewsCount: 0,
      createdAt: '2026-11-28T08:00:00.000Z',
      updatedAt: '2026-11-28T08:00:00.000Z',
    }, 0, null);

    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const noNewsMgr = await loginAgent(server.app, 'editor@akhbar.tv');

    // Linking a task to a confidential news ID without news.view is rejected with the same non-oracle error
    const taskProbeSecret = await syncOp(noNewsMgr, 'tasks', 'tsk-probe-secret', {
      id: 'tsk-probe-secret',
      title: 'استعلام سري',
      status: 'TODO',
      priority: 'NORMAL',
      assigneeId: 'usr-2',
      relatedEntityType: 'NEWS',
      relatedEntityId: 'news-secret-1',
    });
    const taskProbeMissing = await syncOp(noNewsMgr, 'tasks', 'tsk-probe-missing', {
      id: 'tsk-probe-missing',
      title: 'استعلام غير موجود',
      status: 'TODO',
      priority: 'NORMAL',
      assigneeId: 'usr-2',
      relatedEntityType: 'NEWS',
      relatedEntityId: 'news-does-not-exist',
    });
    expect(taskProbeSecret.ok).toBe(false);
    expect(taskProbeMissing.ok).toBe(false);
    expect(taskProbeSecret.message).toBe('موضع التكليف غير متاح');
    expect(taskProbeSecret.message).toBe(taskProbeMissing.message);

    // Linking a productionCard to a confidential news ID without news.view is also rejected with the same error
    const cardProbeSecret = await syncOp(noNewsMgr, 'productionCards', 'crd-probe-secret', {
      id: 'crd-probe-secret',
      title: 'بطاقة استعلام سري',
      kind: 'NEWS',
      priority: 'NORMAL',
      status: 'OPEN',
      ownerId: 'usr-2',
      target: { kind: 'news', id: 'news-secret-1', title: 'probe' },
      steps: [{ id: 's1', type: 'prep', status: 'TODO', complexity: 1, assigneeId: 'usr-2' }],
    });
    const cardProbeMissing = await syncOp(noNewsMgr, 'productionCards', 'crd-probe-missing', {
      id: 'crd-probe-missing',
      title: 'بطاقة استعلام غير موجود',
      kind: 'NEWS',
      priority: 'NORMAL',
      status: 'OPEN',
      ownerId: 'usr-2',
      target: { kind: 'news', id: 'news-does-not-exist', title: 'probe' },
      steps: [{ id: 's1', type: 'prep', status: 'TODO', complexity: 1, assigneeId: 'usr-2' }],
    });
    expect(cardProbeSecret.ok).toBe(false);
    expect(cardProbeMissing.ok).toBe(false);
    expect(cardProbeSecret.message).toBe('موضع التكليف غير متاح');
    expect(cardProbeSecret.message).toBe(cardProbeMissing.message);

    // When admin (with news.view) creates a card linked to news-secret-1, noNewsMgr updating a step preserves before.contextSnapshot
    const legitCard = await syncOp(admin, 'productionCards', 'crd-legit-news', {
      id: 'crd-legit-news',
      title: 'بطاقة رسمية مرتبطة بخبر',
      kind: 'NEWS',
      priority: 'NORMAL',
      status: 'OPEN',
      ownerId: 'usr-1',
      target: { kind: 'news', id: 'news-secret-1', title: 'تقرير استقصائي سري للغاية' },
      steps: [{ id: 's1', type: 'prep', status: 'TODO', complexity: 1, assigneeId: 'usr-2' }],
    });
    expect(legitCard.ok).toBe(true);
    expect(legitCard.row.d.contextSnapshot).toMatchObject({
      kind: 'NEWS',
      id: 'news-secret-1',
      title: 'تقرير استقصائي سري للغاية',
    });

    const stepUpdate = await syncOp(noNewsMgr, 'productionCards', 'crd-legit-news', {
      ...legitCard.row.d,
      steps: legitCard.row.d.steps.map((s: any) => ({ ...s, status: 'IN_PROGRESS' })),
    }, legitCard.row.v);
    expect(stepUpdate.ok).toBe(true);
    expect(stepUpdate.row.d.contextSnapshot).toEqual(legitCard.row.d.contextSnapshot);
  });

  it('enforces canOpenWorkTarget card presence for non-assigned_only users and locks deptOnly dropdown in WorkloadView', async () => {
    const { canOpenWorkTarget } = await import('../../src/services/workTargetAccess');
    const { apiService } = await import('../../src/services/api');
    const { dataStore } = await import('../../src/services/dataStore');
    const { COLLECTIONS } = await import('../../src/shared/collections');

    const roles = [{
      id: 'role-ops-coord-ui',
      roleCode: 'OPS_COORD_UI',
      nameAr: 'منسق عمليات',
      nameEn: 'Ops Coord',
      description: '',
      isSystem: false,
      permissions: ['cards.view', 'cards.manage', 'workload.view_department'],
      screens: ['cards', 'workload'],
    }];
    const settings = { id: 'singleton', moduleAccess: {} };
    const syncedCards = [{ id: 'crd-visible', title: 'بطاقة مرئية', kind: 'OPERATIONS', priority: 'NORMAL', status: 'OPEN', steps: [] }];

    const fromFixture = (key: string, fallback: unknown) => {
      if (key === COLLECTIONS.roles.storageKey) return roles;
      if (key === COLLECTIONS.settings.storageKey) return settings;
      if (key === COLLECTIONS.productionCards.storageKey) return syncedCards;
      return fallback;
    };
    vi.spyOn(dataStore, 'get').mockImplementation(fromFixture as any);
    vi.spyOn(dataStore, 'getSnapshot').mockImplementation(fromFixture as any);
    vi.spyOn(apiService, 'getCard').mockImplementation((id: string) => syncedCards.find(c => c.id === id) as any);
    vi.spyOn(apiService, 'getConversations').mockReturnValue([]);

    const coordNoDept: any = { id: 'u-coord-nodept', fullName: 'منسق بلا قسم', role: 'SUPPORT_SERVICES', customRoleId: 'role-ops-coord-ui', departmentId: 'production', isActive: true };
    const otherUser: any = { id: 'u-other-dept', fullName: 'زميل قسم آخر', role: 'EDITOR', departmentId: 'montage', isActive: true };

    // Non-assigned_only user cannot open a card ID absent from apiService.getCard (e.g. out-of-track card)
    expect(canOpenWorkTarget(coordNoDept, '/cards/crd-visible')).toBe(true);
    expect(canOpenWorkTarget(coordNoDept, '/cards/crd-other-track')).toBe(false);

    // WorkloadView with deptOnly hides users from other departments and omits «كل الأقسام»
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { WorkloadView } = await import('../../src/views/WorkloadView');
    const html = renderToStaticMarkup(React.createElement(WorkloadView, {
      currentUser: coordNoDept,
      users: [coordNoDept, otherUser],
      onOpen: () => undefined,
    }));
    expect(html).not.toContain('كل الأقسام');
    expect(html).not.toContain('زميل قسم آخر');
  });
});




