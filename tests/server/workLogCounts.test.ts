import { expect, it } from 'vitest';
import JSZip from 'jszip';
import { createTestServer, loginAgent } from '../helpers';
import { stationWall } from '../../src/shared/stationTime';
import { addDaysIso, stationTimeZone } from '../../src/shared/dates';

it('counts a confirmed task and its linked same-day manual record once without hiding either row', async () => {
  const server = await createTestServer();
  try {
    const { db, app } = server;
    const employee = db.getRow('users', 'usr-3')!;
    const admin = db.listCollection('users').find(row => ['ADMIN', 'SUPER_ADMIN'].includes(row.d.role))!;
    const at = new Date().toISOString();
    const day = stationWall(Date.parse(at), stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC').date;
    const dept = 'editorial';
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, departments: [{ id: dept, name: 'التحرير', stationIds: ['gaza'] }] }, settings.p, null);
    db.writeRow('users', employee.id, { ...employee.d, departmentId: dept, stationId: 'gaza', isActive: true }, employee.p, null);
    const taskId = 'duplicate-confirmed-task';
    db.writeRow('tasks', taskId, {
      id: taskId, title: 'تسليم مؤكد', status: 'COMPLETED', assigneeId: employee.id, departmentId: dept,
      completedAt: at, createdById: admin.id,
    }, 0, null);
    const insert = (id: string, workDate: string, status: string, source?: { kind: string; id: string }, title = id, createdAt = at) => db.writeRow('workLogEntries', id, {
      id, employeeId: employee.id, departmentId: dept, stationId: 'gaza', workDate, createdAt, status, source,
      templateId: 'daily', templateSnapshot: { title, fields: [] }, values: {},
    }, 0, employee.id);
    insert('confirmed-link', day, 'pending', { kind: 'task', id: taskId }, 'تسليم مؤكد - نسخة يدوية');
    insert('pending-link', day, 'pending', { kind: 'task', id: taskId });
    insert('independent', day, 'approved', undefined, 'independent', new Date(Date.parse(at) - 4 * 60_000).toISOString());
    insert('cross-date-link', addDaysIso(day, -1), 'approved', { kind: 'task', id: taskId });

    const staff = await loginAgent(app, employee.d.email);
    const supervisor = await loginAgent(app, admin.d.email);
    const api = '/api/v1/work-log';
    const filters = { from: day, to: day };
    const trueSource = { kind: 'task', id: taskId };
    const before = db.getRow('workLogEntries', 'confirmed-link')!;
    const completionBefore = db.getRow('tasks', taskId)!;
    expect((await staff.get(api + '/mine').query(filters).expect(200)).body.totals)
      .toMatchObject({ total: 4, counted: 2, pending: 2, approved: 1 });
    const review = api + '/entries/confirmed-link/review';
    await staff.post(review).set('X-NRCS-Client', 'web').send({ status: 'approved' }).expect(404);
    await supervisor.post(review).set('X-NRCS-Client', 'web').send({ status: 'approved' }).expect(200);
    await supervisor.post(review).set('X-NRCS-Client', 'web').send({ status: 'approved' }).expect(409);
    const after = db.getRow('workLogEntries', 'confirmed-link')!;
    expect(after.d).toMatchObject({ status: 'approved', source: trueSource, employeeId: employee.id,
      stationId: before.d.stationId, departmentId: before.d.departmentId, workDate: before.d.workDate });
    expect(after.v).toBe(before.v + 1);
    expect(db.getRow('tasks', taskId)).toEqual(completionBefore);
    const mine = (await staff.get(api + '/mine').query({ from: day, to: day }).expect(200)).body;
    expect(mine.items.map((item: { id: string }) => item.id).sort()).toEqual([
      'confirmed-link', 'independent', 'pending-link', 'task:' + taskId,
    ]);
    expect(mine.totals).toMatchObject({ total: 4, counted: 2, recorded: 1, pending: 1, approved: 2 });
    const report = (await supervisor.get(api).query({ from: day, to: day, employeeId: employee.id }).expect(200)).body;
    expect(report.report.totals).toMatchObject({ total: 4, counted: 2 });
    expect(report.report.days[0]).toMatchObject({ id: day, counted: 2 });
    const xlsx = await supervisor.post(api + '/report/excel').set('X-NRCS-Client', 'web')
      .send({ filters: { from: day, to: day, employeeId: employee.id }, columns: ['title', 'station', 'source', 'status'] })
      .buffer(true).parse((response, callback) => {
        const buffers: Buffer[] = [];
        response.on('data', (chunk: Buffer) => buffers.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(buffers)));
      }).expect(200);
    const workbook = await JSZip.loadAsync(xlsx.body);
    const summary = await workbook.file('xl/worksheets/sheet1.xml')!.async('string');
    const detail = await workbook.file('xl/worksheets/sheet2.xml')!.async('string');
    expect(summary).toMatch(/الإنجازات المحتسبة<\/t><\/is><\/c><c [^>]*><v>2<\/v>/u);
    expect(summary).toMatch(/إجمالي السجلات المطابقة<\/t><\/is><\/c><c [^>]*><v>4<\/v>/u);
    expect(detail).toContain('تسليم مؤكد - نسخة يدوية');
    const automaticRow = detail.match(/<row r="(\d+)">.*?<\/row>/gu)?.find(row => row.includes('>تسليم مؤكد</t>'));
    const automaticRowNumber = automaticRow?.match(/<row r="(\d+)">/u)?.[1];
    expect(automaticRowNumber).toBeDefined();
    expect(automaticRow).not.toContain('r="B' + automaticRowNumber + '"');
    expect(db.getRow('tasks', taskId)?.d.stationId).toBeUndefined();

    const dateRange = (await staff.get(api + '/mine').query({ from: addDaysIso(day, -1), to: day }).expect(200)).body;
    expect(dateRange.totals).toMatchObject({ total: 5, counted: 3 });
    const manual = (await staff.get(api + '/mine').query({ source: 'manual', from: day, to: day }).expect(200)).body;
    expect(manual.totals).toMatchObject({ total: 3, counted: 2 });
    expect(db.listCollection('workLogEntries').map(row => row.d.status).sort()).toEqual(['approved', 'approved', 'approved', 'pending']);
    insert('another-confirmed-session', day, 'recorded', { kind: 'task', id: taskId }, 'عملي المستقل', new Date(Date.parse(at) - 4 * 60_000).toISOString());
    const ambiguous = (await staff.get(api + '/mine').query({ from: day, to: day }).expect(200)).body;
    expect(ambiguous.totals).toMatchObject({ total: 5, counted: 4 });
    expect(ambiguous.items.map((item: { id: string }) => item.id)).toContain('another-confirmed-session');
    const clock = stationWall(Date.parse(at), stationTimeZone(settings.d.defaultTimezone) ?? 'UTC').clock.slice(0, 5);
    for (const display of [{ q: 'تسليم مؤكد' }, { timeFrom: clock, timeTo: clock }]) {
      const filters = { from: day, to: day, ...display };
      const individual = (await staff.get(api + '/mine').query(filters).expect(200)).body;
      const managed = (await supervisor.get(api).query({ ...filters, employeeId: employee.id }).expect(200)).body;
      expect(individual.totals.counted, JSON.stringify(display)).toBe(2);
      expect(managed.report.totals.counted, JSON.stringify(display)).toBe(2);
      const download = await supervisor.post(api + '/report/excel').set('X-NRCS-Client', 'web')
        .send({ filters: { ...filters, employeeId: employee.id } })
        .buffer(true).parse((response, callback) => {
          const buffers: Buffer[] = [];
          response.on('data', (chunk: Buffer) => buffers.push(chunk));
          response.on('end', () => callback(null, Buffer.concat(buffers)));
        }).expect(200);
      const downloadedSummary = await (await JSZip.loadAsync(download.body)).file('xl/worksheets/sheet1.xml')!.async('string');
      expect(downloadedSummary).toMatch(/الإنجازات المحتسبة<\/t><\/is><\/c><c [^>]*><v>2<\/v>/u);
    }
  } finally { server.close(); }
});

it('keeps two genuinely separate automatic deliveries linked to a photography form on the same day', async () => {
  const server = await createTestServer();
  try {
    const { db, app } = server;
    const employee = db.getRow('users', 'usr-3')!;
    const dept = 'editorial';
    const at = new Date().toISOString();
    const earlier = new Date(Date.parse(at) - 60_000).toISOString();
    const day = stationWall(Date.parse(at), stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC').date;
    db.writeRow('users', employee.id, { ...employee.d, departmentId: dept, stationId: 'gaza', isActive: true }, employee.p, null);
    const source = { kind: 'task', id: 'repeated-photos' };
    for (const [id, stamp] of [['repeat-one', earlier], ['repeat-two', at]]) {
      db.writeRow('workLogCompletions', id, { id, title: id, employeeId: employee.id, completedAt: stamp, workDate: day,
        departmentId: dept, stationId: 'gaza', source }, 0, employee.id);
    }
    db.writeRow('workLogEntries', 'photo-form', { id: 'photo-form', employeeId: employee.id, departmentId: dept,
      stationId: 'gaza', workDate: day, createdAt: at, status: 'approved', source,
      templateId: 'photography', templateSnapshot: { title: 'صورة أخرى محتملة', profile: 'photography', fields: [] },
      values: { shootingStatus: 'مكتمل جزئيًا' } }, 0, employee.id);
    const staff = await loginAgent(app, employee.d.email);
    const mine = (await staff.get('/api/v1/work-log/mine').query({ from: day, to: day }).expect(200)).body;
    expect(mine.items.map((item: { id: string }) => item.id).sort()).toEqual(['photo-form', 'repeat-one', 'repeat-two']);
    expect(mine.totals).toMatchObject({ total: 3, counted: 3, recorded: 2, approved: 1 });
    const summary = await staff.get('/api/v1/work-log/mine').query({ from: day, to: day, totalsOnly: '1' }).expect(200);
    expect(summary.body).toEqual({ totals: mine.totals });
    expect(summary.headers['cache-control']).toContain('no-store');
    expect(db.listCollection('workLogCompletions')).toHaveLength(2);
  } finally { server.close(); }
});

it('keeps the historical photo representative unless display filters would hide both records', async () => {
  const server = await createTestServer();
  try {
    const { db, app } = server;
    const employee = db.getRow('users', 'usr-3')!;
    const manager = db.listCollection('users').find(row => ['ADMIN', 'SUPER_ADMIN'].includes(row.d.role))!;
    const at = new Date().toISOString();
    const day = stationWall(Date.parse(at), stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone) ?? 'UTC').date;
    const identity = { employeeId: employee.id, departmentId: 'editorial', stationId: 'gaza', workDate: day };
    const source = { kind: 'task', id: 'single-photo-delivery' };
    db.writeRow('workLogCompletions', 'single-photo-auto', { ...identity, id: 'single-photo-auto',
      title: 'مخرج التصوير الأصلي', completedAt: at, source }, 0, employee.id);
    db.writeRow('workLogEntries', 'single-photo-manual', { ...identity, id: 'single-photo-manual', createdAt: at, status: 'approved', source,
      templateId: 'photography', templateSnapshot: { title: 'التوصيف اليدوي فقط', profile: 'photography', fields: [] },
      values: { shootingStatus: 'مكتمل' } }, 0, employee.id);
    const staff = await loginAgent(app, employee.d.email);
    const supervisor = await loginAgent(app, manager.d.email);
    const dayFilters = { from: day, to: day };
    const personal = (await staff.get('/api/v1/work-log/mine').query(dayFilters).expect(200)).body;
    expect(personal.items.map((entry: { id: string }) => entry.id)).toEqual(['single-photo-manual']);
    const displayed = (await staff.get('/api/v1/work-log/mine').query({ ...dayFilters, q: 'مخرج التصوير' }).expect(200)).body;
    expect(displayed.items.map((entry: { id: string }) => entry.id)).toEqual(['single-photo-auto']);
    const reports = (await supervisor.get('/api/v1/work-log').query({ ...dayFilters, employeeId: employee.id, q: 'مخرج التصوير' }).expect(200)).body;
    expect(reports.report.totals.counted).toBe(1);
  } finally { server.close(); }
});

it('rechecks work-log report and Excel authority after another client revokes the signed-in station manager', async () => {
  const server = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  try {
    const { app, db } = server;
    const supervisor = db.getRow('users', 'usr-2')!;
    const ownEmployee = db.getRow('users', 'usr-3')!;
    const foreignEmployee = db.getRow('users', 'usr-4')!;
    const departmentId = 'report-scope-editorial';
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, departments: [
      { id: departmentId, name: 'التحرير التجريبي', stationIds: ['gaza', 'beirut'] },
    ] }, settings.p, null);
    db.writeRow('users', supervisor.id, { ...supervisor.d, role: 'STATION_MANAGER', roles: ['STATION_MANAGER'],
      customRoleId: undefined, customPermissions: [], deniedPermissions: [], managedStationIds: ['gaza'],
      stationId: 'gaza', departmentId }, supervisor.p, null);
    const at = new Date().toISOString();
    const day = stationWall(Date.parse(at), stationTimeZone(settings.d.defaultTimezone) || 'UTC').date;
    const scope = [
      { employee: ownEmployee, stationId: 'gaza', id: 'local-report-row', title: 'إنجاز تجريبي من غزة' },
      { employee: foreignEmployee, stationId: 'beirut', id: 'foreign-report-row', title: 'إنجاز تجريبي خاص من بيروت' },
    ] as const;
    for (const { employee, stationId, id, title } of scope) {
      db.writeRow('users', employee.id, { ...employee.d, departmentId, stationId }, employee.p, null);
      db.writeRow('workLogEntries', id, { id, employeeId: employee.id, departmentId, stationId, workDate: day,
        createdAt: at, status: 'approved', title, templateId: 'daily', templateSnapshot: { title, fields: [] }, values: {} }, 0, employee.id);
    }
    const before = db.listCollection('workLogEntries');
    const [manager, admin] = await Promise.all([loginAgent(app, supervisor.d.email), loginAgent(app, 'admin@akhbar.tv')]);
    const api = '/api/v1/work-log';
    const headers = { 'X-NRCS-Client': 'web' };
    const filters = { departmentId, from: day, to: day };
    const preRevocation = (await manager.get(api).query(filters).expect(200)).body;
    expect(preRevocation.canReport).toBe(true);
    expect(preRevocation.report.totals.counted).toBe(1);
    expect(preRevocation.entries.map((row: { id: string }) => row.id)).toEqual([scope[0].id]);
    expect(preRevocation.reportEmployees.map((employee: { employeeId: string }) => employee.employeeId)).not.toContain(foreignEmployee.id);
    const crossStation = { ...filters, stationId: 'beirut', employeeId: foreignEmployee.id };
    const filtered = (await manager.get(api).query({ ...crossStation, includeRows: '0' }).expect(200)).body;
    expect(filtered.report.totals.total).toBe(0);
    expect(JSON.stringify(filtered)).not.toContain(scope[1].title);
    const book = async (agent: typeof manager, selected: typeof filters) => {
      const response = await agent.post(api + '/report/excel').set(headers).send({ filters: selected, columns: ['title', 'station'] })
        .buffer(true).parse((incoming, callback) => {
          const buffers: Buffer[] = [];
          incoming.on('data', (chunk: Buffer) => buffers.push(chunk));
          incoming.on('end', () => callback(null, Buffer.concat(buffers)));
        }).expect(200);
      const zip = await JSZip.loadAsync(response.body);
      return Promise.all([1, 2].map(i => zip.file('xl/worksheets/sheet' + i + '.xml')!.async('string')));
    };
    const [, permittedDetail] = await book(manager, filters);
    expect(permittedDetail).toContain(scope[0].title);
    expect(permittedDetail).not.toContain(scope[1].title);
    const foreignWorkbook = await book(manager, crossStation);
    expect(foreignWorkbook.join('')).not.toContain(scope[1].title);
    expect(foreignWorkbook.join('')).not.toContain(foreignEmployee.d.fullName);
    expect(foreignWorkbook[0]).toMatch(/إجمالي السجلات المطابقة<\/t><\/is><\/c><c [^>]*><v>0<\/v>/u);
    const [, adminDetail] = await book(admin, crossStation);
    expect(adminDetail).toContain(scope[1].title);

    const profile = db.getRow('users', supervisor.id)!;
    const changed = await admin.post('/api/v1/data/sync').set(headers).send({ ops: [{
      c: 'users', id: supervisor.id, op: 'upsert', baseV: profile.v,
      d: { ...profile.d, role: 'JOURNALIST', roles: ['JOURNALIST'], customPermissions: [], managedStationIds: [] },
    }] }).expect(200);
    expect(changed.body.results[0], changed.text).toMatchObject({ ok: true });
    const after = (await manager.get(api).query(filters).expect(200)).body;
    expect(after).toMatchObject({ canReport: false, entries: [], reportEmployees: [], report: { totals: { total: 0 } } });
    expect(JSON.stringify(after)).not.toContain(scope[0].title);
    await manager.post(api + '/report/excel').set(headers).send({ filters }).expect(403);
    expect(db.listCollection('workLogEntries')).toEqual(before);
  } finally { server.close(); }
});
