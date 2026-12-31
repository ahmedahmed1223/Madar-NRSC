import { afterEach, beforeEach, expect, it } from 'vitest';
import request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => { server = await createTestServer(); });
afterEach(() => server.close());
const api = '/api/v1/work-focus';
const web = { 'X-NRCS-Client': 'web' };
const draft = { title: 'تغطية خاصة', startsOn: '2020-01-01', endsOn: '2099-01-01', state: 'OPEN',
  stationIds: [] as string[], departmentIds: [] as string[], priority: 'URGENT' };

it('documents one late record once across three branches and the parent without bypassing open branches', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const parent = (await admin.post(api).set(web).send(draft).expect(201)).body;
  const children: string[] = [];
  for (let i = 0; i < 3; i++) {
    const child = (await admin.post(api).set(web).send({ ...draft, title: 'فرع ' + i, parentId: parent.id }).expect(201)).body;
    children.push(child.id);
  }
  server.db.writeRow('tasks', 'late-branch', { id: 'late-branch', title: 'تسليم خارجي', status: 'TODO', dueDate: '2021-01-01', assigneeId: 'usr-3' }, 0, null);
  const path = (id: string) => api + '/' + id;
  for (const id of [children[0], parent.id]) await admin.post(path(id) + '/links').set(web).send({ kind: 'tasks', recordId: 'late-branch' }).expect(200);
  const close = (id: string, extra = {}) => admin.patch(path(id)).set(web).send({ state: 'CLOSED', revision: 1, ...extra });
  await close(children[0]).expect(422);
  const exception = { followUpId: 'usr-3', closureReason: 'المتابعة في الوردية التالية' };
  await close(children[0], exception).expect(200);
  await close(children[0], exception).expect(409);
  await close(parent.id).expect(422);
  for (const id of children.slice(1)) await close(id).expect(200);
  const data = (await admin.get(path(parent.id)).expect(200)).body;
  expect(data.topic.children).toHaveLength(3);
  expect(data.topic.totals.overdue).toBe(1);
  expect(data.unresolvedOverdue).toBe(0);
  expect(data.topic.children.find((child: { id: string }) => child.id === children[0])).toMatchObject(exception);
  await close(parent.id).expect(200);
});

it('protects scope changes and revisions and closes links after the deadline or terminal state', async () => {
  const { db, app } = server;
  const lead = db.listCollection('users').find(row => row.d.email === 'journalist@akhbar.tv')!;
  const worker = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
  const settings = db.getRow('settings', 'singleton')!;
  const departments = [{ id: 'transport', name: 'الخدمات', headUserId: lead.id, stationIds: ['gaza'] },
    { id: 'digital', name: 'الرقمي', stationIds: ['gaza'] }];
  db.writeRow('settings', settings.id, { ...settings.d, departments }, settings.p, null);
  db.writeRow('users', lead.id, { ...lead.d, departmentId: 'transport', stationId: 'gaza' }, lead.p, null);
  db.writeRow('users', worker.id, { ...worker.d, role: 'SUPPORT_SERVICES', departmentId: 'digital', stationId: 'gaza' }, worker.p, null);
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const head = await loginAgent(app, lead.d.email);
  const staff = await loginAgent(app, worker.d.email);
  await request(app).get(api).expect(401);
  await request(app).get(api + '?view=ticker').expect(401);
  await staff.post(api).set(web).send(draft).expect(403);
  await head.post(api).set(web).send(draft).expect(403);
  await head.post(api).set(web).send({ ...draft, stationIds: ['gaza'], departmentIds: ['digital'] }).expect(403);
  await admin.post(api).set(web).send({ ...draft, startsOn: '2099-12-01' }).expect(400);
  await admin.post(api).set(web).send({ ...draft, stationIds: ['unknown-station'] }).expect(400);
  const item = (await head.post(api).set(web).send({ ...draft, stationIds: ['gaza'], departmentIds: ['transport'] }).expect(201)).body;
  expect(item.canManage).toBe(true);
  const ticker = api + '?view=ticker';
  expect((await head.get(ticker).expect(200)).body.items).toContainEqual({ id: item.id, title: item.title });
  expect((await staff.get(ticker).expect(200)).body.items).not.toContainEqual(expect.objectContaining({ id: item.id }));
  expect((await staff.get(api)).body.items).toEqual([]);
  await staff.get(api + '/' + item.id).expect(404);
  await head.patch(api + '/' + item.id).set(web).send({ revision: 1, departmentIds: [] }).expect(403);
  await head.patch(api + '/' + item.id).set(web).send({ revision: 1, title: 'تحديث' }).expect(200);
  await head.patch(api + '/' + item.id).set(web).send({ revision: 1, title: 'قديم' }).expect(409);
  db.writeRow('tasks', 'hidden-dependency', { id: 'hidden-dependency', title: 'نص خارج نطاق المحطة', status: 'TODO', stationId:'beirut', assigneeId: worker.id }, 0, null);
  db.writeRow('tasks', 'head-task', { id: 'head-task', title: 'تغطية', status: 'PENDING', assigneeId: lead.id, dependsOnTaskIds:['hidden-dependency'] }, 0, null);
  const ref = { kind: 'tasks', recordId: 'head-task' };
  await head.post(api + '/' + item.id + '/links').set(web).send(ref).expect(200);
  const rev=db.currentRev();
  const insights=await head.get('/api/v1/production-center?topic='+item.id).expect(200);
  expect(insights.body).toMatchObject({complete:true,items:[{ref:{kind:'tasks',id:'head-task'},owner:{id:lead.id},insight:{key:'tasks:head-task',dependencies:[],evidence:{}}}]});
  expect(JSON.stringify(insights.body)).not.toContain('hidden-dependency');
  expect(db.currentRev()).toBe(rev);
  await staff.get('/api/v1/production-center?topic='+item.id).expect(404);
  await head.patch(api + '/' + item.id).set(web).send({ revision: 2, endsOn: '2020-12-31' }).expect(200);
  await head.post(api + '/' + item.id + '/links').set(web).send(ref).expect(409);
  expect((await head.get(ticker).expect(200)).body.items).not.toContainEqual(expect.objectContaining({ id: item.id }));
  const result = await head.patch(api + '/' + item.id).set(web).send({ revision: 3, state: 'CLOSED' }).expect(200);
  expect((await head.get(ticker).expect(200)).body.items).not.toContainEqual(expect.objectContaining({ id: item.id }));
  await head.patch(api + '/' + item.id).set(web).send({ revision: result.body.revision, state: 'OPEN' }).expect(409);
  await head.patch(api + '/' + item.id).set(web).send({ revision: result.body.revision, state: 'ARCHIVED' }).expect(200);
  await head.patch(api + '/' + item.id).set(web).send({ revision: result.body.revision + 1, state: 'OPEN' }).expect(409);
});

it('filters linked work and inherited accomplishments for each reader and deduplicates explicit links', async () => {
  const { db, app } = server;
  const driver = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
  db.writeRow('users', driver.id, { ...driver.d, role: 'SUPPORT_SERVICES', departmentId: 'newsroom', stationId: 'gaza' }, driver.p, null);
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const staff = await loginAgent(app, driver.d.email);
  const focus = (await admin.post(api).set(web).send(draft).expect(201)).body;
  const base = api + '/' + focus.id;
  const task = { id: 'mine', title: 'العمل الميداني', status: 'IN_PROGRESS', dueDate: '2021-01-01', assigneeId: driver.id };
  db.writeRow('tasks', task.id, task, 0, null);
  db.writeRow('tasks', 'other', { ...task, id: 'other', title: 'عمل خاص', assigneeId: 'somebody-else' }, 1, null);
  const entry = { id: 'my-entry', title: 'إنجاز خاص', workDate: '2026-01-01', employeeId: driver.id, departmentId: 'newsroom', stationId: 'gaza',
    source: { kind: 'task', id: task.id }, status: 'approved', templateSnapshot: { title: 'إنجاز ميداني', fields: [] } };
  db.writeRow('workLogEntries', entry.id, entry, 0, null);
  db.writeRow('workLogEntries', 'other-entry', { ...entry, id: 'other-entry', employeeId: 'somebody-else' }, 1, null);
  const send = (actor: typeof staff, kind: string, recordId: string) => actor.post(base + '/links').set(web).send({ kind, recordId });
  await send(admin, 'tasks', 'other').expect(200);
  await send(staff, 'tasks', 'other').expect(404);
  await send(staff, 'tasks', 'mine').expect(200);
  await send(staff, 'tasks', 'mine').expect(200);
  await staff.get(api + '/records/workLogEntries/other-entry').expect(404);
  const inherited = (await staff.get(api + '/records/workLogEntries/my-entry').expect(200)).body;
  expect(inherited.linked[0]).toMatchObject({ id: focus.id, canUnlink: false });
  const before = (await staff.get(base).expect(200)).body;
  expect(before.totals).toEqual({ linked: 2, completed: 1, approved: 1, overdue: 1 });
  expect(before.links.find((link: { recordId: string }) => link.recordId === 'my-entry')).toMatchObject({ inherited: true, path: '/work-log/my-entry' });
  expect((await admin.get(base)).body.links.find((link: { recordId: string }) => link.recordId === 'my-entry').path).toBe('/work-log-reports/my-entry');
  await send(staff, 'workLogEntries', 'my-entry').expect(200);
  const explicit = (await staff.get(base).expect(200)).body;
  expect(explicit.totals).toEqual(before.totals);
  expect(explicit.links.find((link: { recordId: string }) => link.recordId === 'my-entry').inherited).toBeUndefined();
  await staff.delete(base + '/links/workLogEntries/my-entry').set(web).expect(200);
  await staff.delete(base + '/links/tasks/mine').set(web).expect(200);
  expect((await staff.get(base)).body.links).toEqual([]);
  expect((await admin.get(base)).body.totals.linked).toBe(1);
  expect((await staff.get(api + '/records/tasks/mine')).body.available[0].id).toBe(focus.id);
  await send(admin, 'users', driver.id).expect(400);
});

it('resolves each editorial destination, protects read-only links, and permits historical work within its own date window', async () => {
  const { db, app } = server;
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const viewer = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
  db.writeRow('users', viewer.id, { ...viewer.d, role: 'VIEWER', customRoleId: undefined, customPermissions: ['news.view', '!news.create', '!news.edit_any', '!news.edit_own', '!tasks.view'] }, viewer.p, null);
  const reader = await loginAgent(app, viewer.d.email);
  const item = (await admin.post(api).set(web).send(draft).expect(201)).body;
  const base = api + '/' + item.id;
  const records = [
    ['news', 'focus-news', { title: 'خبر', status: 'DRAFT', authorId: 'other' }, '/news/focus-news'],
    ['productionCards', 'focus-card', { title: 'تكليف', kind: 'OTHER', status: 'OPEN', steps: [] }, '/cards/focus-card'],
    ['programs', 'focus-program', { name: 'برنامج', status: 'ACTIVE' }, '/programs/focus-program'],
    ['episodes', 'focus-episode', { title: 'حلقة', status: 'READY', programId: 'focus-program' }, '/episodes/focus-episode'],
    ['bulletins', 'focus-bulletin', { title: 'نشرة', status: 'DONE' }, '/bulletins/focus-bulletin'],
    ['bulletinStories', 'focus-story', { slug: 'قصة', status: 'APPROVED', bulletinId: 'focus-bulletin' }, '/bulletins/focus-bulletin?story=focus-story'],
  ] as const;
  for (const [kind, id, data] of records) {
    db.writeRow(kind, id, { ...data, id }, 0, null);
    await admin.post(base + '/links').set(web).send({ kind, recordId: id }).expect(200);
  }
  const detail = (await admin.get(base).expect(200)).body;
  expect(detail.links.map((link: { path: string }) => link.path)).toEqual(records.map(row => row[3]));
  expect(detail.totals).toEqual({ linked: 6, approved: 1, completed: 1, overdue: 0 });
  expect((await reader.get(api + '/records/news/focus-news').expect(200)).body).toMatchObject({
    canChange: false, available: [], linked: [{ id: item.id, canUnlink: false }],
  });
  await reader.delete(base + '/links/news/focus-news').set(web).expect(403);
  await reader.post(base + '/links').set(web).send({ kind: 'news', recordId: 'focus-news' }).expect(403);
  const old = (await admin.post(api).set(web).send({ ...draft, startsOn: '2020-01-01', endsOn: '2020-01-31' }).expect(201)).body;
  const entry = { id: 'historical-entry', workDate: '2020-01-15', employeeId: viewer.id, departmentId: 'newsroom', stationId: 'gaza',
    source: { kind: 'news', id: 'focus-news' }, status: 'recorded', templateSnapshot: { title: 'إنجاز', fields: [] } };
  db.writeRow('workLogEntries', entry.id, entry, 0, null);
  const target = api + '/records/workLogEntries/' + entry.id;
  expect((await admin.get(target)).body.available).toContainEqual(expect.objectContaining({ id: old.id }));
  await admin.post(api + '/' + old.id + '/links').set(web).send({ kind: 'workLogEntries', recordId: entry.id }).expect(200);
  await reader.get(target).expect(404);
  db.writeRow('workLogEntries', 'out-of-window', { ...entry, id: 'out-of-window', workDate: '2019-12-31' }, 0, null);
  expect((await admin.get(base)).body.links.map((link: { recordId: string }) => link.recordId)).not.toContain('out-of-window');
  await admin.post(api + '/' + old.id + '/links').set(web).send({ kind: 'workLogEntries', recordId: 'out-of-window' }).expect(409);
});

it('shares normalized categories without duplicates and preserves archived classifications on existing links', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const employee = await loginAgent(server.app, 'reporter@akhbar.tv');
  const categories = api + '/categories';
  await employee.post(categories).set(web).send({ name: 'إغاثة ميدانية' }).expect(403);
  const item = (await admin.post(categories).set(web).send({ name: 'إغاثة ميدانية' }).expect(201)).body;
  await admin.post(categories).set(web).send({ name: 'اغاثه-ميدانيه' }).expect(409);
  const focus = (await admin.post(api).set(web).send({ ...draft, categoryId: item.id }).expect(201)).body;
  expect(focus.category).toMatchObject({ id: item.id, name: 'إغاثة ميدانية' });
  await admin.post(api).set(web).send({ ...draft, categoryId: 'unknown' }).expect(422);
  const renamed = (await admin.patch(categories + '/' + item.id).set(web).send({ revision: 1, name: 'متابعة الإغاثة' }).expect(200)).body;
  await admin.patch(categories + '/' + item.id).set(web).send({ revision: 1, archived: true }).expect(409);
  const archived = (await admin.patch(categories + '/' + item.id).set(web).send({ revision: renamed.revision, archived: true }).expect(200)).body;
  await admin.post(api).set(web).send({ ...draft, categoryId: item.id }).expect(422);
  const persisted = (await admin.get(api + '/' + focus.id).expect(200)).body.focus;
  expect(persisted.category).toMatchObject({ id: item.id, name: 'متابعة الإغاثة', archived: true });
  await admin.patch(api + '/' + focus.id).set(web).send({ revision: focus.revision, categoryId: item.id, title: 'العنوان المعدّل' }).expect(200);
  await admin.patch(categories + '/' + item.id).set(web).send({ revision: archived.revision, archived: false }).expect(200);
});


it('scopes category management and limits topic progress to authorized branches and records', async () => {
  const { db, app } = server;
  const lead = db.listCollection('users').find(row => row.d.email === 'journalist@akhbar.tv')!;
  const worker = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d,
    stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] }],
    departments: [{ id: 'reports', name: 'التقارير', headUserId: lead.id, stationIds: ['gaza'] },
      { id: 'beirut-editors', name: 'تحرير بيروت', stationIds: ['beirut'] }],
  }, settings.p, null);
  db.writeRow('users', lead.id, { ...lead.d, departmentId: 'reports', stationId: 'gaza' }, lead.p, null);
  db.writeRow('users', worker.id, { ...worker.d, departmentId: 'beirut-editors', stationId: 'beirut' }, worker.p, null);
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const head = await loginAgent(app, lead.d.email);
  const staff = await loginAgent(app, worker.d.email);
  const local = { stationIds: ['gaza'], departmentIds: ['reports'] };
  const other = { stationIds: ['beirut'], departmentIds: ['beirut-editors'] };
  const categories = api + '/categories';
  await head.post(categories).set(web).send({ name: 'تصنيف محلي' }).expect(403);
  await head.post(categories).set(web).send({ ...other, name: 'تصنيف محلي' }).expect(403);
  const category = (await head.post(categories).set(web).send({ ...local, name: 'تصنيف محلي' }).expect(201)).body;
  const headList = (await head.get(api).expect(200)).body;
  expect(headList).toMatchObject({ canManageCategories: true });
  expect(headList.categories).toContainEqual(expect.objectContaining({ id: category.id, canManage: true }));
  expect(headList.categories).toContainEqual(expect.objectContaining({ id: 'field', canManage: false }));
  expect((await staff.get(api).expect(200)).body.categories).not.toContainEqual(expect.objectContaining({ id: category.id }));
  await head.patch(categories + '/field').set(web).send({ revision: 1, archived: true }).expect(403);
  await admin.post(api).set(web).send({ ...draft, ...other, categoryId: category.id }).expect(422);
  const parent = (await admin.post(api).set(web).send({ ...draft, title: 'موضوع عام' }).expect(201)).body;
  const child = (await head.post(api).set(web).send({ ...draft, ...local, title: 'فرع غزة',
    categoryId: category.id, parentId: parent.id }).expect(201)).body;
  const otherChild = (await admin.post(api).set(web).send({ ...draft, ...other, title: 'فرع بيروت', parentId: parent.id }).expect(201)).body;
  await admin.post(api).set(web).send({ ...draft, ...local, startsOn: '2019-01-01', parentId: parent.id }).expect(422);
  await admin.post(api).set(web).send({ ...draft, ...local, parentId: child.id }).expect(422);
  await admin.patch(api + '/' + parent.id).set(web).send({ parentId: child.id, revision: parent.revision }).expect(422);
  await admin.patch(api + '/' + parent.id).set(web).send({ state: 'CLOSED', revision: parent.revision }).expect(422);
  await admin.patch(categories + '/' + category.id).set(web).send({ ...other, revision: category.revision }).expect(422);
  db.writeRow('tasks', 'topic-duplicated-task', { id: 'topic-duplicated-task', title: 'مهمة تغطية',
    status: 'COMPLETED', stationId: 'gaza', departmentId: 'reports', assigneeId: lead.id }, 0, null);
  for (const id of [parent.id, child.id]) {
    await admin.post(api + '/' + id + '/links').set(web).send({ recordId: 'topic-duplicated-task', kind: 'tasks' }).expect(200);
  }
  expect((await admin.get(api + '/' + parent.id).expect(200)).body.topic).toMatchObject({
    children: [expect.objectContaining({ id: otherChild.id }), expect.objectContaining({ id: child.id })],
    totals: { linked: 1, completed: 1 },
  });
  expect((await staff.get(api + '/' + parent.id).expect(200)).body.topic.children)
    .toEqual([expect.objectContaining({ id: otherChild.id })]);
  await staff.get(api + '/' + child.id).expect(404);
  expect((await head.get(api + '/' + child.id).expect(200)).body.topic.parent.id).toBe(parent.id);
});

it('reports unique visible records across overlapping work focuses, with date, station and category filters', async () => {
  const { db, app } = server;
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const staff = await loginAgent(app, 'reporter@akhbar.tv');
  const managerRow = db.listCollection('users').find(row => row.d.email === 'editor@akhbar.tv')!;
  db.writeRow('users', managerRow.id, { ...managerRow.d, role: 'STATION_MANAGER', stationId: 'gaza' }, managerRow.p, null);
  const manager = await loginAgent(app, managerRow.d.email);
  const category = (await admin.post(api + '/categories').set(web).send({ name: 'تغطية التقرير' }).expect(201)).body;
  const root = (await admin.post(api).set(web).send({ ...draft, title: 'التغطية الميدانية', categoryId: category.id }).expect(201)).body;
  const child = (await admin.post(api).set(web).send({ ...draft, title: 'فريق التصوير', parentId: root.id }).expect(201)).body;
  const hidden = (await admin.post(api).set(web).send({ ...draft, title: 'فرع آخر', stationIds: ['beirut'] }).expect(201)).body;
  const today = new Date().toISOString();
  const addTask = async (recordId: string, stationId: string, ids: string[], date = today) => {
    db.writeRow('tasks', recordId, { id: recordId, title: recordId, stationId, assigneeId: managerRow.id, status: 'COMPLETED', createdAt: date }, 0, null);
    for (const id of ids) await admin.post(api + '/' + id + '/links').set(web).send({ kind: 'tasks', recordId }).expect(200);
  };
  await addTask('focus-report-overlap', 'gaza', [root.id, child.id]);
  await addTask('focus-report-old', 'gaza', [root.id], '2021-01-01');
  await addTask('focus-report-separate', 'beirut', [hidden.id]);
  db.writeRow('workLogEntries', 'focus-report-entry', {
    id: 'focus-report-entry', workDate: today.slice(0, 10), employeeId: managerRow.id, stationId: 'gaza', departmentId: 'newsroom',
    status: 'approved', workFocusIds: [root.id], source: { kind: 'task', id: 'focus-report-overlap' }, templateSnapshot: { title: 'إنجاز', fields: [] },
  }, 0, null);

  await request(app).get(api + '/report').expect(401);
  await staff.get(api + '/report').expect(403);
  await admin.get(api + '/report?days=900').expect(400);
  const all = (await admin.get(api + '/report?days=30').expect(200)).body;
  expect(all.canExportWorkLog).toBe(true);
  expect((await admin.get(api + '/' + root.id).expect(200)).body.canExportWorkLog).toBe(true);
  expect(all.totals).toMatchObject({ focuses: 3, used: 3, linked: 3, completed: 3, approved: 1 });
  expect(all.rows.find((item: { id: string }) => item.id === root.id)).toMatchObject({ linked: 2, completed: 2 });
  expect(all.rows.find((item: { id: string }) => item.id === child.id)).toMatchObject({ parentTitle: root.title, linked: 2 });
  const filtered = (await admin.get(api + '/report').query({ station: 'gaza', category: category.id, kind: 'tasks', query: 'التغطيه' }).expect(200)).body;
  expect(filtered.totals).toMatchObject({ focuses: 1, used: 1, linked: 1, completed: 1 });
  expect(filtered.byKind).toEqual([{ id: 'tasks', count: 1 }]);
  const stationReport = (await manager.get(api + '/report').expect(200)).body;
  expect(stationReport.rows.map((item: { id: string }) => item.id)).not.toContain(hidden.id);
  expect(stationReport.byStation.map((item: { id: string }) => item.id)).not.toContain('beirut');
  await manager.get(api + '/report?station=beirut').expect(403);
  const supervisor = db.getRow('users', managerRow.id)!;
  db.writeRow('users', supervisor.id, { ...supervisor.d, customPermissions: ['!workLog.export'] }, supervisor.p, null);
  const limited = (await manager.get(api + '/report').expect(200)).body;
  expect(limited.canExportWorkLog).toBe(false);
  expect(limited.byKind).toContainEqual({ id: 'workLogEntries', count: 1 });
  const detail = (await manager.get(api + '/' + root.id).expect(200)).body;
  expect(detail.canExportWorkLog).toBe(false);
  expect(detail.links.some((link: { kind: string }) => link.kind === 'workLogEntries')).toBe(true);
});
