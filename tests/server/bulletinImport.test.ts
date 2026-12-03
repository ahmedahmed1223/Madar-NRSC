import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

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
