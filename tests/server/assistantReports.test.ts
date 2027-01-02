import { expect, it, vi } from 'vitest';
import { assistantReportQuery, localReportRequest } from '../../src/shared/assistantReportQuery';
import { answerMadarAssistant } from '../../src/server/assistantRead';
import { buildAuthContext } from '../../src/server/auth';
import { SyncService } from '../../src/server/sync';
import { createTestServer, loginAgent } from '../helpers';

const now = Date.parse('2026-12-07T22:15:00Z'); // Tuesday, 8 December in Beirut.
const week = { from: '2026-12-05', to: '2026-12-11' };
const personal = 'ما إنجازاتي هذا الأسبوع؟';
const team = 'ما إنجازات الفريق هذا الأسبوع؟';

async function fixture() {
  const server = await createTestServer({ WORKSPACE_ASSISTANT_ENABLED: 'true' });
  const { db, app } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...settings.d, defaultTimezone: 'Asia/Beirut',
    stations: [{ id: 'lb', name: 'بيروت' }, { id: 'tr', name: 'إسطنبول' }, { id: 'ps', name: 'غزة' }],
    departments: [{ id: 'desk', name: 'التحرير' }, { id: 'hr', name: 'المتابعة' }],
  }, settings.p, null);
  const manager = db.getRow('users', 'usr-3')!;
  const permissions = ['reports.view_admin', 'users.view', 'tasks.view', 'workLog.view', 'workload.view_all'];
  const update = (customPermissions = permissions) => db.writeRow('users', manager.id, { ...manager.d,
    stationId: 'lb', departmentId: 'hr', role: 'EDITOR', customRoleId: undefined, customPermissions,
  }, manager.p, null);
  update();
  const grant = (enabled: boolean) => db.setMeta('management.oversight.v1.' + manager.id, JSON.stringify({
    supervisor: manager.id, observerDepartment: 'hr', stations: ['lb', 'tr'], departments: ['desk'],
    sources: ['workLog'], covered: ['workLog'], enabled, version: 1, exportable: false, annotate: false,
  }));
  grant(true);
  const agent = await loginAgent(app, manager.d.email);
  const sync = new SyncService(db, server.dir);
  const ask = (question: string, id = manager.id) => answerMadarAssistant(db, sync,
    buildAuthContext(db, db.getRow('users', id)!.d, ''), { question }, now);
  const entry = (id: string, employeeId: string, stationId: string, extra = {}) => db.writeRow('workLogEntries', id, {
    id, stationId, departmentId: 'desk', employeeId, employeeName: 'private-name', status: 'approved',
    workDate: '2026-12-08', createdAt: '2026-12-07T22:05:00Z', templateId: 'test',
    templateSnapshot: { id: 'test', title: 'تحرير', fields: [] }, values: { private: 'private-value' }, ...extra,
  }, 1, null);
  entry('mine', manager.id, 'lb', { departmentId: 'hr', source: { kind: 'task', id: 'linked' } });
  db.writeRow('tasks', 'linked', { id: 'linked', title: 'private-task', assigneeId: manager.id, stationId: 'lb',
    departmentId: 'hr', status: 'COMPLETED', completedAt: '2026-12-07T22:06:00Z' }, 1, null);
  entry('pending', manager.id, 'lb', { departmentId: 'hr', status: 'pending' });
  entry('saturday', manager.id, 'lb', { departmentId: 'hr', workDate: week.from });
  entry('last-week', manager.id, 'lb', { departmentId: 'hr', workDate: '2026-12-04' });
  entry('deleted', manager.id, 'lb', { deletedAt: '2026-12-08T00:00:00Z' });
  entry('employee', 'usr-5', 'lb');
  entry('review', 'usr-5', 'tr', { status: 'pending' });
  entry('hidden', 'usr-5', 'ps');
  entry('unknown', 'usr-5', '');
  return { ...server, agent, ask, grant, update, manager };
}

it('uses the same station week, provenance and deduplication as my work log, without private content', async () => {
  const s = await fixture();
  try {
    const expected = (await s.agent.get('/api/v1/work-log/mine').query(week).expect(200)).body.totals;
    expect(expected).toMatchObject({ counted: 2, pending: 1, total: 4 });
    const answer = s.ask(personal);
    for (const question of ['كم أنجزت هذا الأسبوع؟', 'كم عدد إنجازاتي خلال الأسبوع الحالي؟', 'ماذا أنجزت هذا الأسبوع؟',
      'لو سمحت، شو أنجزت هالأسبوع؟', 'ممكن توريني إنجازاتي هالأسبوع؟', 'كم إنجاز سجلت هذا الأسبوع؟']) {
      expect(s.ask(question)).toEqual(answer);
    }
    expect(answer).toMatchObject({ kind: 'assistant-report', state: 'complete', totals: expected,
      records: [{id:'mine'}, {id:'saturday'}],
      days: [{date:'2026-12-05', counted:1}, {date:'2026-12-08', counted:1}],
      source: { ...week, zone: 'Asia/Beirut', path: '/work-log' } });
    expect(JSON.stringify(answer)).not.toMatch(/private-|hidden|usr-5/);
    expect(s.ask('إنجازاتي اليوم')).toMatchObject({ totals: { counted: 1, pending: 1 } });
    expect(s.ask('إنجازاتي أمس')).toMatchObject({ state: 'empty', totals: { counted: 0 } });
    expect(s.ask('شو أنجزت مبارح؟')).toEqual(s.ask('إنجازاتي أمس'));
    expect(s.ask('ورّيني إنجازاتي الأسبوع اللي فات')).toEqual(s.ask('إنجازاتي الأسبوع الماضي'));
    expect(s.ask('إنجازاتي الأسبوع الماضي')).toMatchObject({ totals: { counted: 1 } });
    expect(s.ask(personal, 'usr-5')).toMatchObject({ totals: { counted: 3, pending: 1 } });
    s.update(['!tasks.view']);
    expect(s.ask(personal)).toMatchObject({ kind: 'unavailable' });
  } finally { await s.close(); }
});

it('matches delegated report totals, rejects forbidden filters and rechecks the grant and database on each request', async () => {
  const s = await fixture();
  try {
    const expected = (await s.agent.get('/api/v1/work-log').query({ ...week, includeRows: '0' }).expect(200)).body.report.totals;
    expect(expected).toMatchObject({ counted: 1, pending: 1, total: 2 });
    expect(s.ask(team)).toMatchObject({ kind: 'assistant-report', totals: expected, records:[{id:'employee'}], source: { path: '/work-log-reports' } });
    expect(s.ask('إنجازات محطة بيروت هذا الأسبوع')).toMatchObject({ totals: { counted: 1, pending: 0 } });
    expect(s.ask('إنجازات قسم التحرير في محطة اسطنبول هذا الأسبوع')).toMatchObject({ totals: { counted: 0, pending: 1 } });
    expect(s.ask('كم عدد إنجازات فريقي هذا الأسبوع في محطة بيروت؟')).toMatchObject({ totals: { counted: 1, pending: 0 } });
    expect(s.ask('شو أنجز الفريق هالأسبوع في محطة بيروت؟')).toEqual(s.ask('إنجازات محطة بيروت هذا الأسبوع'));
    expect(s.ask('شو أنجز الفريق هالأسبوع في محطة غزة؟')).toMatchObject({kind:'unavailable'});
    for (const text of ['شو أنجزت هالأسبوع في قسم مجهول؟','وريني إنجازاتي أول مبارح',
      'كم مناوبة عندي هالشهر في محطة غزة؟','شو أنجز الفريق هالأسبوع باستثناء قسم التحرير؟']) {
      expect(localReportRequest(text),text).toBe(true);
      expect(assistantReportQuery(text),text).toBeUndefined();
    }
    for (const text of ['شو رأيك في إنجاز الفريق؟','كيف أكتب خبرًا عن إنجازاتي هذا الأسبوع؟']) {
      expect(localReportRequest(text),text).toBe(false);
    }
    for (const name of ['محطة غزة', 'قسم المتابعة', 'محطة غير موجودة']) {
      expect(s.ask('إنجازات ' + name + ' اليوم')).toMatchObject({ kind: 'unavailable' });
    }
    const post = (db = s.db.dbId, actor = s.manager.id) => s.agent.post('/api/v1/workspace-assistant')
      .set('X-NRCS-Client', 'web').set('X-NRCS-Assistant-Actor', actor).set('X-NRCS-Assistant-Database', db).send({ question: team });
    await post('other').expect(409);
    await post(s.db.dbId, 'usr-5').expect(409);
    await post().expect(200);
    const guide = async () => (await s.agent.post('/api/v1/workspace-assistant')
      .set('X-NRCS-Client','web').set('X-NRCS-Assistant-Actor',s.manager.id).set('X-NRCS-Assistant-Database',s.db.dbId)
      .send({question:'دليل هذه الشاشة',screen:'work-log-reports'}).expect(200)).body.data;
    expect(await guide()).toMatchObject({kind:'guide-results', matches:[{path:'/guide/screen-work-log'}]});
    expect(s.ask('وين إعدادات سجل العمل؟')).toEqual({kind:'guide-no-results'});
    s.grant(false);
    expect(await guide()).toEqual({kind:'guide-no-results'});
    const denied = await post().expect(403);
    expect(denied.text).not.toMatch(/counted|private|desk|بيروت/);
    expect(s.ask(personal)).toMatchObject({ totals: { counted: 2 } });
    s.grant(true);
    s.update(['!workLog.view', 'tasks.view', 'reports.view_admin', 'workload.view_all']);
    await post().expect(403);
  } finally { await s.close(); }
});

it('does not represent a truncated scan as an exact or empty result', async () => {
  const s = await fixture();
  try {
    s.db.writeRow('workLogCompletions', 'broken', {id:'broken', employeeId:'usr-5', completedAt:'?'}, 1, null);
    expect(s.ask(personal, 'usr-5')).toMatchObject({state:'partial'});
    expect(s.ask(personal)).toMatchObject({state:'complete'});
    const read = s.db.listCollectionPageAfter.bind(s.db);
    vi.spyOn(s.db, 'listCollectionPageAfter').mockImplementation((collection, cursor, size, scope) => {
      expect(size).toBeLessThanOrEqual(401);
      return collection === 'workLogEntries' ? Array(size).fill(s.db.getRow('workLogEntries', 'mine')) :
        read(collection, cursor, size, scope);
    });
    const partial = s.ask(personal);
    expect(partial).toMatchObject({ kind: 'assistant-report', state: 'partial' });
    expect(partial).not.toHaveProperty('totals');
    expect(partial).not.toHaveProperty('days');
  } finally { await s.close(); }
});

it('projects only the authorized availability and management metrics, keeping unknown measurements separate', async () => {
  const s = await fixture();
  try {
    const admin = await loginAgent(s.app, 'admin@akhbar.tv');
    const ask = async (question: string) => (await admin.post('/api/v1/workspace-assistant')
      .set('X-NRCS-Client', 'web').set('X-NRCS-Assistant-Actor', 'usr-1').set('X-NRCS-Assistant-Database', s.db.dbId)
      .send({ question }).expect(200)).body.data;
    const availability = await ask('توفر الموظفين الآن');
    const {counts} = (await admin.get('/api/v1/reports/availability').expect(200)).body.data;
    expect(availability.metrics.map((m: {value: number}) => m.value)).toEqual(
      [counts.team, counts.recent, counts.current, counts.onLeave, counts.upcoming]);
    expect(availability.source.path).toBe('/reports/availability');
    for (const [source, title] of [['tasks','المهام والتكليفات'], ['roster','الدوام'], ['production','الإنتاج الإعلامي'],
      ['graphics','تشغيل العاجل والجرافيك'], ['usage','نشاط المستخدمين']]) {
      const summary = await ask('تقرير ' + title + ' هذا الأسبوع');
      const {from, to, asOf} = summary.source;
      const canonical = await admin.post('/api/v1/reports/management/query').set('X-NRCS-Client', 'web').send({
        source, from, to, asOf, stations: [], employeeStations: [], employee: '', department: '', unit: '',
        group: 'actor', metric: '', compare: false, page: 1,
      }).expect(200);
      const values = (items: {id: string; value: number | null}[]) => items.map(m => [m.id, m.value]);
      expect(values(summary.metrics)).toEqual(values(canonical.body.data.metrics));
      expect(summary).not.toHaveProperty('rows');
      if (source === 'graphics') {
        expect(summary.metrics).toContainEqual(expect.objectContaining({id:'observed', value:null}));
        expect(summary.source.note).toContain('لا يثبت');
      }
    }
    s.update(['!reports.view_admin', '!reports.export', 'workload.view_all']);
    expect(s.ask('توفر الموظفين الآن')).toMatchObject({kind:'unavailable'});
    expect(s.ask('تقرير المهام والتكليفات اليوم')).toMatchObject({kind:'unavailable'});
    await s.agent.post('/api/v1/workspace-assistant').set('X-NRCS-Client', 'web')
      .set('X-NRCS-Assistant-Actor', s.manager.id).set('X-NRCS-Assistant-Database', s.db.dbId)
      .send({question:'تقرير استخدام الوحدات هذا الأسبوع'}).expect(403);
  } finally { await s.close(); }
});

it('counts only readable inventory on local air dates or creation days, without guessing missing dates', async () => {
  const s = await fixture();
  try {
    const count = (question: string) => s.ask(question, 'usr-1');
    for (const [id, date] of [['first','2026-12-01'], ['last','2026-12-31'], ['earlier','2026-11-30'], ['later','2027-01-01']]) {
      s.db.writeRow('bulletins', id, { id, date, stationId:'lb', title:'private-bulletin', createdAt:'2025-01-01T00:00:00Z' }, 1, null);
    }
    const bulletins = count('كم عدد النشرات هذا الشهر؟');
    expect(bulletins).toMatchObject({kind:'assistant-report', state:'complete', source:{from:'2026-12-01',to:'2026-12-31'},
      metrics:[{id:'total',value:2}], days:[{date:'2026-12-01',counted:1},{date:'2026-12-31',counted:1}]});
    s.db.writeRow('bulletins', 'outside', {id:'outside', date:'2026-12-10', stationId:'tr', title:'private-other'}, 1, null);
    expect(count('عدد النشرات هذا الشهر في محطة بيروت')).toMatchObject({source:{scope:expect.stringContaining('بيروت')},metrics:[{value:2}]});
    expect(count('عدد النشرات في محطة إسطنبول هذا الشهر')).toMatchObject({metrics:[{value:1}]});
    const admin = s.db.getRow('users','usr-1')!;
    s.db.writeRow('users',admin.id,{...admin.d,stationScopeIds:['lb']},admin.p,null);
    expect(count('عدد النشرات في محطة إسطنبول هذا الشهر')).toMatchObject({kind:'unavailable'});
    s.db.writeRow('users',admin.id,admin.d,admin.p,null);
    for (const [id, createdAt] of [['before','2026-12-07T21:59:59Z'], ['after','2026-12-07T22:00:00Z'], ['next','2026-12-08T22:00:00Z']]) {
      s.db.writeRow('requests', id, { id, createdAt, requesterId:'usr-1', stationId:'lb', departmentId:'desk', title:'private-request' }, 1, null);
    }
    const requests = count('كم عدد طلبات الأقسام اليوم؟');
    expect(requests).toMatchObject({state:'complete', source:{from:'2026-12-08', to:'2026-12-08'},metrics:[{value:1}]});
    expect(JSON.stringify([requests,bulletins])).not.toContain('private-');
    s.db.writeRow('requests', 'broken-date', {id:'broken-date', requesterId:'usr-1', stationId:'lb', departmentId:'desk'}, 1, null);
    const partial = count('عدد طلبات الأقسام اليوم');
    expect(partial).toMatchObject({state:'partial'});
    expect(partial).not.toHaveProperty('metrics');
    expect(count('عدد طلبات الأقسام')).toMatchObject({state:'complete'});
    expect(count('عدد النشرات هذا الشهر في محطة غير معروفة')).not.toHaveProperty('metrics');
  } finally { await s.close(); }
});

it('matches only my projected shifts and my overlapping leave requests without personal details', async () => {
  const s = await fixture();
  try {
    const key = (id:string) => 'roster:leave:v1:' + Buffer.from(id).toString('base64url');
    const row = {userId:s.manager.id, from:'2026-12-04', to:'2026-12-05', status:'APPROVED', userName:'private-name',
      type:'SICK', reason:'private-reason', createdAt:'2026-12-01T00:00:00Z', stationId:'lb', departmentId:'hr'};
    s.db.setMeta(key(s.manager.id), JSON.stringify([{...row,id:'one'},
      {...row,id:'two',status:'PENDING',from:'2026-12-08',to:'2026-12-08',start:'11:00',end:'13:00'},
      {...row,id:'prior',to:'2026-12-04'}]));
    s.db.setMeta(key('usr-5'),JSON.stringify([{...row,id:'other',userId:'usr-5'}]));
    const canonical = (await s.agent.get('/api/v1/roster-leaves').query(week).expect(200)).body.rows;
    expect(canonical).toHaveLength(2);
    const leaves = s.ask('كم عدد طلبات إجازاتي هذا الأسبوع؟');
    expect(leaves).toMatchObject({state:'complete', source:{...week,path:'/my-roster'},
      metrics:[{id:'total',value:canonical.length},{id:'approved',value:1},{id:'pending',value:1}]});
    expect(JSON.stringify(leaves)).not.toMatch(/private-|SICK|usr-|decisionNote/);
    for (const id of [s.manager.id,'usr-5']) {
      s.db.writeRow('roster','shift-'+id,{id:'shift-'+id,stationId:'lb',departmentId:'hr',date:'2026-12-08',shift:'MORNING',userId:id},1,null);
    }
    const shifts = (await s.agent.get('/api/v1/my-roster').query(week).expect(200)).body.shifts;
    expect(shifts).toHaveLength(1);
    expect(s.ask('كم عدد مناوباتي هذا الأسبوع؟')).toMatchObject({state:'complete',metrics:[{id:'shifts',value:shifts.length}]});
    expect(s.ask('كم مناوبة عندي هالأسبوع؟')).toEqual(s.ask('كم عدد مناوباتي هذا الأسبوع؟'));
    expect(s.ask('عدد إجازاتي اليوم في محطة غزة')).not.toHaveProperty('metrics');
    const settings = s.db.getRow('settings', 'singleton')!;
    s.db.writeRow('settings', settings.id, {...settings.d, moduleAccess:{planning:{mode:'disabled'}}}, settings.p, null);
    expect(s.ask('عدد إجازاتي اليوم')).toMatchObject({kind:'unavailable'});
    expect(s.ask('عدد مناوباتي اليوم')).toMatchObject({kind:'unavailable'});
  } finally { await s.close(); }
});

it('uses current membership for personal projects and bounded visible catalogues without exposing private media', async () => {
  const s = await fixture();
  try {
    const admin = await loginAgent(s.app, 'admin@akhbar.tv');
    s.update(['projects.view', 'tasks.view']);
    const project = (await admin.post('/api/v1/work-projects').set('X-NRCS-Client', 'web').send({
      name: 'private-project', goal: 'تجربة', stationId: 'lb', ownerId: 'usr-1', memberIds: [s.manager.id],
      status: 'ACTIVE', type: 'GENERAL', startsOn: '2026-01-01', endsOn: '2027-01-01',
    }).expect(201)).body;
    expect(s.ask('كم عدد مشاريعي؟')).toMatchObject({ state:'complete', metrics:[{value:1}, {value:1}] });
    await admin.patch('/api/v1/work-projects/' + project.id).set('X-NRCS-Client', 'web')
      .send({ revision:project.revision, memberIds:[] }).expect(200);
    expect(s.ask('عدد مشاريعي')).toMatchObject({ state:'empty' });
    for (const topic of ['طلبات الأقسام', 'البرامج', 'الحلقات', 'النشرات', 'ملفات المكتبة']) {
      expect(s.ask('كم عدد ' + topic + '؟', 'usr-1')).toMatchObject({kind:'assistant-report', metrics:[{id:'total'}]});
    }
    const count = () => s.ask('عدد ملفات المكتبة', 'usr-1');
    const initial = count();
    s.db.writeRow('media', 'private-media', { id:'private-media', stationId:'lb', privateMessageMedia:true }, 1, null);
    expect(count()).toEqual(initial);
    s.update(['!projects.view', '!media.view']);
    expect(s.ask('عدد مشاريعي')).toMatchObject({kind:'unavailable'});
    expect(s.ask('عدد ملفات المكتبة')).toMatchObject({kind:'unavailable'});
  } finally { await s.close(); }
});
