import { afterAll, beforeAll, expect, it } from 'vitest';
import request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let editor: Awaited<ReturnType<typeof loginAgent>>;
let admin: Awaited<ReturnType<typeof loginAgent>>;
let other: Awaited<ReturnType<typeof loginAgent>>;
const route = (kind: string, id: string) => `/api/v1/work-focus/records/${kind}/${id}/production`;
const sourceId = 'qa-production-news';
const hiddenId = 'qa-production-secret';

beforeAll(async () => {
  server = await createTestServer();
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...settings.d, stations: [
    { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
  ] }, settings.p, null);
  for (const [userId, stationId] of [['usr-2', 'gaza'], ['usr-3', 'beirut']]) {
    const user = db.getRow('users', userId)!;
    db.writeRow('users', userId, { ...user.d, stationId }, user.p, null);
  }
  const write = (kind: Parameters<typeof db.writeRow>[0], id: string, data: Record<string, unknown>, position = 1) =>
    db.writeRow(kind, id, { id, ...data }, position, null);
  write('stories', 'qa-production-coverage', { title: 'تغطية الاختبار', stationId: 'gaza', status: 'ACTIVE' });
  write('news', sourceId, { title: 'خبر تجريبي', storyId: 'qa-production-coverage', stationId: 'gaza', authorId: 'usr-2', status: 'APPROVED', mediaIds: ['qa-media', 'qa-media', 'qa-private'] });
  write('news', hiddenId, { title: 'خبر في محطة محجوبة', stationId: 'beirut', authorId: 'usr-3', status: 'APPROVED' });
  write('media', 'qa-media', { title: 'لقطة تجريبية', stationId: 'gaza', ownerId: 'usr-2', mediaType: 'VIDEO', tags: [] });
  write('media', 'qa-private', { title: 'مرفق خاص لا يعرض', ownerId: 'usr-2', privateMessageMedia: { messageId: 'unavailable', uploadId: 'secret' } });
  write('tasks', 'qa-production-task', { title: 'تكليف الخبر', stationId: 'gaza', assigneeId: 'usr-2', status: 'TODO', relatedEntityType: 'NEWS', relatedEntityId: sourceId });
  write('tasks', 'qa-production-other', { title: 'تكليف في محطة محجوبة', stationId: 'beirut', assigneeId: 'usr-3', status: 'TODO', relatedEntityType: 'NEWS', relatedEntityId: sourceId });
  write('tasks', 'qa-deleted', { title: 'تكليف محذوف', stationId: 'gaza', assigneeId: 'usr-2', status: 'TODO', relatedEntityType: 'NEWS', relatedEntityId: sourceId, deletedAt: '2026-12-31T00:00:00Z' });
  write('bulletins', 'qa-production-bulletin', { title: 'نشرة تجريبية', stationId: 'gaza', editorId: 'usr-2', status: 'PLANNING' });
  write('bulletinStories', 'qa-production-bulletin-story', { slug: 'قصة تجريبية', bulletinId: 'qa-production-bulletin', newsId: sourceId, clipMediaId: 'qa-media', status: 'DRAFT' });
  write('requests', 'qa-production-request', { title: 'طلب لقصة النشرة', type: 'MONTAGE', departmentId: 'montage', stationId: 'gaza', requesterId: 'usr-2', assigneeId: 'usr-2', status: 'PENDING', storyCopy: { bulletinId: 'qa-production-bulletin', storyId: 'qa-production-bulletin-story', revision: 1 } });
  admin = await loginAgent(server.app, 'admin@akhbar.tv');
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
  other = await loginAgent(server.app, 'journalist@akhbar.tv');
});
afterAll(() => server.close());

it('returns typed canonical relations and deduplicates media without creating duplicate records', async () => {
  const before = server.db.currentRev();
  await request(server.app).get(route('news', sourceId)).expect(401);
  const result = await admin.get(route('news', sourceId)).expect(200);
  expect(result.headers['cache-control']).toContain('no-store');
  expect(result.body.source).toEqual({ kind: 'news', id: sourceId });
  const items = result.body.items as { ref: {kind: string; id: string}; relations: string[]; path: string }[];
  expect(items).toEqual(expect.arrayContaining([
    expect.objectContaining({ ref: {kind: 'stories', id: 'qa-production-coverage'}, relations: ['covers'] }),
    expect.objectContaining({ ref: {kind: 'tasks', id: 'qa-production-task'}, relations: ['assigned'] }),
    expect.objectContaining({ ref: {kind: 'bulletinStories', id: 'qa-production-bulletin-story'}, relations: ['uses-news'], path: '/bulletins/qa-production-bulletin?story=qa-production-bulletin-story' }),
    expect.objectContaining({ ref: {kind: 'media', id: 'qa-media'}, relations: ['uses-media'] }),
  ]));
  expect(items.filter(item => item.ref.id === 'qa-media')).toHaveLength(1);
  expect(JSON.stringify(result.body)).not.toContain('qa-deleted');
  expect(JSON.stringify(result.body)).not.toContain('qa-private');
  expect(server.db.currentRev()).toBe(before);
});

it('does not let a relation confer access to a different station or hidden source', async () => {
  const data = (await editor.get(route('news', sourceId)).expect(200)).body;
  expect(JSON.stringify(data)).not.toContain('qa-production-other');
  expect(JSON.stringify(data)).not.toContain('تكليف في محطة محجوبة');
  await editor.get(route('news', hiddenId)).expect(404);
  await other.get(route('news', sourceId)).expect(404);
  await editor.get(route('users', 'usr-2')).expect(400);
});

it('finds request provenance from the bulletin copy relation and keeps approval status canonical', async () => {
  const { items } = (await admin.get(route('bulletins', 'qa-production-bulletin')).expect(200)).body;
  expect(items).toEqual(expect.arrayContaining([
    expect.objectContaining({ ref: { kind: 'requests', id: 'qa-production-request' }, relations: ['request'], status: 'PENDING' }),
    expect.objectContaining({ ref: { kind: 'bulletinStories', id: 'qa-production-bulletin-story' }, relations: ['contains'], status: 'DRAFT' }),
  ]));
});

it('returns partial pages with no raw candidate IDs in the cursor and reaches relations beyond unrelated rows', async () => {
  const { db } = server;
  const id = 'qa-pagination-source';
  db.writeRow('news', id, { id, title: 'خبر ترقيم الصفحات', status: 'APPROVED', stationId: 'gaza', authorId: 'usr-2' }, 900, null);
  db.transaction(() => {
    for (let i = 0; i < 440; i++) {
      const id = `qa-unrelated-${i}`;
      db.writeRow('tasks', id, { id, title: 'مهمة غير مرتبطة', status: 'TODO', stationId: 'beirut', assigneeId: 'usr-3' }, 100 + Math.floor(i / 3), null);
    }
    const task = 'qa-late-related';
    db.writeRow('tasks', task, { id: task, title: 'تكليف مرتبط بعد صفحة', status: 'TODO', stationId: 'gaza', assigneeId: 'usr-2', relatedEntityType: 'NEWS', relatedEntityId: id }, 900, null);
  });
  const path = route('news', id);
  const first = (await editor.get(path).expect(200)).body;
  expect(first.complete).toBe(false);
  expect(first.nextCursor).toBeTruthy();
  expect(JSON.stringify(first)).not.toContain('qa-unrelated');
  expect(first.items.map((row: {ref: {id: string}}) => row.ref.id)).not.toContain('qa-late-related');
  await admin.get(path).query({ cursor: first.nextCursor }).expect(409);
  const found = new Set<string>();
  let next = first.nextCursor as string | undefined;
  let complete = first.complete;
  for (let i = 0; next && i < 20; i++) {
    const page = (await editor.get(path).query({ cursor: next }).expect(200)).body;
    for (const item of page.items) found.add(item.ref.id);
    next = page.nextCursor;
    complete = page.complete;
  }
  expect(complete).toBe(true);
  expect(found).toEqual(new Set(['qa-late-related']));
  db.writeRow('news', id, { ...db.getRow('news', id)!.d, title: 'تغيير النسخة' }, 900, null);
  await editor.get(path).query({ cursor: first.nextCursor }).expect(409);
});

it('reads date-scoped editorial calendar milestones without expanding department or record visibility', async () => {
  const { db } = server;
  const adminUser = db.listCollection('users').find(internal => internal.d.email === 'admin@akhbar.tv')!;
  const program = 'qa-calendar-program';
  db.writeRow('programs', program, { id: program, title: 'برنامج تقويم', stationId: 'gaza', producerId: adminUser.id }, 0, null);
  db.writeRow('episodes', 'qa-calendar-episode', { id: 'qa-calendar-episode', programId: program, title: 'حلقة تقويم',
    status: 'PLANNING', stationId: 'gaza', producerId: adminUser.id, broadcastDate: '2026-12-31', startTime: '23:30', endTime: '00:15', recordingDate: '2026-12-30' }, 0, null);
  db.writeRow('bulletins', 'qa-calendar-bulletin', { id: 'qa-calendar-bulletin', title: 'نشرة تقويم', status: 'PLANNING', stationId: 'gaza',
    editorId: adminUser.id, date: '2026-12-31', startTime: '19:00', plannedSeconds: 1800 }, 0, null);
  db.writeRow('diary', 'qa-calendar-diary', { id: 'qa-calendar-diary', title: 'حدث تقويم', date: '2026-12-31', stationId: 'gaza',
    assigneeIds: [adminUser.id], coverage: 'COVER', createdById: adminUser.id }, 0, null);
  db.writeRow('diary', 'qa-hidden-calendar-diary', { id: 'qa-hidden-calendar-diary', title: 'حدث خاص بمحطة أخرى', date: '2026-12-31', stationId: 'beirut',
    assigneeIds: ['usr-3'], coverage: 'COVER', createdById: 'usr-3' }, 0, null);
  const path = '/api/v1/work-focus/production-calendar';
  const query = { from: '2026-12-30', to: '2027-01-01', scope: 'personal' };
  const before = db.currentRev();
  const result = await admin.get(path).query(query).expect(200);
  expect(result.body.complete).toBe(true);
  const events = result.body.events as { id: string; title: string; start: string; end?: string; allDay: boolean; kind: string; path: string }[];
  expect(events).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'editorial:episode:qa-calendar-episode:air', kind: 'editorial', title: 'حلقة تقويم', allDay: false, path: '/episodes/qa-calendar-episode' }),
    expect.objectContaining({ id: 'editorial:episode:qa-calendar-episode:recording', kind: 'editorial', allDay: true, start: '2026-12-30' }),
    expect.objectContaining({ id: 'editorial:bulletin:qa-calendar-bulletin', kind: 'editorial', allDay: false }),
    expect.objectContaining({ id: 'editorial:diary:qa-calendar-diary', kind: 'editorial', allDay: true, start: '2026-12-31' }),
  ]));
  expect(events.find(event => event.id.endsWith(':air'))!.end).toBeTruthy();
  expect(events).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: 'editorial:diary:qa-hidden-calendar-diary' })]));
  expect(JSON.stringify((await editor.get(path).query(query).expect(200)).body)).not.toContain('حدث خاص بمحطة أخرى');
  await editor.get(path).query({ ...query, scope: 'department', department: 'unknown-dept' }).expect(403);
  await admin.get(path).query({ ...query, from: '2026-01-01' }).expect(400);
  expect(db.currentRev()).toBe(before);
});
