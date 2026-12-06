import { webmFixture } from '../uploadFixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';
import { stepTypesOf } from '../../src/shared/productionCards';

let server: Awaited<ReturnType<typeof createTestServer>>;
const H = { 'X-NRCS-Client': 'web' };

const sync = (agent: request.Agent, ops: any[]) => agent.post('/api/v1/data/sync').set(H).send({ ops });
const upsert = (c: string, d: any, baseV?: number) => ({
  c,
  op: 'upsert',
  id: d.id,
  d,
  ...(baseV !== undefined ? { baseV } : {}),
});

function seedUser(id: string, email: string, fullName: string, role: string, customRoleId?: string, extra: Record<string, any> = {}) {
  const sample = server.db.getRow('users', 'usr-3')!.d;
  server.db.writeRow('users', id, {
    ...sample,
    id,
    email,
    fullName,
    role,
    customRoleId: customRoleId || undefined,
    isActive: true,
    ...extra,
  }, 50, null);
  const credential = server.db.getCredentials(sample.id)!;
  server.db.setPassword(id, email, credential.passwordHash, false);
}

beforeAll(async () => {
  server = await createTestServer();

  // Create a low-privilege assigned-only executor role (no news.view, no media.upload, no tasks.create_assign)
  server.db.writeRow('roles', 'role-exec-only', {
    id: 'role-exec-only',
    roleCode: 'EXEC_ONLY',
    nameAr: 'منفذ مهام فقط',
    isSystemRole: false,
    permissions: ['tasks.view', 'cards.view', 'cards.work', 'work.assigned_only'],
  }, 20, null);

  seedUser('usr-exec-a', 'exec-a@akhbar.tv', 'منفذ أ', 'JOURNALIST', 'role-exec-only');
  seedUser('usr-exec-b', 'exec-b@akhbar.tv', 'منفذ ب', 'JOURNALIST', 'role-exec-only');

  // Disable media module globally to verify /api/v1/work/upload works without media access
  const settingsRow = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', {
    ...settingsRow.d,
    moduleAccess: {
      ...(settingsRow.d.moduleAccess || {}),
      media: { mode: 'disabled' },
    },
    taskCustomFields: [
      { id: 'cf-link-ref', label: 'رقم المرجع', kind: 'text', requiredOnComplete: true },
    ],
  }, settingsRow.p, null);
});

afterAll(() => server.close());

describe('Wave 3 — Assignee execution, deliverables protection, and task/card comments', () => {
  it('accepts browser-recorded audio through protected work storage with media disabled', async () => {
    const executor = await loginAgent(server.app, 'exec-a@akhbar.tv');
    const other = await loginAgent(server.app, 'exec-b@akhbar.tv');
    const upload = await executor.post('/api/v1/work/upload').set(H)
      .set('Content-Type', 'audio/webm;codecs=opus').set('X-File-Name', 'voice-note.webm')
      .send(webmFixture).expect(201);
    expect(upload.body.deliverable.mimeType).toBe('audio/webm');
    const url = upload.body.deliverable.url;
    await executor.get(url).expect(200);
    await other.get(url).expect(404);
  });

  it('allows non-manager assignee to tick checklist, edit deliveryNote/customFieldValues, upload deliverables with media disabled, and blocks tampering with foreign deliverables or protected fields', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const execA = await loginAgent(server.app, 'exec-a@akhbar.tv');

    // Admin uploads a reference file and creates a task assigned to usr-exec-a
    const adminUp = await admin
      .post('/api/v1/work/upload')
      .set(H)
      .set('Content-Type', 'text/plain')
      .set('X-File-Name', encodeURIComponent('brief.txt'))
      .send(Buffer.from('MANAGER-BRIEF'))
      .expect(201);
    const managerFile = adminUp.body.deliverable;

    const createRes = await sync(admin, [upsert('tasks', {
      id: 'tsk-w3-1',
      title: 'تجهيز تقرير ميداني',
      description: 'التعليمات الكاملة',
      status: 'TODO',
      priority: 'HIGH',
      assigneeId: 'usr-exec-a',
      dueDate: new Date(Date.now() + 86400_000).toISOString(),
      checklist: [
        { id: 'chk-1', text: 'جمع المصادر', done: false },
        { id: 'chk-2', text: 'مراجعة الأرقام', done: false },
      ],
      deliverables: [
        managerFile,
        { id: 'dlv-mgr-link', kind: 'link', name: 'دليل الأسلوب', url: 'https://example.com/style', addedById: 'usr-fake' },
      ],
    })]);
    expect(createRes.body.results[0].ok).toBe(true);
    const created = server.db.getRow('tasks', 'tsk-w3-1')!;
    // Server stamped manager's real id on link, ignoring forged addedById
    const mgrLink = created.d.deliverables.find((d: any) => d.id === 'dlv-mgr-link');
    expect(mgrLink.addedById).toBe('usr-1');

    // Assignee uploads a deliverable even though media module is disabled
    const execUp = await execA
      .post('/api/v1/work/upload')
      .set(H)
      .set('Content-Type', 'application/pdf')
      .set('X-File-Name', encodeURIComponent('report.pdf'))
      .send(Buffer.from('%PDF-1.4 sample'))
      .expect(201);
    const execFile = execUp.body.deliverable;

    // Assignee toggles checklist item, adds deliveryNote, customFieldValues, file + external link
    const progressRes = await sync(execA, [upsert('tasks', {
      ...created.d,
      status: 'IN_PROGRESS',
      checklist: [
        { id: 'chk-1', text: 'جمع المصادر', done: true },
        { id: 'chk-2', text: 'مراجعة الأرقام', done: false },
      ],
      deliveryNote: 'تم جمع المصادر الأولية وإرفاق المسودة',
      customFieldValues: { 'cf-link-ref': 'REF-2026-09' },
      deliverables: [
        ...created.d.deliverables,
        execFile,
        { id: 'dlv-exec-link', kind: 'link', name: 'مسودة خارجية', url: 'https://docs.example.com/draft', addedById: 'usr-1' },
      ],
    }, created.v)]);
    expect(progressRes.body.results[0].ok).toBe(true);
    const updated = server.db.getRow('tasks', 'tsk-w3-1')!;
    expect(updated.d.checklist[0].done).toBe(true);
    expect(updated.d.checklist[0].doneById).toBe('usr-exec-a');
    expect(updated.d.checklist[0].doneAt).toBeTruthy();
    expect(updated.d.deliveryNote).toBe('تم جمع المصادر الأولية وإرفاق المسودة');
    expect(updated.d.customFieldValues).toEqual({ 'cf-link-ref': 'REF-2026-09' });
    const execLink = updated.d.deliverables.find((d: any) => d.id === 'dlv-exec-link');
    expect(execLink.addedById).toBe('usr-exec-a'); // forged usr-1 overwritten by server

    // Assignee CAN download manager's file attached to their task
    await execA.get(managerFile.url).expect(200);

    // Assignee CANNOT delete manager's deliverable
    const delForeign = await sync(execA, [upsert('tasks', {
      ...updated.d,
      deliverables: updated.d.deliverables.filter((d: any) => d.id !== managerFile.id),
    }, updated.v)]);
    expect(delForeign.body.results[0].ok).toBe(false);

    // Assignee CANNOT alter protected title
    const editTitle = await sync(execA, [upsert('tasks', {
      ...updated.d,
      title: 'عنوان معدل من المنفذ',
    }, updated.v)]);
    expect(editTitle.body.results[0].ok).toBe(false);

    // Assignee CANNOT add/rename checklist items
    const addChk = await sync(execA, [upsert('tasks', {
      ...updated.d,
      checklist: [...updated.d.checklist, { id: 'chk-3', text: 'بند مضاف', done: false }],
    }, updated.v)]);
    expect(addChk.body.results[0].ok).toBe(false);

    // Assignee CANNOT send deliveryNote > 2000 chars
    const longNote = await sync(execA, [upsert('tasks', {
      ...updated.d,
      deliveryNote: 'أ'.repeat(2001),
    }, updated.v)]);
    expect(longNote.body.results[0].ok).toBe(false);

    // Assignee CANNOT spoof kind='file' without valid work_uploads record
    const spoofFile = await sync(execA, [upsert('tasks', {
      ...updated.d,
      deliverables: [
        ...updated.d.deliverables,
        { id: 'dlv-fake-file', kind: 'file', name: 'fake.pdf', url: 'https://evil.example/fake.pdf' },
      ],
    }, updated.v)]);
    expect(spoofFile.body.results[0].ok).toBe(false);

    // Assignee CANNOT rename or change note on manager's deliverable
    const renameForeign = await sync(execA, [upsert('tasks', {
      ...updated.d,
      deliverables: updated.d.deliverables.map((d: any) =>
        d.id === managerFile.id ? { ...d, name: 'tampered-brief.txt' } : d,
      ),
    }, updated.v)]);
    expect(renameForeign.body.results[0].ok).toBe(false);

    const noteForeign = await sync(execA, [upsert('tasks', {
      ...updated.d,
      deliverables: updated.d.deliverables.map((d: any) =>
        d.id === 'dlv-mgr-link' ? { ...d, note: 'ملاحظة مزوّرة على مرفق الزميل' } : d,
      ),
    }, updated.v)]);
    expect(noteForeign.body.results[0].ok).toBe(false);

    // Assignee CAN edit name and note on their own deliverable
    const editOwn = await sync(execA, [upsert('tasks', {
      ...updated.d,
      deliverables: updated.d.deliverables.map((d: any) =>
        d.id === 'dlv-exec-link' ? { ...d, name: 'مسودة خارجية محدّثة', note: 'نسخة ثانية' } : d,
      ),
    }, updated.v)]);
    expect(editOwn.body.results[0].ok).toBe(true);
    const afterOwnEdit = server.db.getRow('tasks', 'tsk-w3-1')!;

    // Assignee CAN remove their own deliverable
    const delOwn = await sync(execA, [upsert('tasks', {
      ...afterOwnEdit.d,
      deliverables: afterOwnEdit.d.deliverables.filter((d: any) => d.id !== 'dlv-exec-link'),
    }, afterOwnEdit.v)]);
    expect(delOwn.body.results[0].ok).toBe(true);
  });

  it('enforces canRead ACL on task comments (reading, posting, and mention notifications)', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const execA = await loginAgent(server.app, 'exec-a@akhbar.tv');
    const execB = await loginAgent(server.app, 'exec-b@akhbar.tv');

    const taskTarget = { kind: 'task', id: 'tsk-w3-1', title: 'تجهيز تقرير ميداني' };

    // execA (assigned to tsk-w3-1, no news.view) CAN comment and mention admin (usr-1) and execB (usr-exec-b who cannot read tsk-w3-1)
    const postA = await sync(execA, [upsert('comments', {
      id: 'cmt-task-1',
      target: taskTarget,
      text: 'مرحباً @مدير النظام و @منفذ ب، رفعت المسودة',
      mentions: ['usr-1', 'usr-exec-b'],
    })]);
    expect(postA.body.results[0].ok).toBe(true);

    // execB (assigned-only, NOT assigned to tsk-w3-1) CANNOT post a comment on tsk-w3-1
    const postB = await sync(execB, [upsert('comments', {
      id: 'cmt-task-2',
      target: taskTarget,
      text: 'محاولة تعليق غير مصرح بها',
      mentions: [],
    })]);
    expect(postB.body.results[0].ok).toBe(false);

    // execB CANNOT see cmt-task-1 in bootstrap
    const bootB = await execB.get('/api/v1/data').set(H).expect(200);
    const commentsB = (bootB.body.collections.comments || []).map((r: any) => r.id);
    expect(commentsB).not.toContain('cmt-task-1');

    // execA CAN see cmt-task-1 in bootstrap
    const bootA = await execA.get('/api/v1/data').set(H).expect(200);
    const commentsA = (bootA.body.collections.comments || []).map((r: any) => r.id);
    expect(commentsA).toContain('cmt-task-1');

    // Mention notifications: usr-1 (creator + mentioned, canRead=true) got notified; usr-exec-b (mentioned, canRead=false) did NOT!
    const taskNotes = server.db.listCollection('notifications').map((r) => r.d).filter((n) => n.linkUrl === '/tasks/tsk-w3-1');
    expect(taskNotes.some((n) => n.userId === 'usr-1')).toBe(true);
    expect(taskNotes.some((n) => n.userId === 'usr-exec-b')).toBe(false);

    // When admin comments on the task, assignee (usr-exec-a) receives a notification even without being @mentioned
    const postAdmin = await sync(admin, [upsert('comments', {
      id: 'cmt-task-3',
      target: taskTarget,
      text: 'ممتاز، أضف فقرة الخلاصة',
      mentions: [],
    })]);
    expect(postAdmin.body.results[0].ok).toBe(true);
    const afterAdminNotes = server.db.listCollection('notifications').map((r) => r.d).filter((n) => n.linkUrl === '/tasks/tsk-w3-1');
    expect(afterAdminNotes.some((n) => n.userId === 'usr-exec-a')).toBe(true);
  });

  it('enforces canRead ACL on card comments and card deliverables', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const execA = await loginAgent(server.app, 'exec-a@akhbar.tv');
    const execB = await loginAgent(server.app, 'exec-b@akhbar.tv');

    // Admin creates a card with a step assigned to usr-exec-a
    const stepTypeId = stepTypesOf(server.db.getRow('settings', 'singleton')?.d)[0].id;
    const cardRes = await sync(admin, [upsert('productionCards', {
      id: 'crd-w3-1',
      title: 'تكليف تغطية خاصة',
      kind: 'OPERATIONS',
      status: 'OPEN',
      priority: 'NORMAL',
      ownerId: 'usr-1',
      steps: [
        { id: 'stp-1', title: 'إعداد المادة', type: stepTypeId, status: 'TODO', assigneeId: 'usr-exec-a', complexity: 1 },
      ],
    })]);
    expect(cardRes.body.results[0].ok).toBe(true);

    const cardTarget = { kind: 'card', id: 'crd-w3-1', title: 'تكليف تغطية خاصة' };

    // execA can comment on the card and mention admin + execB
    const cmtA = await sync(execA, [upsert('comments', {
      id: 'cmt-card-1',
      target: cardTarget,
      text: 'بدأت العمل على التكليف @مدير النظام',
      mentions: ['usr-1', 'usr-exec-b'],
    })]);
    expect(cmtA.body.results[0].ok).toBe(true);

    // execB cannot comment on the card and cannot see cmt-card-1
    const cmtB = await sync(execB, [upsert('comments', {
      id: 'cmt-card-2',
      target: cardTarget,
      text: 'لا أملك صلاحية',
      mentions: [],
    })]);
    expect(cmtB.body.results[0].ok).toBe(false);

    const bootB = await execB.get('/api/v1/data').set(H).expect(200);
    expect((bootB.body.collections.comments || []).map((r: any) => r.id)).not.toContain('cmt-card-1');

    // Notifications: admin notified, execB NOT notified
    const cardNotes = server.db.listCollection('notifications').map((r) => r.d).filter((n) => n.linkUrl === '/cards/crd-w3-1');
    expect(cardNotes.some((n) => n.userId === 'usr-1')).toBe(true);
    expect(cardNotes.some((n) => n.userId === 'usr-exec-b')).toBe(false);

    // execA can attach a work_upload deliverable to the card and download it
    const cardUp = await execA
      .post('/api/v1/work/upload')
      .set(H)
      .set('Content-Type', 'text/plain')
      .set('X-File-Name', encodeURIComponent('card-output.txt'))
      .send(Buffer.from('CARD-DELIVERABLE'))
      .expect(201);
    const cardRow = server.db.getRow('productionCards', 'crd-w3-1')!;
    const attachRes = await sync(execA, [upsert('productionCards', {
      ...cardRow.d,
      deliverables: [cardUp.body.deliverable],
    }, cardRow.v)]);
    expect(attachRes.body.results[0].ok).toBe(true);
    await admin.get(cardUp.body.deliverable.url).expect(200);
    await execB.get(cardUp.body.deliverable.url).expect(404);

    // Admin adds a link deliverable to the card; execA cannot modify its name or note
    const cardAfterExec = server.db.getRow('productionCards', 'crd-w3-1')!;
    const adminAddLink = await sync(admin, [upsert('productionCards', {
      ...cardAfterExec.d,
      deliverables: [
        ...cardAfterExec.d.deliverables,
        { id: 'dlv-card-mgr-link', kind: 'link', name: 'مرجع المدير', url: 'https://example.com/card-ref', note: 'ملاحظة أصلية' },
      ],
    }, cardAfterExec.v)]);
    expect(adminAddLink.body.results[0].ok).toBe(true);
    const cardWithMgrLink = server.db.getRow('productionCards', 'crd-w3-1')!;

    const cardRenameForeign = await sync(execA, [upsert('productionCards', {
      ...cardWithMgrLink.d,
      deliverables: cardWithMgrLink.d.deliverables.map((d: any) =>
        d.id === 'dlv-card-mgr-link' ? { ...d, name: 'اسم مبدل' } : d,
      ),
    }, cardWithMgrLink.v)]);
    expect(cardRenameForeign.body.results[0].ok).toBe(false);

    const cardNoteForeign = await sync(execA, [upsert('productionCards', {
      ...cardWithMgrLink.d,
      deliverables: cardWithMgrLink.d.deliverables.map((d: any) =>
        d.id === 'dlv-card-mgr-link' ? { ...d, note: 'ملاحظة مبدلة' } : d,
      ),
    }, cardWithMgrLink.v)]);
    expect(cardNoteForeign.body.results[0].ok).toBe(false);
  });
});
