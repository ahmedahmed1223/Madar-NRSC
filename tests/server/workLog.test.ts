import express from 'express';
import { expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { NewsroomDatabase } from '../../src/server/db';
import { createTestServer, loginAgent } from '../helpers';
import { stationWall } from '../../src/shared/stationTime';
import { departmentsOf } from '../../src/shared/departments';
import { stationTimeZone } from '../../src/shared/dates';

it('keeps ten original field snapshots when choices change and a duration is introduced', async () => {
  const server = await createTestServer();
  try {
    const employee = server.db.getRow('users', 'usr-3')!;
    server.db.writeRow('users', employee.id, { ...employee.d, departmentId: 'montage', stationId: 'gaza' }, employee.p, null);
    const staff = await loginAgent(server.app, employee.d.email);
    const manager = await loginAgent(server.app, 'admin@akhbar.tv');
    const headers = { 'X-NRCS-Client': 'web' };
    const api = '/api/v1/work-log';
    const configure = (fields: object[]) => manager.put(api + '/configuration').set(headers).send({
      departmentId: 'montage', graceDays: 2, templates: [{ id: 'edit', title: 'مونتاج', reviewRequired: false, fields }],
    }).expect(200);
    const choice = { id: 'type', label: 'التصنيف السابق', kind: 'choice', options: ['تقرير', 'مقابلة'] };
    await configure([choice]);
    const workDate = stationWall(Date.now(), stationTimeZone(server.db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC').date;
    for (const id of ['same-0', 'same-1']) server.db.writeRow('media', id, {
      id, title: 'تقرير مشترك', ownerId: employee.id, uploadedById: employee.id, stationId: 'gaza',
      mediaType: 'VIDEO', fileName: id + '.mp4',
    }, 0, employee.id);
    const entries = Array.from({ length: 10 }, (_, i) => ({ templateId: 'edit', values: { type: 'تقرير' },
      ...(i < 2 && { source: { kind: 'media', id: 'same-' + i } }) }));
    await staff.post(api + '/entries').set(headers).send({ workDate, entries }).expect(201);
    await staff.post(api + '/entries').set(headers).send({ workDate, entries: [entries[0]] }).expect(409);
    await configure([{ ...choice, label: 'التصنيف الجديد', options: ['اتصال', 'موجز'] },
      { id: 'start', label: 'بداية', kind: 'time' }, { id: 'end', label: 'نهاية', kind: 'time' },
      { id: 'duration', label: 'المدة', kind: 'duration', durationFrom: 'start', durationTo: 'end' }]);
    const result = (await staff.get(api).expect(200)).body;
    expect(result.configuration.templates[0].fields).toHaveLength(4);
    expect(result.entries).toHaveLength(10);
    for (const entry of result.entries) {
      expect(entry.templateSnapshot.fields).toMatchObject([choice]);
      expect(entry.values).toEqual({ type: 'تقرير' });
    }
  } finally { server.close(); }
});

it('saves a department batch, protects its records, and reports reviewed custom fields', async () => {
  const server = await createTestServer();
  try {
    const employee = server.db.getRow('users', 'usr-3')!;
    server.db.writeRow('users', employee.id, { ...employee.d, departmentId: 'montage', stationId: 'gaza' }, employee.p, null);
    const admin = server.db.listCollection('users').find(row => ['ADMIN', 'SUPER_ADMIN'].includes(row.d.role))!;
    const staff = await loginAgent(server.app, employee.d.email);
    const manager = await loginAgent(server.app, admin.d.email);
    const headers = { 'X-NRCS-Client': 'web' };
    const api = '/api/v1/work-log';
    const form = { id: 'edit', title: 'مونتاج', reviewRequired: false,
      fields: [{ id: 'minutes', label: 'الدقائق', kind: 'number', required: true },
        { id: 'managerNote', label: 'ملاحظة المراجع', kind: 'text', managerOnly: true }] };
    const setup = { departmentId: 'montage', graceDays: 2, requireApproval: true, templates: [form] };
    await staff.put(api + '/configuration').set(headers).send(setup).expect(403);
    await manager.put(api + '/configuration').set(headers).send(setup).expect(200);
    const date = stationWall(Date.now(), stationTimeZone(server.db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC').date;
    await staff.post(api + '/entries').set(headers).send({
      workDate: date, entries: [{ templateId: 'edit', values: { minutes: 3 } }, { templateId: 'edit', values: {} }],
    }).expect(400);
    expect(server.db.listCollection('workLogEntries')).toHaveLength(0);
    const submitted = await staff.post(api + '/entries').set(headers).send({
      workDate: date, entries: [{ templateId: 'edit', values: { minutes: 3 } }, { templateId: 'edit', values: { minutes: 5 } }],
    }).expect(201);
    expect(submitted.body.pendingCount).toBe(2);
    expect(server.db.listCollection('notifications').map(row => row.d).filter(item => item.userId === admin.id &&
      item.title === 'إنجازات بانتظار اعتماد القسم')).toHaveLength(1);
    const own = (await staff.get(api).expect(200)).body;
    expect(own.entries).toHaveLength(2);
    expect(own.reportEmployees).toEqual([]);
    expect(own.manageable).toEqual([]);
    expect(own.entries.every((entry: { status: string }) => entry.status === 'pending')).toBe(true);
    const reviewPath = api + '/entries/' + own.entries[0].id + '/review';
    await staff.post(reviewPath).set(headers).send({ status: 'approved' }).expect(404);
    await manager.post(reviewPath).set(headers).send({ status: 'approved' }).expect(200);
    const managerData = (await manager.get(api + '?departmentId=montage').expect(200)).body;
    expect(managerData.reportDepartments).toEqual(expect.arrayContaining([expect.objectContaining({ departmentId: 'montage' })]));
    expect(managerData.reportEmployees).toEqual(expect.arrayContaining([expect.objectContaining({ employeeId: employee.id })]));
    const { report } = managerData;
    expect(report.totals).toMatchObject({ approved: 1, pending: 1, counted: 1 });
    expect(report.customFields[0].numeric.sum).toBe(own.entries[0].values.minutes);
    const noMatches = (await manager.get(api).query({ departmentId: 'montage', q: 'بلا نتيجة' }).expect(200)).body;
    expect(noMatches.report.totals.total).toBe(0);
    const reportClock = stationWall(Date.parse(own.entries[0].createdAt), stationTimeZone(server.db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC').clock.slice(0, 5);
    const filtered = (await manager.get(api).query({ q: 'مونتاج', timeFrom: reportClock, timeTo: reportClock }).expect(200)).body;
    expect(filtered.report.totals.approved).toBe(1);
    const returnPath = api + '/entries/' + own.entries[1].id + '/review';
    await manager.post(returnPath).set(headers).send({ status: 'returned' }).expect(400);
    await manager.post(returnPath).set(headers).send({ status: 'returned', note: 'يرجى إرفاق المصدر',
      values: { managerNote: 'تقييم خاص بمحضر المراجعة' } }).expect(200);
    await manager.post(returnPath).set(headers).send({ status: 'returned', note: 'تكرار' }).expect(409);
    const employeeAlerts = server.db.listCollection('notifications').map(row => row.d).filter(item =>
      item.userId === employee.id && item.linkUrl === '/work-log');
    expect(employeeAlerts).toHaveLength(2);
    expect(employeeAlerts).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'اعتُمد إنجازك', senderId: admin.id }),
      expect.objectContaining({ title: 'أُعيد إنجازك للتعديل', message: expect.stringContaining('يرجى إرفاق المصدر') }),
    ]));
    const bootstrap = (await staff.get('/api/v1/data').expect(200)).body;
    expect(bootstrap.collections.workLogEntries ?? []).toEqual([]);
    const beforeResubmit = server.db.getRow('workLogEntries', own.entries[1].id)!;
    await staff.patch(api + '/entries/' + beforeResubmit.id).set(headers)
      .send({ version: beforeResubmit.v, values: { minutes: 19 } }).expect(200);
    const amended = server.db.getRow('workLogEntries', beforeResubmit.id)!;
    expect(amended.d).toMatchObject({ status: 'pending', values: { minutes: 19, managerNote: 'تقييم خاص بمحضر المراجعة' } });
    const visible = (await staff.get(api).expect(200)).body.entries.find((entry: { id: string }) => entry.id === amended.id);
    expect(visible.values).not.toHaveProperty('managerNote');
  } finally {
    server.close();
  }
});

it('reports only the signed-in employee and filters by date and completion source', async () => {
  const server = await createTestServer();
  try {
    const employee = server.db.getRow('users', 'usr-3')!;
    const admin = server.db.listCollection('users').find(row => ['ADMIN', 'SUPER_ADMIN'].includes(row.d.role))!;
    const staff = await loginAgent(server.app, employee.d.email);
    const manager = await loginAgent(server.app, admin.d.email);
    const manualDate = '2026-11-30';
    server.db.writeRow('workLogEntries', 'own-form', {
      id: 'own-form', employeeId: employee.id, workDate: manualDate, status: 'pending',
      departmentId: 'editorial', templateId: 'manual', templateSnapshot: { title: 'عمل يدوي' },
    }, 0, employee.id);
    for (const [recordId, userId] of [['own-cg', employee.id], ['other-cg', admin.id]]) {
      server.db.writeRow('workLogCompletions', recordId, {
        id: recordId, employeeId: userId, title: 'إعداد الموجز', completedAt: '2026-11-30T12:00:00Z',
        departmentId: 'editorial', source: { kind: 'cgBulletin', id: 'remote-cg' },
      }, 0, userId);
    }
    const api = '/api/v1/work-log/mine';
    const report = (await staff.get(api + '?employeeId=' + admin.id).expect(200)).body;
    expect(report.items.map((item: { id: string }) => item.id).sort()).toEqual(['own-cg', 'own-form']);
    expect(report.totals).toMatchObject({ total: 2, counted: 1, pending: 1 });
    const manual = (await staff.get(api + '?source=manual').expect(200)).body;
    expect(manual.items.map((item: { id: string }) => item.id)).toEqual(['own-form']);
    const cg = (await staff.get(api + '?source=cg&from=2026-11-30&to=2026-11-30').expect(200)).body;
    expect(cg.items.map((item: { id: string }) => item.id)).toEqual(['own-cg']);
    const empty = (await staff.get(api + '?from=2026-12-01').expect(200)).body;
    expect(empty.items).toEqual([]);
    const managementRoleReport = (await manager.get(api + '?employeeId=' + employee.id).expect(200)).body;
    expect(managementRoleReport.items.map((item: { id: string }) => item.id)).toEqual(['other-cg']);
    await staff.get(api + '?from=2026-12-01&to=2026-11-30').expect(400);
    const searched = (await staff.get(api).query({ q: 'اعداد الموجز' }).expect(200)).body;
    expect(searched.items.map((item: { id: string }) => item.id)).toEqual(['own-cg']);
    const timeZone = stationTimeZone(server.db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC';
    const cgClock = stationWall(Date.parse('2026-11-30T12:00:00Z'), timeZone).clock.slice(0, 5);
    const filteredTime = (await staff.get(api).query({ timeFrom: cgClock, timeTo: cgClock }).expect(200)).body;
    expect(filteredTime.items.map((item: { id: string }) => item.id)).toEqual(['own-cg']);
    await staff.get(api).query({ timeFrom: '26:90' }).expect(400);
    await staff.get(api).query({ timeFrom: '18:00', timeTo: '08:00' }).expect(400);
    const oldest = server.db.getRow('workLogEntries', 'own-form')!;
    server.db.writeRow('workLogEntries', oldest.id, { ...oldest.d, workDate: '2026-11-29' }, oldest.p, employee.id);
    const sorted = (await staff.get(api).query({ sort: 'oldest' }).expect(200)).body;
    expect(sorted.items.map((item: { id: string }) => item.id)).toEqual(['own-form', 'own-cg']);
  } finally {
    server.close();
  }
});

it('records for a scoped recipient using their template and preserves recorder identity', async () => {
  const server = await createTestServer();
  try {
    const settings = server.db.getRow('settings', 'singleton')!;
    const head = server.db.getRow('users', 'usr-3')!;
    const employee = server.db.getRow('users', 'usr-4')!;
    const admin = server.db.listCollection('users').find(row => ['ADMIN', 'SUPER_ADMIN'].includes(row.d.role))!;
    const departments = [
      { id: 'head-desk', name: 'رئاسة القسم' },
      { id: 'montage-gaza', name: 'المونتاج', headUserId: head.id, stationIds: ['gaza'] },
      { id: 'outside', name: 'التحرير', stationIds: ['beirut'] },
    ];
    server.db.writeRow('settings', 'singleton', { ...settings.d, departments, moduleAccess: {
      news: { mode: 'selected', userIds: [head.id] },
      media: { mode: 'selected', userIds: [head.id] },
    } }, settings.p, null);
    server.db.writeRow('users', head.id, { ...head.d, departmentId: 'head-desk', stationId: 'gaza' }, head.p, null);
    server.db.writeRow('users', employee.id, { ...employee.d, fullName: 'أحمد المونتير', departmentId: 'montage-gaza', stationId: 'gaza' }, employee.p, null);
    server.db.writeRow('users', 'inactive-recipient', { ...employee.d, id: 'inactive-recipient', isActive: false,
      fullName: 'أحمد غير نشط', departmentId: 'montage-gaza', stationId: 'gaza' }, employee.p, null);
    server.db.writeRow('users', 'foreign-recipient', { ...employee.d, id: 'foreign-recipient',
      fullName: 'أحمد خارج القسم', departmentId: 'outside', stationId: 'beirut' }, employee.p, null);
    const manager = await loginAgent(server.app, head.d.email);
    const staff = await loginAgent(server.app, employee.d.email);
    const administrator = await loginAgent(server.app, admin.d.email);
    const api = '/api/v1/work-log';
    const headers = { 'X-NRCS-Client': 'web' };
    const form = { id: 'montage-form', title: 'مونتاج', reviewRequired: true,
      fields: [{ id: 'minutes', label: 'الدقائق', kind: 'number', required: true },
        { id: 'evidence', label: 'المرفق', kind: 'attachment' },
        { id: 'linkedNews', label: 'خبر الإنجاز', kind: 'reference', referenceKind: 'news' }] };
    const configuration = { departmentId: 'montage-gaza', graceDays: 0, templates: [form] };
    await administrator.put(api + '/configuration').set(headers).send(configuration).expect(200);
    const lookup = (agent: typeof manager, recipient: string) => agent.get(api + '/recipients/' + recipient);
    const list = await manager.get(api + '/recipients?q=احمد').expect(200);
    expect(list.body.rows).toEqual([
      { id: employee.id, name: 'أحمد المونتير', departmentName: 'المونتاج', stationName: 'غزة' },
    ]);
    expect((await manager.get(api).expect(200)).body.canRecordForOthers).toBe(true);
    expect((await staff.get(api).expect(200)).body.canRecordForOthers).toBe(false);
    expect((await staff.get(api + '/recipients').expect(200)).body.rows).toEqual([]);
    expect((await lookup(manager, employee.id).expect(200)).body.configuration).toEqual(configuration);
    for (const hiddenId of [head.id, 'foreign-recipient', 'inactive-recipient', 'missing-recipient']) await lookup(manager, hiddenId).expect(404);
    await lookup(staff, head.id).expect(404);
    const timeZone = stationTimeZone(settings.d.defaultTimezone) || 'UTC';
    const workDate = stationWall(Date.now(), timeZone).date;
    const payload = { employeeId: employee.id, workDate, entries: [{ templateId: form.id, values: { minutes: 12 } }] };
    await manager.post(api + '/entries').set(headers).send({ ...payload, employeeId: 'foreign-recipient' }).expect(404);
    await staff.post(api + '/entries').set(headers).send({ ...payload, employeeId: head.id }).expect(404);
    await manager.post(api + '/entries').set(headers).send({ ...payload, workDate: '1900-01-01' }).expect(400);
    server.db.writeRow('news', 'head-news', { id: 'head-news', title: 'خبر الرئيس' }, 0, head.id);
    server.db.writeRow('media', 'head-media', { id: 'head-media', title: 'مرفق الرئيس' }, 0, head.id);
    expect((await manager.get(api + '/sources?kind=news').expect(200)).body.rows).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'head-news' })]));
    expect((await manager.get(api + '/sources?kind=media').expect(200)).body.rows).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'head-media' })]));
    expect((await manager.get(api + '/sources').query({ kind: 'news', employeeId: employee.id }).expect(200)).body.rows).toEqual([]);
    await manager.get(api + '/sources').query({ kind: 'news', employeeId: 'foreign-recipient' }).expect(404);
    await manager.post(api + '/entries').set(headers).send({ ...payload, entries: [
      { templateId: form.id, values: { minutes: 12, linkedNews: 'head-news' } },
    ] }).expect(403);
    await manager.post(api + '/entries').set(headers).send({ ...payload, entries: [
      { ...payload.entries[0], source: { kind: 'news', id: 'head-news' } },
    ] }).expect(403);
    await manager.post(api + '/entries').set(headers).send({ ...payload, entries: [
      { templateId: form.id, values: { minutes: 12, evidence: 'head-media' } },
    ] }).expect(403);
    expect(server.db.listCollection('workLogEntries')).toHaveLength(0);
    await manager.post(api + '/entries').set(headers).send(payload).expect(201);
    const entries = (await staff.get(api).expect(200)).body.entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ employeeId: employee.id, employeeName: 'أحمد المونتير', own: true,
      recordedById: head.id, recordedByName: head.d.fullName, departmentId: 'montage-gaza', stationId: 'gaza', status: 'pending' });
    await staff.post(api + '/entries/' + entries[0].id + '/review').set(headers).send({ status: 'approved' }).expect(404);
    await manager.post(api + '/entries/' + entries[0].id + '/review').set(headers).send({ status: 'approved' }).expect(200);
    expect(server.db.getRow('workLogEntries', entries[0].id)?.d.reviewedBy).toBe(head.id);
    const notices = server.db.listCollection('notifications').map(row => row.d);
    expect(notices.filter(item => item.linkUrl === '/work-log-reports/' + entries[0].id).map(item => item.userId)).toEqual([head.id]);
    expect(notices.filter(item => item.linkUrl === '/work-log' && item.userId === employee.id)).toHaveLength(2);

    const stored = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', 'singleton', { ...stored.d, moduleAccess: { tasks: {
      mode: 'everyone', scopes: [{ stationId: 'gaza', mode: 'disabled' }],
    } } }, stored.p, null);
    await lookup(manager, employee.id).expect(403);
    await lookup(administrator, employee.id).expect(404);
    await administrator.post(api + '/entries').set(headers).send(payload).expect(404);

    const legacyId = 'work-log-without-station';
    const approved = server.db.getRow('workLogEntries', entries[0].id)!;
    server.db.writeRow('workLogEntries', legacyId, { ...approved.d, id: legacyId, stationId: undefined, status: 'pending' }, 0, null);
    server.db.writeRow('users', head.id, { ...head.d, departmentId: 'head-desk', stationId: 'beirut' }, head.p, null);
    server.db.writeRow('users', employee.id, { ...employee.d, departmentId: 'montage-gaza', stationId: undefined }, employee.p, null);
    await manager.post(api + '/entries/' + legacyId + '/review').set(headers).send({ status: 'approved' }).expect(404);
    await staff.post(api + '/entries').set(headers).send({ workDate: payload.workDate, entries: payload.entries }).expect(403);
  } finally {
    server.close();
  }
});

it('validates reusable fields and stores only authorized reference snapshots with normalized tags', async () => {
  const server = await createTestServer();
  const { db, app } = server;
  try {
    const employee = db.getRow('users', 'usr-3')!;
    const originalPermissions = employee.d.customPermissions ?? [];
    db.writeRow('users', employee.id, {
      ...employee.d, departmentId: 'montage',
      customPermissions: [...originalPermissions, 'guests.view', 'programs.view'],
    }, employee.p, null);
    const staff = await loginAgent(app, employee.d.email);
    const manager = await loginAgent(app, 'admin@akhbar.tv');
    const api = '/api/v1/work-log';
    const headers = { 'X-NRCS-Client': 'web' };
    const guests = { id: 'guest', label: 'الضيف', kind: 'reference', referenceKind: 'guest', required: true };
    const programs = { id: 'program', label: 'البرنامج', kind: 'reference', referenceKind: 'program', required: true };
    const tags = { id: 'tags', label: 'الوسوم', kind: 'tags', required: true };
    const notes = { id: 'notes', label: 'ملاحظات مفصلة', kind: 'longText' };
    const form = { id: 'new-kind-form', title: 'تقرير المونتاج', reviewRequired: false,
      fields: [guests, programs, tags, notes, { id: 'short', label: 'تعليق مختصر', kind: 'text' }] };
    const config = { departmentId: 'montage', graceDays: 2, templates: [form], fieldPresets: [guests, tags] };
    const configure = (data: object) => manager.put(api + '/configuration').set(headers).send(data);
    await configure({ ...config, fieldPresets: [guests, guests] }).expect(400);
    await configure({ ...config, fieldPresets: [{ ...guests, referenceKind: undefined }] }).expect(400);
    await configure(config).expect(200);
    expect((await staff.get(api).expect(200)).body.configuration).toMatchObject(config);
    const guest = { id: 'guest-snapshot', fullName: 'أحمد الاختبار', email: 'hidden@example.com', phone: '1234', notes: 'سر خاص' };
    const program = { id: 'program-snapshot', title: 'برنامج الاختبار', synopsis: 'ملخص خاص' };
    db.writeRow('guests', guest.id, guest, 0, null);
    db.writeRow('programs', program.id, program, 0, null);
    db.writeRow('guests', 'guest-deleted', { ...guest, id: 'guest-deleted', deletedAt: new Date().toISOString() }, 0, null);
    expect((await staff.get(api + '/sources').query({ kind: 'guest', q: 'احمد الاختبار' }).expect(200)).body.rows).toEqual([
      { id: guest.id, title: guest.fullName },
    ]);
    expect((await staff.get(api + '/sources').query({ kind: 'program', q: 'برنامج الاختبار' }).expect(200)).body.rows).toEqual([
      { id: program.id, title: program.title, path: '/programs/' + program.id },
    ]);
    const workDate = stationWall(Date.now(), stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC').date;
    const longText = 'تفاصيلٌ موثقة. '.repeat(380);
    const values = { guest: guest.id, program: program.id, tags: [' تحرير ', 'تحرير', ' إخراج ', ' '], notes: longText };
    const save = (patch: Record<string, unknown>) => staff.post(api + '/entries').set(headers).send({
      workDate, entries: [{ templateId: form.id, values: { ...values, ...patch }, referenceLabels: { guest: 'اسم مزور' } }],
    });
    await save({ guest: 'guest-deleted' }).expect(403);
    await save({ guest: 'invalid id' }).expect(400);
    await save({ notes: 'س'.repeat(16_001) }).expect(400);
    await save({ short: 'س'.repeat(4_001) }).expect(400);
    await save({ short: ' '.repeat(4_001) }).expect(400);
    await save({ tags: Array.from({ length: 21 }, (_, index) => 'وسم ' + index) }).expect(400);
    await save({ tags: [' '] }).expect(400);
    await save({ tags: ['س'.repeat(81)] }).expect(400);
    expect(db.listCollection('workLogEntries')).toHaveLength(0);
    await save({}).expect(201);
    const recorded = db.listCollection('workLogEntries')[0].d;
    expect(recorded.values).toEqual({ ...values, tags: ['تحرير', 'إخراج'] });
    expect(recorded.referenceLabels).toEqual({ guest: guest.fullName, program: program.title });
    const initial = (await manager.get(api).expect(200)).body;
    expect(initial.report.customFields.find((field: { fieldId: string }) => field.fieldId === 'tags').breakdown).toEqual([
      { value: 'تحرير', count: 1 }, { value: 'إخراج', count: 1 },
    ]);
    expect(initial.report.customFields.find((field: { fieldId: string }) => field.fieldId === 'guest').breakdown).toEqual([
      { value: guest.fullName, count: 1 },
    ]);

    const now = db.getRow('users', employee.id)!;
    db.writeRow('users', employee.id, { ...now.d, customPermissions: ['!guests.view', '!guests.manage', 'programs.view'] }, now.p, null);
    const restricted = (await staff.get(api).expect(200)).body.entries[0];
    expect(restricted.values.guest).toBeUndefined();
    expect(restricted.referenceLabels).toEqual({ program: program.title });
    const hiddenSearch = (await staff.get(api + '/mine').query({ q: guest.fullName }).expect(200)).body;
    expect(hiddenSearch.items).toEqual([]);
    db.deleteRow('guests', guest.id, null);
    expect((await staff.get(api).expect(200)).body.entries[0].referenceLabels.guest).toBe(guest.fullName);
    const historical = (await manager.get(api).query({ q: guest.fullName }).expect(200)).body;
    expect(historical.entries[0].values.guest).toBeUndefined();
    expect(historical.report.totals.total).toBe(0);
  } finally {
    server.close();
  }
});


it('credits photography work once, validates delivery and scopes crew, equipment and review data', async () => {
  const server = await createTestServer();
  try {
    const { db, app } = server;
    const settings = db.getRow('settings', 'singleton')!;
    const employee = db.getRow('users', 'usr-3')!;
    const teammate = db.getRow('users', 'usr-4')!;
    const manager = db.listCollection('users').find(row => ['ADMIN', 'SUPER_ADMIN'].includes(row.d.role))!;
    const departments = [
      { id: 'camera-gaza', name: 'الإنتاج الميداني', stationIds: ['gaza'], workLogType: 'photography', headUserId: manager.id },
      { id: 'camera-istanbul', name: 'التصوير', stationIds: ['istanbul'] },
    ];
    db.writeRow('settings', 'singleton', { ...settings.d, departments }, settings.p, null);
    for (const member of [employee, teammate]) {
      db.writeRow('users', member.id, { ...member.d, departmentId: 'camera-gaza', stationId: 'gaza', isActive: true }, member.p, null);
    }
    db.writeRow('users', 'outside-camera', { ...teammate.d, id: 'outside-camera', fullName: 'طاقم آخر',
      stationId: 'istanbul', departmentId: 'camera-istanbul' }, 0, null);
    const now = new Date().toISOString();
    const workDate = stationWall(Date.parse(now), stationTimeZone(settings.d.defaultTimezone) || 'UTC').date;
    db.writeRow('tasks', 'photo-job', { id: 'photo-job', title: 'تصوير تقرير', description: 'تصوير لقاء قصير',
      priority: 'HIGH', status: 'COMPLETED', assigneeId: employee.id, departmentId: 'camera-gaza', stationId: 'gaza',
      createdById: manager.id, completedAt: now, updatedAt: now }, 0, null);
    for (const [asset, stationId] of [['camera-local', 'gaza'], ['camera-outside', 'istanbul']]) {
      db.writeRow('resources', asset, { id: asset, name: asset, kind: 'CAMERA', isActive: true, stationId }, 0, null);
    }
    const staff = await loginAgent(app, employee.d.email);
    const review = await loginAgent(app, manager.d.email);
    const headers = { 'X-NRCS-Client': 'web' };
    const api = '/api/v1/work-log';
    const initial = (await staff.get(api).expect(200)).body;
    const form = initial.configuration.templates[0];
    expect(form.profile).toBe('photography');
    await review.put(api + '/configuration').set(headers).send(initial.configuration).expect(200);
    const crew = (await staff.get(api + '/sources').query({ kind: 'employee' }).expect(200)).body;
    expect(crew.rows.map((row: { id: string }) => row.id)).toEqual([teammate.id]);
    const resources = (await review.get(api + '/sources').query({ kind: 'resource', context: 'photography', employeeId: employee.id }).expect(200)).body;
    expect(resources.rows.map((row: { id: string }) => row.id)).toContain('camera-local');
    expect(resources.rows.map((row: { id: string }) => row.id)).not.toContain('camera-outside');
    const departmentsResponse = (await staff.get(api + '/sources').query({ kind: 'department' }).expect(200)).body;
    expect(departmentsResponse.rows).toEqual([{ id: 'camera-gaza', title: 'الإنتاج الميداني', trail: 'محطة غزة' }]);
    const byLocation = (await staff.get(api + '/sources').query({ kind: 'department', q: 'محطة غزة' }).expect(200)).body;
    expect(byLocation.rows).toEqual(departmentsResponse.rows);
    const taskSources = (await staff.get(api + '/sources').query({ kind: 'task', q: 'تصوير تقرير', context: 'photography' }).expect(200)).body;
    expect(taskSources.rows).toContainEqual({ id: 'photo-job', title: 'تصوير تقرير', path: '/tasks/photo-job', prefill: {
      title: 'تصوير تقرير', description: 'تصوير لقاء قصير', priority: 'عالية',
    } });

    const values = { shift: 'ليلية', type: 'تقرير', subject: 'تصوير تقرير', crew: [teammate.id],
      started: '23:50', finished: '00:30', duration: 99, shootingStatus: 'مكتمل',
      deliveryStatus: 'سُلّمت', deliveryRecipient: 'قسم التحرير', deliveredAt: workDate + 'T00:45',
      incompleteReason: 'قيمة لحقل مخفي', equipment: ['camera-local'], materialCount: 3 };
    const entry = { templateId: form.id, source: { kind: 'task', id: 'photo-job' } };
    const submit = (edits = {}, status = 201) => staff.post(api + '/entries').set(headers).send({
      workDate, entries: [{ ...entry, values: { ...values, ...edits } }],
    }).expect(status);
    await submit({ deliveredAt: '' }, 400);
    await submit({ shootingStatus: 'تعذّر الإنجاز', incompleteReason: '' }, 400);
    await submit({ crew: ['outside-camera'] }, 403);
    await submit({ equipment: ['camera-outside'] }, 403);
    await submit({ quality: 'ممتازة' }, 403);
    await submit();
    await submit({}, 409);
    expect(db.listCollection('tasks').filter(row => row.id === 'photo-job')).toHaveLength(1);

    const stored = db.listCollection('workLogEntries')[0].d;
    expect(stored).toMatchObject({ supervisorId: manager.id, status: 'pending', values: { duration: 40 },
      referenceListLabels: { crew: { [teammate.id]: teammate.d.fullName }, equipment: { 'camera-local': 'camera-local' } } });
    expect(stored.values).not.toHaveProperty('incompleteReason');
    const reviewPath = api + '/entries/' + stored.id + '/review';
    await staff.post(reviewPath).set(headers).send({ status: 'approved' }).expect(404);
    await review.post(reviewPath).set(headers).send({ status: 'approved', values: { duration: 500 } }).expect(403);
    await review.post(reviewPath).set(headers).send({ status: 'approved',
      values: { quality: 'جيدة', managerNotes: 'ملاحظات جودة خاصة' } }).expect(200);
    const own = (await staff.get(api).expect(200)).body;
    expect(own.entries[0].values).not.toHaveProperty('quality');
    expect(own.entries[0].values).not.toHaveProperty('managerNotes');
    const privateSearch = (await staff.get(api + '/mine').query({ q: 'ملاحظات جودة خاصة' }).expect(200)).body;
    expect(privateSearch.items).toEqual([]);
    const personal = (await staff.get(api + '/mine').expect(200)).body;
    expect(personal.items).toEqual([expect.objectContaining({ profile: 'photography', minutes: 40, kind: 'manual' })]);
    const managerReport = (await review.get(api).query({ departmentId: 'camera-gaza' }).expect(200)).body;
    expect(managerReport.entries[0].values).toMatchObject({ quality: 'جيدة' });
    expect(managerReport.report.customFields.find((field: { fieldId: string }) => field.fieldId === 'duration')?.numeric)
      .toEqual({ count: 1, sum: 40, average: 40 });
    expect(managerReport.report.weeks).toHaveLength(1);
    expect(managerReport.report.months).toMatchObject([{ id: workDate.slice(0, 7), counted: 1 }]);
  } finally {
    server.close();
  }
});

it('pages scoped rows on the server and computes personal and manager totals before paging', async () => {
  const server = await createTestServer();
  try {
    const { db, app } = server;
    const employee = db.getRow('users', 'usr-3')!;
    const peer = db.getRow('users', 'usr-4')!;
    const admin = db.listCollection('users').find(row => ['ADMIN', 'SUPER_ADMIN'].includes(row.d.role))!;
    const zone = stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC';
    const now = new Date().toISOString();
    const date = stationWall(Date.parse(now), zone).date;
    const template = { id: 'pagination-check', title: 'قالب الترقيم', reviewRequired: false,
      fields: [{ id: 'subject', label: 'الموضوع', kind: 'text' }, { id: 'minutes', label: 'مدة العمل', kind: 'number' }] };
    for (let index = 1; index <= 57; index++) {
      const own = index <= 55;
      const entryId = 'page-check-' + String(index).padStart(2, '0');
      const subject = 'قياس التصفية ' + String(index).padStart(2, '0');
      db.writeRow('workLogEntries', entryId, {
        id: entryId, workDate: date, createdAt: now, employeeId: own ? employee.id : peer.id,
        departmentId: own ? 'newsroom' : 'montage', stationId: own ? 'gaza' : 'beirut',
        employeeName: own ? employee.d.fullName : peer.d.fullName, status: index === 55 ? 'pending' : 'recorded',
        templateId: template.id, templateSnapshot: template, values: { subject, minutes: 2 },
      }, 0, null);
    }
    const staff = await loginAgent(app, employee.d.email);
    const manager = await loginAgent(app, admin.d.email);
    const api = '/api/v1/work-log';
    const range = { q: 'قياس التصفية', from: date, to: date, sort: 'title' };
    const first = (await staff.get(api + '/rows').query({ ...range, pageSize: '25' }).expect(200)).body;
    expect(first.pagination).toEqual({ page: 1, pageSize: 25, total: 55, totalPages: 3 });
    expect(first.items).toHaveLength(25);
    const next = (await staff.get(api + '/rows').query({ ...range, page: '2', pageSize: '25' }).expect(200)).body;
    expect(next.items).toHaveLength(25);
    expect(next.items[0].key).not.toBe(first.items[0].key);
    const last = (await staff.get(api + '/rows').query({ ...range, page: '10', pageSize: '50' }).expect(200)).body;
    expect(last.pagination).toEqual({ page: 2, pageSize: 50, total: 55, totalPages: 2 });
    expect(last.items.every((item: { employeeId: string }) => item.employeeId === employee.id)).toBe(true);
    await staff.get(api + '/rows').query({ ...range, employeeId: peer.id }).expect(404);
    await staff.get(api + '/rows').query({ ...range, pageSize: '51' }).expect(400);
    const managed = (await manager.get(api + '/rows').query({ ...range, view: 'reports', departmentId: 'montage', stationId: 'beirut' }).expect(200)).body;
    expect(managed.pagination.total).toBe(2);
    expect(managed.items.every((item: { employeeId: string }) => item.employeeId === peer.id)).toBe(true);
    const reviewQueue = (await manager.get(api + '/rows').query({ view: 'reports', review: '1', status: 'pending' }).expect(200)).body;
    expect(reviewQueue.items).toEqual([expect.objectContaining({ key: 'entry:page-check-55', status: 'pending' })]);
    const personal = (await staff.get(api + '/mine').query({ ...range, pageSize: '25', page: '2', source: 'manual' }).expect(200)).body;
    expect(personal.items).toHaveLength(25);
    expect(personal.totals).toMatchObject({ total: 55, pending: 1, counted: 54 });
    const ownPending = (await staff.get(api + '/mine').query({ ...range, pageSize: '25', status: 'pending' }).expect(200)).body;
    expect(ownPending.pagination.total).toBe(1);
    const report = (await manager.get(api).query({ ...range, includeRows: '0', departmentId: 'newsroom', page: '2' }).expect(200)).body;
    expect(report.entries).toEqual([]);
    expect(report.completed).toEqual([]);
    expect(report.report.totals).toMatchObject({ total: 55, pending: 1, counted: 54 });
    expect(report.report.customFields.find((field: { fieldId: string }) => field.fieldId === 'minutes').numeric.sum).toBe(108);
    const legacy = (await staff.get(api + '/mine').query({ ...range, source: 'manual' }).expect(200)).body;
    expect(legacy.items).toHaveLength(55);
    expect(legacy.pagination).toBeUndefined();
  } finally {
    server.close();
  }
});

it('indexes custom fields in the department model and accepts an explicit no-reference answer when enabled', async () => {
  const server = await createTestServer();
  try {
    const employee = server.db.getRow('users', 'usr-3')!;
    server.db.writeRow('users', employee.id, { ...employee.d, departmentId: 'montage', stationId: 'gaza' }, employee.p, null);
    const admin = server.db.listCollection('users').find(row => ['ADMIN', 'SUPER_ADMIN'].includes(row.d.role))!;
    const staff = await loginAgent(server.app, employee.d.email);
    const manager = await loginAgent(server.app, admin.d.email);
    const api = '/api/v1/work-log';
    const headers = { 'X-NRCS-Client': 'web' };
    const departmentId = 'montage';
    const templateId = 'delivery';
    const fields = [
      { id: 'subject', label: 'العمل', kind: 'text', required: true },
      { id: 'delivery', label: 'تم التسليم لقسم', kind: 'reference', referenceKind: 'department', required: true, allowNoReference: true },
      { id: 'memo', label: 'ملاحظة', kind: 'longText' },
    ];
    await manager.put(api + '/configuration').set(headers).send({
      departmentId, graceDays: 2, templates: [{ id: templateId, title: 'تسليم المونتاج', reviewRequired: false, fields }],
    }).expect(200);
    const workDate = stationWall(Date.now(), stationTimeZone(server.db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC').date;
    const create = (values: object) => staff.post(api + '/entries').set(headers).send({ workDate, entries: [{ templateId, values }] });
    await create({ subject: 'يجب تأكيد جهة التسليم' }).expect(400);
    await create({ subject: 'بلا مستلم', delivery: '@none', memo: 'أُنجز المونتاج في الاستديو' }).expect(201);
    await create({ subject: 'سجل مستقل', delivery: '@none' }).expect(201);

    const indexed = server.db.listWorkLogEntriesWithField(departmentId, templateId, 'memo');
    expect(indexed).toHaveLength(1);
    const { id, v } = indexed[0];
    const reportQuery = { departmentId, templateId, includeRows: '0' };
    const result = await manager.get(api).query({ ...reportQuery, fieldId: 'memo', q: 'انجز المونتاج' }).expect(200);
    expect(result.body.report.totals.counted).toBe(1);
    const unrelated = await manager.get(api).query({ ...reportQuery, fieldId: 'delivery', q: 'المونتاج' }).expect(200);
    expect(unrelated.body.report.totals.total).toBe(0);
    expect(unrelated.body.reportEmployees).toContainEqual({ employeeId: employee.id, name: employee.d.fullName });
    const without = await manager.get(api).query({ ...reportQuery, fieldId: 'delivery', q: 'بدون' }).expect(200);
    expect(without.body.report.totals.counted).toBe(2);
    expect(without.body.report.customFields.find((field: { fieldId: string }) => field.fieldId === 'delivery').breakdown)
      .toEqual([{ value: 'بدون', count: 2 }]);
    const denied = await staff.get(api).query({ ...reportQuery, fieldId: 'memo' }).expect(200);
    expect(denied.body.report.totals.total).toBe(0);
    await manager.get(api).query({ fieldId: 'memo' }).expect(400);

    await staff.patch(api + '/entries/' + id).set(headers).send({ version: v, values: { memo: 'سُلّمت نسخة خاصة' } }).expect(200);
    const fresh = (await manager.get(api).query({ ...reportQuery, fieldId: 'memo', q: 'نسخة خاصة' }).expect(200)).body;
    expect(fresh.report.totals.counted).toBe(1);
    await staff.delete(api + '/entries/' + id).set(headers).send({ version: v + 1 }).expect(200);
    expect(server.db.listWorkLogEntriesWithField(departmentId, templateId, 'memo')).toEqual([]);
  } finally {
    server.close();
  }
});

it('limits a dependent employee field to its selected department and allowed station or field point', async () => {
  const server = await createTestServer();
  try {
    const settings = server.db.getRow('settings', 'singleton')!;
    const home = 'gaza';
    const point = 'gaza-edit-point';
    const away = 'beirut';
    const camera = 'delivery-camera';
    const montage = 'delivery-montage';
    const alternate = 'delivery-graphics';
    server.db.writeRow('settings', 'singleton', { ...settings.d,
      stations: [{ id: home, name: 'غزة', linkedIds: [] }, { id: point, name: 'نقطة المونتاج', parentStationId: home, kind: 'field' },
        { id: away, name: 'بيروت', linkedIds: [] }],
      departments: [...departmentsOf(settings.d), { id: camera, name: 'التصوير', stationIds: [home] },
        { id: montage, name: 'مونتاج التغطيات', stationIds: [point, away] }, { id: alternate, name: 'جرافيك التغطيات', stationIds: [point] }],
    }, settings.p, null);
    const actor = server.db.getRow('users', 'usr-3')!;
    server.db.writeRow('users', actor.id, { ...actor.d, stationId: home, departmentId: camera }, actor.p, null);
    for (const [userId, departmentId, stationId] of [['usr-7', montage, point], ['usr-8', montage, away], ['usr-9', alternate, point]]) {
      const user = server.db.getRow('users', userId)!;
      server.db.writeRow('users', user.id, { ...user.d, departmentId, stationId }, user.p, null);
    }
    const staff = await loginAgent(server.app, actor.d.email);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const api = '/api/v1/work-log';
    const headers = { 'X-NRCS-Client': 'web' };
    const templateId = 'field-delivery';
    const whenDelivered = { fieldId: 'delivered', values: ['true'] };
    const fields = [
      { id: 'subject', label: 'عنوان التسليم', kind: 'text', required: true },
      { id: 'delivered', label: 'تم التسليم للمونتاج', kind: 'checkbox' },
      { id: 'section', label: 'تم التسليم لقسم', kind: 'reference', referenceKind: 'department', referenceScope: 'visibleStations',
        required: true, visibleWhen: whenDelivered },
      { id: 'recipient', label: 'اسم مستلم المواد', kind: 'reference', referenceKind: 'employee', referenceScope: 'visibleStations',
        referenceDepartmentField: 'section', required: true, visibleWhen: whenDelivered },
      { id: 'deliveryStation', label: 'محطة التسليم', kind: 'reference', referenceKind: 'station' },
      { id: 'deliveredAt', label: 'تاريخ ووقت التسليم', kind: 'dateTime', required: true, visibleWhen: whenDelivered },
    ];
    await admin.put(api + '/configuration').set(headers).send({
      departmentId: camera, graceDays: 2, templates: [{ id: templateId, title: 'تسليم التصوير', reviewRequired: false, fields }],
    }).expect(200);
    const scope = { templateId, fieldId: 'recipient', kind: 'employee', departmentId: montage };
    const allowed = (await staff.get(api + '/sources').query({ ...scope, stationId: point }).expect(200)).body;
    expect(allowed.options.stations.map((item: { id: string }) => item.id)).toEqual([home, point]);
    expect(allowed.rows.map((item: { id: string }) => item.id)).toEqual(['usr-7']);
    const restricted = (await staff.get(api + '/sources').query({ ...scope, stationId: away }).expect(200)).body;
    expect(restricted.rows).toEqual([]);
    await staff.get(api + '/sources').query({ ...scope, fieldId: 'nonexistent' }).expect(404);

    const date = stationWall(Date.now(), 'UTC').date;
    const base = { subject: 'تسليم تغطية', delivered: true, section: montage, recipient: 'usr-7' };
    const record = (values: object) => staff.post(api + '/entries').set(headers).send({ workDate: date, entries: [{ templateId, values }] });
    await record(base).expect(400);
    await record({ ...base, deliveredAt: date + 'T13:20', recipient: 'usr-8' }).expect(403);
    await record({ ...base, deliveredAt: date + 'T13:20', recipient: 'usr-9' }).expect(403);
    await record({ ...base, deliveredAt: date + 'T13:20' }).expect(201);
    await record({ subject: 'لم يتم التسليم', delivered: false, deliveredAt: date + 'T11:00' }).expect(201);
    const entries = (await staff.get(api).expect(200)).body.entries;
    expect(entries.find((entry: { values: { delivered: boolean } }) => entry.values.delivered)).toMatchObject({
      employeeId: actor.id, values: { section: montage, recipient: 'usr-7', deliveredAt: date + 'T13:20' },
      referenceLabels: { section: 'مونتاج التغطيات' },
    });
    expect(entries.find((entry: { values: { delivered: boolean } }) => !entry.values.delivered).values).not.toHaveProperty('deliveredAt');

    const localDepartment = 'delivery-local-montage';
    const currentSettings = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', currentSettings.id, { ...currentSettings.d,
      departments: [...departmentsOf(currentSettings.d), { id: localDepartment, name: 'مونتاج المحطة', stationIds: [home] }],
    }, currentSettings.p, null);
    for (const userId of ['usr-6', 'usr-10']) {
      const user = server.db.getRow('users', userId)!;
      server.db.writeRow('users', user.id, { ...user.d, departmentId: localDepartment, stationId: home }, user.p, null);
    }
    const restrictedActor = server.db.getRow('users', actor.id)!;
    server.db.writeRow('users', actor.id, { ...restrictedActor.d,
      customPermissions: ['tasks.view', '!tasks.create_assign', '!cards.manage', 'work.assigned_only'],
    }, restrictedActor.p, null);
    const usualDirectory = (await staff.get('/api/v1/data').expect(200)).body.collections.users;
    expect(usualDirectory.some((row: { id: string }) => row.id === 'usr-10')).toBe(false);
    const restrictedFields = fields.map(field => field.id === 'section' || field.id === 'recipient'
      ? { ...field, referenceScope: 'sameStation', referenceDepartmentIds: [localDepartment],
        ...(field.id === 'recipient' && { referenceEmployeeIds: ['usr-10'] }) }
      : field);
    await admin.put(api + '/configuration').set(headers).send({
      departmentId: camera, graceDays: 2, templates: [{ id: templateId, title: 'تسليم التصوير', reviewRequired: false, fields: restrictedFields }],
    }).expect(200);
    const directory = (await admin.get(api + '/configuration/directory').query({ departmentId: camera }).expect(200)).body;
    expect(directory.employees.find((employee: { id: string }) => employee.id === 'usr-10')).toMatchObject({ departmentId: localDepartment });
    expect(directory.employees.find((employee: { id: string }) => employee.id === 'usr-10')).not.toHaveProperty('email');
    await staff.get(api + '/configuration/directory').query({ departmentId: camera }).expect(403);

    const staffConfig = (await staff.get(api).expect(200)).body.configuration;
    expect(staffConfig.templates[0].fields.find((field: { id: string }) => field.id === 'recipient')).not.toHaveProperty('referenceEmployeeIds');

    const cache = (await staff.get(api).query({ metadataOnly: '1', offlineReferences: '1' }).expect(200)).body.offlineReferences;
    const cachedRecipients = cache.lists[cache.fields[templateId].recipient];
    expect(cache.lists[cache.fields[templateId].deliveryStation]).toEqual([{ id: home, label: 'غزة' }]);
    expect(cachedRecipients).toEqual([expect.objectContaining({ id: 'usr-10', departmentId: localDepartment, trail: 'مونتاج المحطة · غزة' })]);
    expect(cachedRecipients[0]).not.toHaveProperty('email');

    const departmentChoices = (await staff.get(api + '/sources').query({
      templateId, fieldId: 'section', kind: 'department',
    }).expect(200)).body;
    expect(departmentChoices.rows.map((row: { id: string }) => row.id)).toEqual([localDepartment]);
    const staffChoices = (await staff.get(api + '/sources').query({ ...scope, departmentId: localDepartment }).expect(200)).body;
    expect(staffChoices.rows.map((row: { id: string }) => row.id)).toEqual(['usr-10']);
    expect(staffChoices.options.stations.map((station: { id: string }) => station.id)).toEqual([home]);
    const local = { ...base, section: localDepartment, deliveredAt: date + 'T13:20' };
    await record({ ...local, recipient: 'usr-6' }).expect(403);
    await record({ ...local, recipient: 'usr-7' }).expect(403);
    await record({ ...local, recipient: 'usr-10', deliveryStation: away }).expect(403);
    await record({ ...local, recipient: 'usr-10', deliveryStation: home }).expect(201);
  } finally {
    server.close();
  }
});

it('replays a lost offline achievement receipt after the database worker reopens without another approval or audit', async () => {
  const server = await createTestServer({ WIRE_POLL_MINUTES: '0', NOTIFY_DELIVERY_SECONDS: '0', STORAGE_SYNC_SECONDS: '0' });
  let reopened: NewsroomDatabase | undefined;
  try {
    const employee = server.db.getRow('users', 'usr-3')!;
    server.db.writeRow('users', employee.id, { ...employee.d, departmentId: 'montage' }, employee.p, null);
    const admin = server.db.listCollection('users').find(row => ['ADMIN', 'SUPER_ADMIN'].includes(row.d.role))!;
    const staff = await loginAgent(server.app, employee.d.email);
    const manager = await loginAgent(server.app, admin.d.email);
    const headers = { 'X-NRCS-Client': 'web' };
    const api = '/api/v1/work-log';
    await manager.put(api + '/configuration').set(headers).send({ departmentId: 'montage', graceDays: 2, requireApproval: true,
      templates: [{ id: 'offline', title: 'مونتاج ميداني', reviewRequired: false,
        fields: [{ id: 'minutes', label: 'الدقائق', kind: 'number', required: true }] }] }).expect(200);
    const workDate = stationWall(Date.now(), stationTimeZone(server.db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC').date;
    const body = { workDate, entries: [{ templateId: 'offline', values: { minutes: 12 } }],
      offline: { id: 'ef7cbcb3-0e83-4260-b130-1756be54a1ad', userId: employee.id, departmentId: 'montage', dbId: server.db.dbId } };
    await manager.post(api + '/entries').set(headers).send(body).expect(403);
    await staff.post(api + '/entries').set(headers).send({ ...body, offline: { ...body.offline, departmentId: 'newsroom' } }).expect(409);
    await staff.post(api + '/entries').set(headers).send({ ...body, offline: { ...body.offline, dbId: 'old-db' } }).expect(409);
    const transport = express();
    type Receipt = { batchId: string; pendingCount: number; entryIds: string[] };
    let dropped: Receipt | undefined;
    transport.use((req, res, next) => {
      if (req.method !== 'POST' || req.path !== api + '/entries') { next(); return; }
      const sendJson = res.json.bind(res);
      res.json = response => {
        if (res.statusCode !== 201) return sendJson(response);
        // This handler can send 201 only after the canonical transaction commits.
        dropped = response;
        res.destroy();
        return res;
      };
      next();
    });
    transport.use(server.app);
    const offlineSender = await loginAgent(transport, employee.d.email);
    await expect(offlineSender.post(api + '/entries').set(headers).send(body))
      .rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(dropped).toEqual({ batchId: expect.any(String), pendingCount: 1, entryIds: [expect.any(String)] });

    const engine = server.db.engine;
    const schema = server.db.postgresSchema;
    server.db.close();
    // Build a new app and (on PostgreSQL) a newly started DB driver worker/session.
    reopened = new NewsroomDatabase(server.dir, engine === 'postgresql' ? { engine, schema } : undefined,
      server.config.database.postgresUrl, undefined, server.config.database.storedSecrets);
    expect(reopened.engine).toBe(engine);
    expect(reopened.postgresSchema).toBe(schema);
    expect(reopened.dbId).toBe(body.offline.dbId);
    const durable = () => ({
      entries: reopened!.listCollection('workLogEntries').filter(row => row.d.batchId === dropped!.batchId),
      audit: reopened!.listCollection('auditLogs').filter(row => row.d.actionType === 'WORK_LOG_CREATE' && row.d.targetId === dropped!.batchId),
      approval: reopened!.listCollection('notifications').filter(row => row.d.userId === admin.id &&
        row.d.title === 'إنجازات بانتظار اعتماد القسم'),
    });
    const before = durable();
    expect(before.entries).toEqual([expect.objectContaining({ id: dropped!.entryIds[0], v: 1,
      d: expect.objectContaining({ employeeId: employee.id, values: { minutes: 12 } }) })]);
    expect(before.audit).toHaveLength(1);
    expect(before.approval).toHaveLength(1);
    const { app } = createApp(reopened, server.config);
    const ownerAfterRestart = await loginAgent(app, employee.d.email);
    const managerAfterRestart = await loginAgent(app, admin.d.email);
    await managerAfterRestart.post(api + '/entries').set(headers).send(body).expect(403);
    const retries = await Promise.all([1, 2].map(() =>
      ownerAfterRestart.post(api + '/entries').set(headers).send(body).expect(200)));
    expect(retries.map(retry => retry.body)).toEqual([dropped, dropped]);
    await ownerAfterRestart.post(api + '/entries').set(headers)
      .send({ ...body, entries: [{ templateId: 'offline', values: { minutes: 40 } }] }).expect(409);
    expect(reopened.listCollection('workLogEntries')).toHaveLength(1);
    expect(durable()).toEqual(before);
  } finally { reopened?.close(); server.close(); }
});

it('searches scoped template topics by creation date and keeps one linked achievement on replay', async () => {
  const server = await createTestServer();
  try {
    const { db, app } = server;
    const user = db.getRow('users', 'usr-3')!;
    db.writeRow('users', user.id, { ...user.d, departmentId: 'montage', stationId: 'gaza' }, user.p, null);
    const employee = await loginAgent(app, user.d.email);
    const manager = await loginAgent(app, 'admin@akhbar.tv');
    const headers = { 'X-NRCS-Client': 'web' };
    const api = '/api/v1/work-log';
    const focusApi = '/api/v1/work-focus';
    const today = stationWall(Date.now(), stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC').date;
    const common = { startsOn: '2020-01-01', endsOn: '2099-01-01', priority: 'NORMAL', state: 'OPEN' };
    const fresh = { ...common, id: 'wf-fresh', title: 'تغطية الأمطار', stationIds: ['gaza'], departmentIds: ['montage'], createdAt: new Date().toISOString() };
    const prior = { ...fresh, id: 'wf-older', title: 'متابعة المونتاج', createdAt: new Date(Date.now() - 12 * 86_400_000).toISOString() };
    const outside = { ...fresh, id: 'wf-outside', stationIds: ['denied-station'], title: 'عمل خارج النطاق' };
    db.setMeta('work-focus:v1:catalog', JSON.stringify([fresh, prior, outside]));
    await manager.put(api + '/configuration').set(headers).send({
      departmentId: 'montage', graceDays: 2, templates: [{
        id: 'montage-focus', title: 'إنجاز المونتاج', reviewRequired: false,
        fields: [{ id: 'focus', label: 'التغطيات', kind: 'referenceList', referenceKind: 'workFocus', referenceScope: 'sameStation' }],
      }],
    }).expect(200);
    const context = { kind: 'workFocus', templateId: 'montage-focus', fieldId: 'focus', workDate: today };
    const sources = api + '/sources';
    await employee.get(sources).query({ kind: 'workFocus' }).expect(404);
    expect((await employee.get(sources).query({ ...context, focusPeriod: '7', q: 'الامطار' }).expect(200)).body.rows)
      .toEqual([expect.objectContaining({ id: fresh.id, title: fresh.title })]);
    expect((await employee.get(sources).query({ ...context, focusPeriod: '30' }).expect(200)).body.rows.map((row: { id: string }) => row.id))
      .toEqual([fresh.id, prior.id]);
    const prepared = (await employee.get(api + '?metadataOnly=1&offlineReferences=1').expect(200)).body.offlineReferences;
    expect(prepared.lists[prepared.fields['montage-focus'].focus]).toEqual([
      expect.objectContaining({ id: fresh.id, focusDates: expect.objectContaining({ startsOn: common.startsOn }) }),
      expect.objectContaining({ id: prior.id }),
    ]);
    const submit = (focus: string[]) => employee.post(api + '/entries').set(headers).send({
      workDate: today, entries: [{ templateId: 'montage-focus', values: { focus } }],
      offline: { id: '45791088-a858-4a11-891e-81e951118220', userId: user.id, departmentId: 'montage', dbId: db.dbId },
    });
    await submit([outside.id]).expect(403);
    const accepted = (await submit([fresh.id, prior.id]).expect(201)).body;
    expect((await submit([fresh.id, prior.id]).expect(200)).body.entryIds).toEqual(accepted.entryIds);
    const entryId = accepted.entryIds[0];
    await employee.post(focusApi + '/' + fresh.id + '/links').set(headers).send({ kind: 'workLogEntries', recordId: entryId }).expect(200);
    expect((await manager.get(focusApi + '/' + fresh.id).expect(200)).body.links.map((link: { recordId: string }) => link.recordId))
      .toEqual([entryId]);
    expect((await employee.get(focusApi + '/records/workLogEntries/' + entryId).expect(200)).body.linked)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: fresh.id, canUnlink: false }), expect.objectContaining({ id: prior.id })]));
    const report = (await manager.get(api).query({ departmentId: 'montage', q: 'الامطار' }).expect(200)).body.report;
    expect(report.totals.total).toBe(1);
    const entry = db.getRow('workLogEntries', entryId)!;
    await employee.patch(api + '/entries/' + entryId).set(headers).send({ version: entry.v, values: { focus: [] } }).expect(200);
    expect((await manager.get(focusApi + '/' + fresh.id).expect(200)).body.links).toHaveLength(1);
    expect((await manager.get(focusApi + '/' + prior.id).expect(200)).body.links).toHaveLength(0);
  } finally {
    server.close();
  }
});

it('finds dated bulletin stories by title and resolves their permitted bulletin link', async () => {
  const server = await createTestServer();
  try {
    const { db, app } = server;
    const manager = await loginAgent(app, 'admin@akhbar.tv');
    db.writeRow('bulletins', 'evening-bulletin', { id: 'evening-bulletin', title: 'نشرة المساء' }, 0, null);
    for (const [id, days] of [['recent-report', 0], ['older-report', 12]] as const) {
      db.writeRow('bulletinStories', id, {
        id, slug: 'تقرير عن الإغاثة', bulletinId: 'evening-bulletin', createdAt: new Date(Date.now() - days * 86_400_000).toISOString(),
      }, 0, null);
    }
    db.writeRow('bulletinStories', 'unavailable-report', {
      id: 'unavailable-report', slug: 'تقرير عن الإغاثة', bulletinId: 'missing-parent', createdAt: new Date().toISOString(),
    }, 0, null);
    const rows = (await manager.get('/api/v1/work-log/sources')
      .query({ kind: 'bulletinStory', q: 'الاغاثة', focusPeriod: '7' }).expect(200)).body.rows;
    expect(rows).toEqual([{
      id: 'recent-report', title: 'تقرير عن الإغاثة', trail: 'نشرة المساء', path: '/bulletins/evening-bulletin?story=recent-report',
    }]);
  } finally {
    server.close();
  }
});

it('lets authorized managers correct a historical entry and transfer it to a department they also manage', async () => {
  const { db, app, close } = await createTestServer();
  try {
    const employee = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
    const sourceHead = db.listCollection('users').find(row => row.d.email === 'journalist@akhbar.tv')!;
    const targetHead = db.listCollection('users').find(row => row.d.email === 'producer@akhbar.tv')!;
    const admin = db.listCollection('users').find(row => ['ADMIN', 'SUPER_ADMIN'].includes(row.d.role))!;
    const settings = db.getRow('settings', 'singleton')!;
    const source = { id: 'old-editing', name: 'المونتاج الأول', stationIds: ['gaza'], headUserId: sourceHead.id };
    const destination = { id: 'new-editing', name: 'المونتاج الثاني', stationIds: ['gaza'], headUserId: targetHead.id };
    const outside = { id: 'away-editing', name: 'مونتاج بيروت', stationIds: ['beirut'] };
    db.writeRow('settings', settings.id, { ...settings.d, departments: [source, destination, outside] }, settings.p, null);
    for (const [row, departmentId] of [[employee, source.id], [sourceHead, source.id], [targetHead, destination.id]] as const) {
      db.writeRow('users', row.id, { ...row.d, departmentId, stationId: 'gaza' }, row.p, null);
    }
    const [worker, former, current, administrator] = await Promise.all([employee, sourceHead, targetHead, admin]
      .map(row => loginAgent(app, row.d.email)));
    const headers = { 'X-NRCS-Client': 'web' };
    const api = '/api/v1/work-log';
    const form = { id: 'custom', title: 'المونتاج', reviewRequired: true,
      fields: [{ id: 'minutes', label: 'الدقائق', kind: 'number', required: true }] };
    await administrator.put(api + '/configuration').set(headers).send({ departmentId: source.id, graceDays: 2, templates: [form] }).expect(200);
    const workDate = stationWall(Date.now(), stationTimeZone(settings.d.defaultTimezone) || 'UTC').date;
    const submitted = await administrator.post(api + '/entries').set(headers).send({
      employeeId: employee.id, workDate, entries: [{ templateId: form.id, values: { minutes: 3 } }],
    });
    expect(submitted.status, submitted.text).toBe(201);
    const inserted = db.listCollection('workLogEntries')[0]!;
    const entryPath = api + '/entries/' + inserted.id;
    const correction = entryPath + '/correction';
    await former.post(entryPath + '/review').set(headers).send({ status: 'approved', version: inserted.v }).expect(200);

    // Transfer via the account write path with both managers already signed in.
    const user = db.getRow('users', employee.id)!;
    const transfer = await administrator.post('/api/v1/data/sync').set(headers).send({ ops: [{
      c: 'users', id: user.id, op: 'upsert', baseV: user.v, d: { ...user.d, departmentId: destination.id, department: destination.name },
    }] }).expect(200);
    expect(transfer.body.results[0]).toMatchObject({ ok: true });
    const team = async (agent: typeof current) => (await agent.get('/api/v1/work/department').expect(200)).body.data.members;
    expect(await team(current)).toContainEqual(expect.objectContaining({ id: employee.id, departmentName: destination.name }));
    expect(await team(former)).not.toContainEqual(expect.objectContaining({ id: employee.id }));
    expect((await current.get(api + '?includeRows=0').expect(200)).body.reportEmployees)
      .toContainEqual(expect.objectContaining({ employeeId: employee.id }));

    const before = db.getRow('workLogEntries', inserted.id)!;
    const rows = await former.get(api + '/rows').query({ view: 'reports', entryId: inserted.id }).expect(200);
    expect(rows.body.items[0].entry).toMatchObject({ canCorrect: true, canChange: false, departmentId: source.id });
    await worker.get(correction).expect(404);
    await current.get(correction).expect(404);
    expect((await former.get(correction).expect(200)).body.departments.map((item: { id: string }) => item.id)).toEqual([source.id]);
    const move = { version: before.v, departmentId: destination.id, reason: 'توثيق الإنجاز تحت القسم الصحيح' };
    await former.patch(correction).set(headers).send(move).expect(403);
    await administrator.patch(correction).set(headers).send({ ...move, departmentId: outside.id }).expect(403);
    await former.delete(entryPath).set(headers).send({ version: before.v }).expect(404);

    await former.patch(correction).set(headers).send({ version: before.v, values: { minutes: 12 }, reason: 'تصحيح المدة' }).expect(200);
    const amended = db.getRow('workLogEntries', inserted.id)!;
    expect(amended.d).toMatchObject({ status: 'pending', departmentId: source.id, values: { minutes: 12 } });
    expect(amended.d.reviewedBy).toBeUndefined();
    await administrator.patch(correction).set(headers).send(move).expect(409);
    expect((await administrator.get(correction).expect(200)).body.suggestedDepartmentId).toBe(destination.id);
    await administrator.patch(correction).set(headers).send({ ...move, version: amended.v }).expect(200);

    await former.get(correction).expect(404);
    const stored = db.getRow('workLogEntries', inserted.id)!;
    expect(stored.d).toMatchObject({ employeeId: employee.id, stationId: 'gaza', departmentId: destination.id,
      workDate, recordedById: admin.id, templateSnapshot: form, supervisorId: targetHead.id, values: { minutes: 12 } });
    expect(db.listWorkLogEntriesWithField(source.id, form.id, 'minutes')).toEqual([]);
    expect(db.listWorkLogEntriesWithField(destination.id, form.id, 'minutes').map(row => row.id)).toEqual([stored.id]);
    expect(db.listCollection('auditLogs').map(row => row.d)).toContainEqual(expect.objectContaining({
      actionType: 'WORK_LOG_CORRECTED', userId: admin.id, targetId: stored.id,
      details: expect.stringContaining(move.reason),
    }));
    await current.post(entryPath + '/review').set(headers).send({ status: 'approved', version: stored.v }).expect(200);
  } finally {
    await close();
  }
});
