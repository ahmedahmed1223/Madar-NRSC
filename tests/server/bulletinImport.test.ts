import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { seedDatabase } from '../../src/server/seed';
import { departmentsOf } from '../../src/shared/departments';

it('reconciles two durations and one append with 80 original rows, refusing stale reviews', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const send = (body: object, suffix = '') => admin.post('/api/v1/bulletin-import' + suffix).set('X-NRCS-Client', 'web').send(body);
    const rows = Array.from({ length: 80 }, (_, i) => ({ row: i + 1, slug: 'فاصل ' + i, type: 'BREAK', script: '', durationSeconds: 15 }));
    const initial = { key: randomUUID(), title: 'النشرة اليومية', kind: 'MAIN', date: '2025-01-07', time: '09:00', minutes: 30, taskMode: 'none', rows };
    const id = (await send(initial).expect(201)).body.id;
    const stories = () => server.db.listCollection('bulletinStories').filter(row => row.d.bulletinId === id);
    const payload = { ...initial, key: randomUUID(), rows: [...rows.map((r, i) => i < 2 ? { ...r, durationSeconds: 25 } : r),
      { ...rows[0], row: 81, slug: 'فقرة جديدة' }] };
    const compare = async () => (await send(payload, '/compare').expect(200)).body.plan;
    const plan = await compare();
    expect(plan.changes.map((r: { row: number }) => r.row)).toEqual([1, 2, 81]);
    const apply = (revision: string) => send({ ...payload, reimport: { bulletinId: id, revision, selected: [1, 2, 81] } });
    const [edited] = stories().filter(row => row.d.slug === 'فاصل 33');
    server.db.writeRow('bulletinStories', edited.id, { ...edited.d, directorNotes: 'مراجعة زميل' }, edited.p, null);
    await apply(plan.revision).expect(409);
    expect(stories()).toHaveLength(80);
    const refreshed = await compare();
    await apply(refreshed.revision).expect(201);
    await apply(refreshed.revision).expect(201);
    await send({ ...payload, reimport: { bulletinId: id, revision: refreshed.revision, selected: [1] } }).expect(409);
    expect(stories()).toHaveLength(81);
    expect(stories().filter(row => row.d.manualSeconds === 25)).toHaveLength(2);
    expect(server.db.getRow('bulletinStories', edited.id)?.d.directorNotes).toBe('مراجعة زميل');
    expect((await compare()).changes).toEqual([]);
  } finally { server.close(); }
});

it('imports the rundown and assigned completions atomically, and makes retries idempotent', async () => {
  const server = await createTestServer();
  try {
    const users = server.db.listCollection('users');
    const administrator = users.find(row => ['SUPER_ADMIN', 'ADMIN'].includes(row.d.role))!;
    const journalist = users.find(row => row.d.role === 'JOURNALIST')!;
    const admin = await loginAgent(server.app, administrator.d.email);
    const employee = await loginAgent(server.app, journalist.d.email);
    const route = '/api/v1/bulletin-import';
    const headers = { 'X-NRCS-Client': 'web' };
    const payload = {
      key: randomUUID(), title: 'نشرة الاستيراد التجريبية', kind: 'MAIN', date: '2025-10-01',
      time: '12:00', minutes: 30, taskMode: 'COMPLETED',
      rows: [{ row: 5, slug: 'موضوع الفقرة', type: 'VO', script: 'نص افتتاح الفقرة التجريبية.', editorId: journalist.id }],
    };
    await employee.post(route).set(headers).send(payload).expect(403);
    await admin.post(route).set(headers).send({
      ...payload, rows: [...payload.rows, { ...payload.rows[0], row: 6, editorId: 'not-a-member' }],
    }).expect(403);
    expect(server.db.listCollection('bulletins').some(row => row.d.title === payload.title)).toBe(false);
    const first = await admin.post(route).set(headers).send(payload).expect(201);
    expect(first.body).toMatchObject({ stories: 1, tasks: 1 });
    expect(server.db.getRow('bulletins', first.body.id)?.d.status).toBe('PLANNING');
    expect((await admin.post(route).set(headers).send(payload).expect(201)).body).toEqual(first.body);
    const story = server.db.listCollection('bulletinStories').find(row => row.d.bulletinId === first.body.id)!;
    expect(story.d.status).toBe('DRAFT');
    const task = server.db.listCollection('tasks').filter(row => row.d.relatedEntityId === story.id);
    expect(task).toHaveLength(1);
    expect(task[0].d).toMatchObject({ status: 'COMPLETED', assigneeId: journalist.id });
    expect(server.db.listCollection('workLogCompletions').some(row => row.d.source.id === task[0].id)).toBe(true);
    const employeeRows = await employee.get('/api/v1/work-log/rows').query({ view: 'personal', from: '2025-10-01', to: '2025-10-01' }).expect(200);
    expect(employeeRows.body.items.some((row: any) => row.completion?.source?.id === task[0].id && row.workDate === '2025-10-01')).toBe(true);
    const adminRows = await admin.get('/api/v1/work-log/rows').query({ view: 'reports', from: '2025-10-01', to: '2025-10-01' }).expect(200);
    expect(adminRows.body.items.some((row: any) => row.completion?.source?.id === task[0].id && row.workDate === '2025-10-01')).toBe(true);
  } finally {
    server.close();
  }
});

it('excludes video timing by default and imports only explicit timings when enabled', async () => {
  const server = await createTestServer();
  try {
    const administrator = server.db.listCollection('users').find(row => ['SUPER_ADMIN', 'ADMIN'].includes(row.d.role))!;
    const admin = await loginAgent(server.app, administrator.d.email);
    const payload = {
      title: 'نشرة لاختبار المدد', kind: 'MAIN', date: '2025-10-01',
      time: '12:00', minutes: 30, taskMode: 'none',
      rows: [
        { row: 5, slug: 'فيديو بمدة', type: 'VO', script: 'النص التجريبي', durationSeconds: 75 },
        { row: 6, slug: 'فيديو بلا مدة', type: 'PKG', script: '' },
        { row: 7, slug: 'فاصل', type: 'BREAK', script: '', durationSeconds: 120 },
        { row: 8, slug: 'قراءة', type: 'READER', script: 'نص يقرأه المذيع', durationSeconds: 90 },
      ],
    };
    for (const includeVideoDurations of [undefined, true]) {
      const result = await admin.post('/api/v1/bulletin-import').set('X-NRCS-Client', 'web').send({
        ...payload, key: randomUUID(), includeVideoDurations,
      }).expect(201);
      const stories = server.db.listCollection('bulletinStories').filter(row => row.d.bulletinId === result.body.id);
      const storyByType = (type: string) => stories.find(row => row.d.type === type)!.d;
      expect(storyByType('VO').clipSeconds).toBe(includeVideoDurations ? 75 : undefined);
      expect(storyByType('PKG').clipSeconds).toBeUndefined();
      expect(storyByType('BREAK').manualSeconds).toBe(120);
      expect(storyByType('READER')).toMatchObject({ script: 'نص يقرأه المذيع' });
      expect(storyByType('READER').manualSeconds).toBeUndefined();
    }
  } finally {
    server.close();
  }
});

it('accepts historical aired status without creating a live session or approving imported stories', async () => {
  const server = await createTestServer();
  try {
    const administrator = server.db.listCollection('users').find(row => ['SUPER_ADMIN', 'ADMIN'].includes(row.d.role))!;
    const admin = await loginAgent(server.app, administrator.d.email);
    const payload = { key: randomUUID(), title: 'نشرة من الأرشيف', kind: 'MAIN', date: '2025-10-01',
      time: '17:00', minutes: 30, taskMode: 'none', bulletinStatus: 'DONE',
      rows: [{ row: 5, slug: 'فقرة من الأرشيف', type: 'READER', script: 'النص الأصلي' }],
    };
    const send = (body: unknown) => admin.post('/api/v1/bulletin-import').set('X-NRCS-Client', 'web').send(body as object);
    const originalCount = server.db.listCollection('onAir').length;
    const result = await send(payload).expect(201);
    expect(server.db.getRow('bulletins', result.body.id)?.d.status).toBe('DONE');
    expect(server.db.listCollection('bulletinStories').find(row => row.d.bulletinId === result.body.id)?.d.status).toBe('DRAFT');
    expect(server.db.listCollection('onAir')).toHaveLength(originalCount);
    await send({ ...payload, key: randomUUID(), date: '2099-10-01' }).expect(400);
    await send({ ...payload, key: randomUUID(), bulletinStatus: 'ON_AIR' }).expect(400);
    expect(server.db.listCollection('bulletins').filter(row => row.d.title === payload.title)).toHaveLength(1);
  } finally {
    server.close();
  }
});

it('accepts configured bulletin types and keeps references when their labels change', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const worker = await loginAgent(server.app, 'journalist@akhbar.tv');
    const headers = { 'X-NRCS-Client': 'web' };
    const kind = { id: 'bkind-local', name: 'نشرة محلية' };
    const storyKind = { id: 'bsk-local', name: 'متابعة محلية', base: 'READER' };
    const setKinds = async (agent: typeof admin, kinds: typeof kind[]) => {
      const current = server.db.getRow('settings', 'singleton')!;
      const response = await agent.post('/api/v1/data/sync').set(headers).send({
        ops: [{ c: 'settings', id: current.id, op: 'upsert', baseV: current.v, d: { ...current.d, bulletinKinds: kinds, bulletinStoryKinds: [storyKind] } }],
      });
      return response.body.results[0];
    };
    expect(await setKinds(worker, [kind])).toMatchObject({ ok: false });
    expect(await setKinds(admin, [kind])).toMatchObject({ ok: true });
    const payload = {
      key: randomUUID(), title: 'نشرة محلية مستوردة', kind: kind.id, date: '2025-10-01',
      time: '12:00', minutes: 30, taskMode: 'none',
      rows: [{ row: 5, slug: 'موضوع الفقرة', type: 'READER', storyKindId: storyKind.id, script: 'نص افتتاح النشرة.' }],
    };
    await admin.post('/api/v1/bulletin-import').set(headers).send({ ...payload, kind: 'bkind-unknown' }).expect(400);
    const mismatch = await admin.post('/api/v1/bulletin-import').set(headers).send({
      ...payload, rows: [{ ...payload.rows[0], type: 'PKG' }],
    });
    expect(mismatch.status).toBeGreaterThanOrEqual(400);
    expect(server.db.listCollection('bulletins').some(row => row.d.title === payload.title)).toBe(false);
    const result = await admin.post('/api/v1/bulletin-import').set(headers).send(payload).expect(201);
    expect(server.db.listCollection('bulletinStories').find(row => row.d.bulletinId === result.body.id)?.d)
      .toMatchObject({ type: 'READER', storyKindId: storyKind.id });
    expect(await setKinds(admin, [])).toMatchObject({ ok: false });
    expect(await setKinds(admin, [{ ...kind, name: 'الأخبار المحلية' }])).toMatchObject({ ok: true });
    expect(server.db.getRow('bulletins', result.body.id)?.d.kind).toBe(kind.id);
  } finally {
    server.close();
  }
});

it('documents only the matched work for aired imports in automatic mode and preserves explicit choices', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'journalist@akhbar.tv');
    const editorId = (await editor.get('/api/v1/auth/me').expect(200)).body.user.id;
    const date = '2025-10-02';
    const send = (agent: typeof admin, body: object) =>
      agent.post('/api/v1/bulletin-import').set('X-NRCS-Client', 'web').send(body);
    const payload = { key: randomUUID(), title: 'النشرة المذاعة من إعداد Excel', kind: 'MAIN', date,
      time: '19:00', minutes: 30, bulletinStatus: 'DONE',
      rows: [
        { row: 5, slug: 'الفقرة المطابقة', type: 'READER', script: 'نص الفقرة الأولى', editorId },
        { row: 6, slug: 'فقرة بلا إسناد', type: 'READER', script: 'نص الفقرة الثانية' },
      ],
    };
    await send(admin, payload).expect(400);
    const result = await send(admin, { ...payload, taskMode: 'AUTO' }).expect(201);
    expect(result.body).toMatchObject({ stories: 2, tasks: 1, completedTasks: 1 });
    expect((await send(admin, { ...payload, taskMode: 'AUTO' }).expect(201)).body).toEqual(result.body);

    const omitted = await send(admin, { ...payload, key: randomUUID(), taskMode: 'none' }).expect(201);
    expect(omitted.body).toMatchObject({ tasks: 0, completedTasks: 0 });
    const planned = await send(admin, { ...payload, key: randomUUID(), taskMode: 'AUTO', bulletinStatus: 'PLANNING' }).expect(201);
    expect(planned.body).toMatchObject({ tasks: 0, completedTasks: 0 });
    const open = await send(admin, { ...payload, key: randomUUID(), taskMode: 'TODO' }).expect(201);
    expect(open.body).toMatchObject({ tasks: 1, completedTasks: 0 });

    const actor = server.db.getRow('users', 'usr-8')!;
    server.db.writeRow('users', actor.id, { ...actor.d, customPermissions: ['!tasks.create_assign'] }, actor.p, null);
    const limited = await loginAgent(server.app, actor.d.email);
    expect((await limited.get('/api/v1/bulletin-import/options').expect(200)).body.tasksEnabled).toBe(false);
    const noPermission = await send(limited, { ...payload, key: randomUUID(), taskMode: 'AUTO' }).expect(201);
    expect(noPermission.body).toMatchObject({ tasks: 0, completedTasks: 0 });
    await send(limited, { ...payload, key: randomUUID(), taskMode: 'COMPLETED' }).expect(403);
    await send(admin, { ...payload, key: randomUUID(), taskMode: 'AUTO', date: '2099-10-01' }).expect(400);

    const editorLog = (await editor.get('/api/v1/work-log/rows').query({ view: 'personal', from: date, to: date }).expect(200)).body.items;
    const archiveLog = (await admin.get('/api/v1/work-log/rows').query({ view: 'reports', from: date, to: date }).expect(200)).body.items;
    const story = server.db.listCollection('bulletinStories').find(row =>
      row.d.bulletinId === result.body.id && row.d.slug === payload.rows[0].slug)!;
    const task = server.db.listCollection('tasks').find(row => row.d.relatedEntityId === story.id)!;
    expect(task.d).toMatchObject({ assigneeId: editorId, status: 'COMPLETED', workDate: date });
    const expected = { title: 'تحرير · الفقرة المطابقة', workDate: date, employeeId: editorId,
      completion: { source: { kind: 'task', id: task.id } } };
    expect(editorLog.filter((item: { title: string }) => item.title === expected.title)).toMatchObject([expected]);
    expect(archiveLog.filter((item: { title: string }) => item.title === expected.title)).toMatchObject([expected]);
  } finally { server.close(); }
});


it('grants and revokes Excel import on an existing system role without delegating publishing or task assignment', async () => {
  const { db, app, close } = await createTestServer();
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const writer = await loginAgent(app, 'journalist@akhbar.tv');
    const role = db.getRow('roles', 'role-journalist')!;
    const permission = 'bulletins.import_excel';
    const route = '/api/v1/bulletin-import';
    const headers = { 'X-NRCS-Client': 'web' };
    const editPermissions = async (granted: boolean) => {
      const stored = db.getRow('roles', role.id)!;
      const response = await admin.post('/api/v1/data/sync').set(headers).send({ ops: [{
        c: 'roles', id: role.id, op: 'upsert', baseV: stored.v,
        d: { ...stored.d, permissions: granted ? [...role.d.permissions, permission] : role.d.permissions },
      }] }).expect(200);
      expect(response.body.results[0]).toMatchObject({ ok: true });
    };
    await writer.get(route + '/options').expect(403);
    await editPermissions(true);
    expect((await writer.get(route + '/options').expect(200)).body).toMatchObject({ tasksEnabled: false, canImportAired: false });
    const payload = { key: randomUUID(), title: 'نشرة من محرر صحفي', kind: 'MAIN', date: '2025-10-01',
      time: '12:00', minutes: 30, taskMode: 'none',
      rows: [{ row: 1, slug: 'قصة مستوردة', type: 'READER', script: 'نص للاعتماد لاحقًا' }] };
    await writer.post(route).set(headers).send({ ...payload, taskMode: 'COMPLETED' }).expect(403);
    await writer.post(route).set(headers).send({ ...payload, bulletinStatus: 'DONE' }).expect(403);
    const created = await writer.post(route).set(headers).send(payload).expect(201);
    expect(created.body).toMatchObject({ stories: 1, tasks: 0 });
    const imported = db.getRow('bulletins', created.body.id)!;
    expect(imported.d.status).toBe('PLANNING');
    expect(imported.d.editorId).toBeUndefined();
    const story = db.listCollection('bulletinStories').find(row => row.d.bulletinId === imported.id)!;
    expect(story.d.status).toBe('DRAFT');
    const reviewStory = (status: string, version: number) =>
      writer.post('/api/v1/data/sync').set(headers).send({ ops: [{
        c: 'bulletinStories', id: story.id, op: 'upsert', baseV: version,
        d: { ...story.d, status },
      }] }).expect(200);
    expect((await reviewStory('READY', story.v)).body.results[0]).toMatchObject({ ok: true });
    expect((await reviewStory('APPROVED', db.getRow('bulletinStories', story.id)!.v)).body.results[0])
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const denied = await writer.post('/api/v1/data/sync').set(headers).send({ ops: [{
      c: 'bulletins', id: 'unrelated-bulletin', op: 'upsert',
      d: { ...imported.d, id: 'unrelated-bulletin' },
    }] }).expect(200);
    expect(denied.body.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const markAired = await writer.post('/api/v1/data/sync').set(headers).send({ ops: [{
      c: 'bulletins', id: imported.id, op: 'upsert', baseV: imported.v,
      d: { ...imported.d, status: 'DONE' },
    }] }).expect(200);
    expect(markAired.body.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    await editPermissions(false);
    await writer.get(route + '/options').expect(403);
    await writer.post(route).set(headers).send({ ...payload, key: randomUUID() }).expect(403);
  } finally { await close(); }
});


it('preserves legacy import rights once for an eligible department head', async () => {
  const { db, app, config, close } = await createTestServer();
  try {
    const writer = db.listCollection('users').find(row => row.d.email === 'journalist@akhbar.tv')!;
    const settings = db.getRow('settings', 'singleton')!;
    const departments = departmentsOf(settings.d);
    db.writeRow('settings', settings.id, {
      ...settings.d,
      departments: departments.map(department => department.id === 'newsroom' ? { ...department, headUserId: writer.id } : department),
    }, settings.p, null);
    const permission = 'bulletins.import_excel';
    const updateOverrides = (codes: string[]) => {
      const user = db.getRow('users', writer.id)!;
      db.writeRow('users', writer.id, { ...user.d, customPermissions: codes }, user.p, null);
    };
    updateOverrides(['bulletins.manage']);
    db.setMeta('bulletin_import_legacy_heads', '0');
    const agent = await loginAgent(app, writer.d.email);
    const options = '/api/v1/bulletin-import/options';
    await agent.get(options).expect(403);
    await seedDatabase(db, config);
    await agent.get(options).expect(200);
    expect(db.getRow('users', writer.id)?.d.customPermissions).toContain(permission);
    expect(db.getRow('roles', 'role-journalist')?.d.permissions).not.toContain(permission);
    updateOverrides(['bulletins.manage']);
    await seedDatabase(db, config);
    await agent.get(options).expect(403);
  } finally {
    close();
  }
});
