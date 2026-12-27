import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { DEFAULT_ROLE_DEFINITIONS } from '../../src/shared/rbac';

const api = '/api/v1/work-log';
const headers = { 'X-NRCS-Client': 'web' };
const viewFlag = 'workLog.view_child_approved';
const approveFlag = 'workLog.approve_child';
const editFlag = 'workLog.edit_child';
const returnFlag = 'workLog.return_child';

async function fixture(flags: string[]) {
  const server = await createTestServer();
  const { db, app } = server;
  const settings = db.getRow('settings', 'singleton')!;
  const parent = db.getRow('users', 'usr-3')!;
  const childHead = db.getRow('users', 'usr-4')!;
  const staff = db.getRow('users', 'usr-5')!;
  const departments = [
    { id: 'parent', name: 'الإنتاج', headUserId: parent.id, stationIds: ['gaza', 'beirut'] },
    { id: 'child', name: 'المونتاج', parentId: 'parent', headUserId: childHead.id, stationIds: ['gaza','beirut'] },
    { id: 'deep', name: 'الأعمق', parentId: 'child', headUserId: childHead.id },
    { id: 'sibling', name: 'مستقل', headUserId: childHead.id },
    { id: 'archived', name: 'مؤرشف', parentId: 'parent', archived: true, headUserId: childHead.id },
  ];
  const saveDepartments = (value = departments) => db.writeRow('settings', 'singleton', { ...settings.d, departments: value }, settings.p, null);
  saveDepartments();
  const update = (user: typeof parent, departmentId: string, customPermissions = user.d.customPermissions ?? []) =>
    db.writeRow('users', user.id, { ...user.d, departmentId, stationId: 'gaza', customPermissions }, user.p, null);
  const changeFlags = (value: string[]) => update(parent, 'parent', value);
  changeFlags(flags);
  update(childHead, 'child');
  update(staff, 'child');
  const manager = await loginAgent(app, parent.d.email);
  const reviewer = await loginAgent(app, childHead.d.email);
  const template = { id: 'montage-template', title: 'النموذج', reviewRequired: true,
    titleFieldId: 'summary', fields: [{ id: 'summary', kind: 'text', label: 'العنوان' }] };
  const entry = (key: string, status = 'pending', scope = {}) =>
    db.writeRow('workLogEntries', key, {
      id: key, employeeId: staff.id, employeeName: staff.d.fullName, departmentId: 'child', stationId: 'gaza',
      templateId: template.id, templateSnapshot: template, workDate: '2026-12-08', status,
      values: { summary: 'عنوان ظاهر', managerMemo: 'سرّ لا يظهر' }, source: { kind: 'news', id: 'hidden-news' },
      note: 'ملاحظة داخلية', createdAt: new Date().toISOString(), ...scope,
    }, 0, null);
  return { ...server, db, parent, staff, departments, saveDepartments, changeFlags, entry, template, manager, reviewer };
}

it('does not enable direct-child work-log access on normal default roles', () => {
  for (const role of DEFAULT_ROLE_DEFINITIONS.filter(role => role.roleCode !== 'SUPER_ADMIN'))
    expect(role.permissions).not.toEqual(expect.arrayContaining([expect.stringMatching(/^workLog\.(view_child_approved|approve_child|edit_child|return_child)$/)]));
});

it('intersects delegated child actions with the account restrictions and cannot replace child delegation with a normal grant', async () => {
  const delegated = [viewFlag, approveFlag, editFlag, returnFlag];
  const f = await fixture([...delegated, '!workLog.approve', '!workLog.correct']);
  try {
    const row = f.entry('limited-child');
    const review = api + '/entries/' + row.id + '/review';
    const edit = api + '/child-achievements/' + row.id + '/edit';
    const list = () => f.manager.get(api + '/child-achievements');
    expect((await list().expect(200)).body.items[0]).toMatchObject({ canApprove: false, canReturn: true, canEdit: false });
    await f.manager.post(review).set(headers).send({ status: 'approved', note: 'مراجعة', version: row.v }).expect(403);
    await f.manager.get(edit).expect(404);
    await f.manager.patch(edit).set(headers).send({ version: row.v, reason: 'تصحيح', values: { summary: 'التعديل' } }).expect(404);
    f.changeFlags([...delegated, '!workLog.view']);
    await list().expect(403);
    f.changeFlags(['workLog.view', 'workLog.approve', 'workLog.correct', 'workLog.return']);
    await list().expect(403);
    await f.manager.post(review).set(headers).send({ status: 'returned', note: 'مراجعة', version: row.v }).expect(404);
    expect(f.db.getRow('workLogEntries', row.id)?.v).toBe(row.v);
  } finally { f.close(); }
});

it('returns only minimal authorized approved entries unless both privileges are present; keeps regular reports isolated', async () => {
  const f = await fixture([]);
  try {
    const get = () => f.manager.get(api + '/child-achievements?page=1');
    await get().expect(403);
    f.changeFlags([approveFlag]);
    await get().expect(403);
    const visible = f.entry('child-visible', 'approved');
    f.entry('child-pending');
    f.entry('child-returned', 'returned');
    f.entry('child-recorded', 'recorded');
    f.entry('wrong-station', 'approved', { stationId: 'beirut' });
    f.entry('no-station', 'approved', { stationId: null });
    f.entry('deeper-child', 'approved', { departmentId: 'deep' });
    f.entry('sibling-item', 'approved', { departmentId: 'sibling' });
    f.entry('child-own', 'approved', { employeeId: f.parent.id });
    f.entry('archived-item', 'approved', { departmentId: 'archived' });
    f.entry('deleted-item', 'approved', { deletedAt: '2026-12-01' });
    f.changeFlags([viewFlag]);
    const body = (await get().expect(200)).body;
    expect(body).toEqual({ items: [{ id: visible.id, version: visible.v, employeeName: f.staff.d.fullName,
      departmentName: 'المونتاج', workDate: '2026-12-08', title: 'عنوان ظاهر', status: 'approved', canApprove: false, canEdit: false, canReturn: false }],
      pagination: { page: 1, pageSize: 25, total: 1, totalPages: 1 } });
    const report = await f.manager.get(api + '?includeRows=1').expect(200);
    expect(JSON.stringify(report.body)).not.toContain(visible.id);
    await f.manager.get(api + '/entries/' + visible.id + '/correction').expect(404);
    // The child remains unavailable to both configurable exports and ordinary review/configuration.
    await f.manager.post(api + '/report/excel').set(headers).send({
      filters: { departmentId: 'child', templateId: f.template.id }, fields: ['summary'],
    }).expect(400);
    await f.manager.get(api + '/configuration/directory?departmentId=child').expect(403);
    f.changeFlags([viewFlag, approveFlag]);
    const both = (await get().expect(200)).body;
    expect(both.items.map((item: { id: string }) => item.id)).toEqual(['child-pending', 'child-visible']);
    expect(both.items[0].canApprove).toBe(true);
    f.saveDepartments(f.departments.map(d => d.id === 'child' ? { ...d, parentId: 'sibling' } : d));
    expect((await get().expect(200)).body.items).toEqual([]);
  } finally { f.close(); }
});

it('rechecks scope and version when delegating approval, preserves required review values and never allows editing or returning', async () => {
  const f = await fixture([viewFlag, approveFlag]);
  try {
    const review = (r: ReturnType<typeof f.entry>, data: object) =>
      f.manager.post(api + '/entries/' + r.id + '/review').set(headers).send(data);
    const row = f.entry('approval-child');
    const request = { status: 'approved', note: 'استوفى شروط الإنجاز', version: row.v };
    await review(row, { status: 'approved', version: row.v }).expect(400);
    await review(row, { status: 'approved', note: 'سبب بلا نسخة' }).expect(400);
    await review(row, { ...request, version: row.v + 1 }).expect(409);
    await review(row, { ...request, status: 'returned' }).expect(403);
    await review(row, { ...request, values: { managerMemo: 'محاولة تعديل' } }).expect(403);
    const required = f.entry('required-review-field', 'pending', { templateSnapshot: { ...f.template,
      fields: [...f.template.fields, { id: 'rating', kind: 'text', label: 'تقييم مطلوب', managerOnly: true, required: true }] } });
    await review(required, { ...request, version: required.v }).expect(400);
    f.changeFlags([viewFlag]);
    await review(row, request).expect(404);
    f.changeFlags([viewFlag, approveFlag]);
    const beforeNotices = f.db.listCollection('notifications').length;
    const concurrent = await Promise.all([review(row, request), review(row, request)]);
    expect(concurrent.map(r => r.status).sort()).toEqual([200, 409]);
    expect(f.db.getRow('workLogEntries', row.id)?.d).toMatchObject({
      reviewedBy: f.parent.id, note: request.note, status: 'approved', values: { managerMemo: 'سرّ لا يظهر' },
    });
    const audit = f.db.listCollection('auditLogs').filter(({ d }) => d.actionType === 'WORK_LOG_REVIEW' && d.targetId === row.id);
    expect(audit).toHaveLength(1);
    expect(audit[0].d.userId).toBe(f.parent.id);
    expect(audit[0].d.details).toContain('اعتماد من رئيس القسم الرئيسي بالنيابة');
    expect(audit[0].d.details).toContain(request.note);
    expect(f.db.listCollection('notifications')).toHaveLength(beforeNotices + 1);
    expect((await f.manager.get(api + '/child-achievements').expect(200)).body.items[0]).toMatchObject({ id: row.id, canApprove: false });
    const normal = f.entry('normal-child-review');
    await f.reviewer.post(api + '/entries/' + normal.id + '/review').set(headers).send({ status: 'approved' }).expect(200);
  } finally { f.close(); }
});

it('limits both paths to explicit active parent and canonical station, and leaves inherited review intact', async () => {
  const f = await fixture([viewFlag, approveFlag]);
  try {
    const list = () => f.manager.get(api + '/child-achievements');
    const review = (id: string, version: number) =>
      f.manager.post(api + '/entries/' + id + '/review').set(headers).send({ status: 'approved', version, note: 'السبب' });
    const normal = f.entry('scope-normal');
    const activeHead = f.db.getRow('users', f.departments[1].headUserId!)!;
    f.db.writeRow('users', activeHead.id, { ...activeHead.d, isActive: false }, activeHead.p, null);
    // A configured but unavailable child head must not block authorized fallback.
    expect((await list().expect(200)).body.items[0].id).toBe(normal.id);
    for (const scope of [
      { stationId: 'beirut' }, { stationId: undefined }, { departmentId: 'deep' },
      { departmentId: 'sibling' }, { employeeId: f.parent.id }, { departmentId: 'archived' },
      { deletedAt: '2026-12-01' }, { employeeId: 'missing-user' },
    ]) {
      const row = f.entry('outside-' + f.db.currentRev(), 'pending', scope);
      await review(row.id, row.v).expect(404);
    }
    for (const status of ['recorded', 'returned']) {
      const inaccessible = f.entry('not-reviewable-' + status, status);
      await review(inaccessible.id, inaccessible.v).expect(404);
    }
    const invalidDate = f.entry('fake-date', 'pending', { workDate: '2026-15-11' });
    await review(invalidDate.id, invalidDate.v).expect(404);
    const reference = f.entry('reference-title', 'approved', {
      templateSnapshot: { ...f.template, fields: [{ id: 'summary', kind: 'reference', label: 'مصدر' }] },
      referenceLabels: { summary: 'مصدر لا يظهر' },
    });
    const hiddenTitle = f.entry('hidden-title', 'approved', {
      templateSnapshot: { ...f.template, fields: [
        { id: 'summary', kind: 'text', label: 'عنوان مخفي', visibleWhen: { fieldId: 'shown', values: ['true'] } },
        { id: 'shown', kind: 'checkbox', label: 'إظهار العنوان' },
      ] }, values: { summary: 'عنوان غير متاح', shown: false },
    });
    const entries = (await list().expect(200)).body.items;
    expect(entries.find((item: { id: string }) => item.id === reference.id).title).toBe(f.template.title);
    expect(JSON.stringify(entries)).not.toContain('مصدر لا يظهر');
    expect(entries.find((item: { id: string }) => item.id === hiddenTitle.id).title).toBe(f.template.title);
    expect(JSON.stringify(entries)).not.toContain('عنوان غير متاح');

    // A deny at the station's Tasks module cannot be overridden by a work-log grant.
    const stored = f.db.getRow('settings', 'singleton')!;
    f.db.writeRow('settings', 'singleton', { ...stored.d, moduleAccess: { tasks: {
      mode: 'everyone', scopes: [{ stationId: 'gaza', mode: 'disabled' }],
    } } }, stored.p, null);
    await list().expect(403);
    await review(normal.id, normal.v).expect(403);

    // Revoking explicit parent leadership kills delegated reads and decision authority.
    f.saveDepartments(f.departments.map(d => d.id === 'parent' ? { ...d, headUserId: activeHead.id } : d));
    expect((await list().expect(200)).body.items).toEqual([]);
    await review(normal.id, normal.v).expect(404);

    // A child without a separately configured head still inherits ordinary review, not this endpoint.
    f.saveDepartments(f.departments.map(d => d.id === 'child' ? { ...d, headUserId: undefined } : d));
    f.changeFlags([]);
    await list().expect(403);
    await f.manager.post(api + '/entries/' + normal.id + '/review').set(headers).send({ status: 'approved' }).expect(200);
  } finally { f.close(); }
});

it('lets an independently scoped editor change visible text only, preserves history and reopens approved work', async () => {
  const f = await fixture([viewFlag, editFlag]);
  try {
    const row = f.entry('editable-approved', 'approved', {
      reviewedBy: 'normal-reviewer', reviewedByName: 'اسم المراجع', note: 'سبب الاعتماد القديم', reviewedAt: '2026-12-08T05:30:00.000Z',
      templateSnapshot: { ...f.template, fields: [
        { id: 'summary', kind: 'text', label: 'العنوان', required: true },
        { id: 'long', kind: 'longText', label: 'تفاصيل معلنة' },
        { id: 'owner', kind: 'reference', label: 'مرجع غير مشارك' },
        { id: 'managerMemo', kind: 'text', label: 'سري', managerOnly: true },
        { id: 'includeHidden', kind: 'checkbox', label: 'تحكم' },
        { id: 'hidden', kind: 'text', label: 'مخفي', visibleWhen: { fieldId: 'includeHidden', values: ['true'] } },
      ] },
      values: { summary: 'قديم', long: 'متاح', owner: 'private-reference', managerMemo: 'نص خاص', includeHidden: false, hidden: 'لا يظهر' },
      referenceLabels: { owner: 'مرجع خاص' },
    });
    const path = api + '/child-achievements/' + row.id + '/edit';
    const patch = (changes: object) => f.manager.patch(path).set(headers).send({ version: row.v, reason: 'تصحيح الصياغة', ...changes });
    expect((await f.manager.get(path).expect(200)).body).toEqual({
      version: row.v, fields: [
        { id: 'summary', label: 'العنوان', kind: 'text', required: true, value: 'قديم' },
        { id: 'long', label: 'تفاصيل معلنة', kind: 'longText', required: false, value: 'متاح' },
      ],
    });
    for (const values of [{}, { summary: 'قديم' }, { summary: '  ' }, { owner: 'force' }, { managerMemo: 'force' }, { hidden: 'force' }, { includeHidden: 'true' }]) {
      await patch({ values }).expect(400);
    }
    await patch({ values: { summary: 'جديد' }, departmentId: 'sibling' }).expect(400);
    await patch({ values: { summary: 'جديد' }, reason: '   ' }).expect(400);
    await patch({ values: { summary: 'جديد' }, version: row.v + 1 }).expect(409);
    f.changeFlags([editFlag]);
    await f.manager.get(path).expect(404);
    await patch({ values: { summary: 'جديد' } }).expect(404);
    f.changeFlags([viewFlag, editFlag]);
    f.saveDepartments(f.departments.map(department => department.id === 'child' ? { ...department, parentId: 'sibling' } : department));
    await f.manager.get(path).expect(404);
    await patch({ values: { summary: 'جديد' } }).expect(404);
    f.saveDepartments();
    const foreign = f.entry('not-editable-other-station', 'approved', { stationId: 'beirut' });
    const foreignPath = api + '/child-achievements/' + foreign.id + '/edit';
    await f.manager.get(foreignPath).expect(404);
    await f.manager.patch(foreignPath).set(headers).send({ version: foreign.v, reason: 'سبب', values: { summary: 'خارج النطاق' } }).expect(404);
    expect((await Promise.all([patch({ values: { summary: 'جديد' } }), patch({ values: { summary: 'نسخة أخرى' } })])).map(r => r.status).sort())
      .toEqual([200, 409]);
    const stored = f.db.getRow('workLogEntries', row.id)!;
    expect(stored.d).toMatchObject({ status: 'pending', departmentId: 'child', stationId: 'gaza', employeeId: f.staff.id,
      referenceLabels: { owner: 'مرجع خاص' }, values: { owner: 'private-reference', managerMemo: 'نص خاص', hidden: 'لا يظهر' } });
    expect(stored.d).not.toHaveProperty('reviewedBy');
    expect(stored.d).not.toHaveProperty('note');
    expect(f.db.listHistory('workLogEntries', row.id)[0]).toMatchObject({ version: row.v,
      data: { status: 'approved', reviewedBy: 'normal-reviewer', note: 'سبب الاعتماد القديم' } });
    const audit = f.db.listCollection('auditLogs').filter(({ d }) => d.actionType === 'WORK_LOG_CORRECTED' && d.targetId === row.id);
    expect(audit).toHaveLength(1);
    expect(audit[0].d.userId).toBe(f.parent.id);
    expect(audit[0].d.details).toContain('تصحيح الصياغة');
    expect(audit[0].d.details).not.toContain('نص خاص');
    expect((await f.manager.get(api + '/child-achievements').expect(200)).body.items[0])
      .toMatchObject({ id: row.id, status: 'pending', canEdit: true, canApprove: false, canReturn: false });
    await patch({ values: { summary: 'حفظ معلّق' }, version: stored.v }).expect(200);
    expect(f.db.getRow('workLogEntries', row.id)?.d).toMatchObject({ status: 'pending', values: { summary: 'حفظ معلّق' } });
    f.changeFlags([viewFlag]);
    expect((await f.manager.get(api + '/child-achievements').expect(200)).body.items).toEqual([]);
  } finally { f.close(); }
});

it('lets an independently scoped reviewer return only pending work with a version and reason, without editing or approving it', async () => {
  const f = await fixture([viewFlag, returnFlag]);
  try {
    const row = f.entry('returnable');
    const path = api + '/entries/' + row.id + '/review';
    const decision = (data: object) =>
      f.manager.post(path).set(headers).send({ status: 'returned', version: row.v, note: 'يحتاج توضيح المخرج', ...data });
    expect((await f.manager.get(api + '/child-achievements').expect(200)).body.items[0])
      .toMatchObject({ canEdit: false, canApprove: false, canReturn: true });
    await decision({ note: '  ' }).expect(400);
    await decision({ version: undefined }).expect(400);
    await decision({ version: row.v + 1 }).expect(409);
    await decision({ status: 'approved' }).expect(403);
    await decision({ values: { managerMemo: 'غير مسموح' } }).expect(403);
    await f.manager.get(api + '/child-achievements/' + row.id + '/edit').expect(404);
    f.changeFlags([returnFlag]);
    await decision({}).expect(404);
    f.changeFlags([viewFlag, returnFlag]);
    f.saveDepartments(f.departments.map(department => department.id === 'child' ? { ...department, parentId: 'sibling' } : department));
    await decision({}).expect(404);
    f.saveDepartments();
    const approved = f.entry('returned-only-if-pending', 'approved');
    await f.manager.post(api + '/entries/' + approved.id + '/review').set(headers)
      .send({ status: 'returned', note: 'سبب', version: approved.v }).expect(409);
    await decision({}).expect(200);
    await decision({}).expect(404);
    expect(f.db.getRow('workLogEntries', row.id)?.d).toMatchObject({
      status: 'returned', note: 'يحتاج توضيح المخرج', reviewedBy: f.parent.id, values: { managerMemo: 'سرّ لا يظهر' },
    });
    expect((await f.manager.get(api + '/child-achievements').expect(200)).body.items)
      .toEqual([expect.objectContaining({ id: approved.id, status: 'approved', canReturn: false })]);
  } finally { f.close(); }
});

it('rechecks a parent manager’s station after preview and leaves a denied decision side-effect free', async () => {
  const f = await fixture([viewFlag, approveFlag]);
  try {
    const original = f.entry('station-gaza-preview');
    const destination = f.entry('station-beirut-preview', 'pending', { stationId: 'beirut' });
    const list = () => f.manager.get(api + '/child-achievements').expect(200);
    const approve = (row: typeof original) =>
      f.manager.post(api + '/entries/' + row.id + '/review').set(headers)
        .send({ status: 'approved', note: 'تم التحقق من الإنجاز', version: row.v });

    expect((await list()).body.items).toEqual([expect.objectContaining({ id: original.id, canApprove: true })]);
    const actor = f.db.getRow('users', f.parent.id)!;
    f.db.writeRow('users', actor.id, { ...actor.d, stationId: 'beirut' }, actor.p, null);

    // Keep the same authenticated session and request version after reassignment.
    const unchanged = () => ({
      row: f.db.getRow('workLogEntries', original.id),
      history: f.db.listHistory('workLogEntries', original.id),
      audit: f.db.listCollection('auditLogs').filter(({ d }) => d.targetId === original.id),
      notifications: f.db.listCollection('notifications'),
      revision: f.db.currentRev(),
    });
    expect((await list()).body.items).toEqual([expect.objectContaining({ id: destination.id, canApprove: true })]);
    const before = unchanged();
    await approve(original).expect(404);
    expect(unchanged()).toEqual(before);

    await approve(destination).expect(200);
    expect(f.db.getRow('workLogEntries', destination.id)?.d)
      .toMatchObject({ reviewedBy: f.parent.id, status: 'approved', stationId: 'beirut' });
    expect(f.db.getRow('workLogEntries', original.id)).toEqual(before.row);
  } finally { f.close(); }
});
