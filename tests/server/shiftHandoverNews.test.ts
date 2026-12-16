import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const base = '/api/v1/shift-handovers';
const headers = { 'X-NRCS-Client': 'web' };

it('M03 / E04 · 15 selected stories transfer independently from shift acknowledgement after scope and version checks', async () => {
  const server = await createTestServer();
  const { db, app } = server;
  try {
    for (const id of ['usr-1', 'usr-3', 'usr-6', 'usr-2']) {
      const row = db.getRow('users', id)!;
      db.writeRow('users', id, { ...row.d, stationId: id === 'usr-2' ? 'beirut' : 'gaza', departmentId: 'newsroom',
        ...(id === 'usr-6' && { role: 'JOURNALIST', customPermissions: ['handover.view'] }) }, row.p, null);
    }
    const settings = db.getRow('settings','singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, defaultTimezone: 'UTC' }, settings.p, null);
    const start = new Date(Date.now() - 30 * 60_000).toISOString();
    const end = new Date(Date.now() + 120 * 60_000).toISOString();
    const date = start.slice(0, 10);
    for (const userId of ['usr-6', 'usr-2', 'usr-3']) {
      const id = 'roster-' + userId;
      db.writeRow('roster', id, { id, userId, departmentId: 'newsroom', date, shift: 'EVENING',
        startTime: start.slice(11, 16), endTime: end.slice(11, 16) }, 0, null);
    }
    const issue = await loginAgent(app, 'admin@akhbar.tv');
    const incoming = await loginAgent(app, 'reporter@akhbar.tv');
    const colleague = await loginAgent(app, 'journalist@akhbar.tv');
    const outside = await loginAgent(app, 'editor@akhbar.tv');
    const refs = Array.from({ length: 35 }, (_, n) => {
      const id = 'handover-news-' + n;
      db.writeRow('news', id, { id, title: 'خبر ' + n, authorId: 'usr-3', authorName: 'كاتب الخبر', stationId: 'gaza',
        deskAssignment: { userId: 'usr-1', userName: 'مدير التحرير', at: start }, status: 'IN_PROGRESS', workflowLogs: [],
        internalNotes: 'متابعة المصدر', content: 'خبر تدريبي', createdAt: start, updatedAt: start, priority: 'NORMAL' }, n, null);
      return { id, collection: 'news', note: 'تحقق من الموعد', dueAt: end, ...(n !== 16 && { offerNews: true }) };
    });
    const draft = { id:'news-transfer', schemaVersion:1, sourceDate: date, sourceShift: 'MORNING', recipientDate: date, recipientShift: 'EVENING',
      departmentId: 'newsroom', title: 'مناوبة التدريب', note: 'حافظ على المصادر', references: refs };
    const created = (await issue.post(base).set(headers).send(draft).expect(200)).body.row;
    const path = base + '/' + draft.id;
    await issue.post(path + '/publish').set(headers).send({ baseV: created.v }).expect(200);
    const read = async () => (await incoming.get(path).expect(200)).body.row;
    const initial = await read();
    expect(initial.d.references).toHaveLength(35);
    expect(initial.d.references[0].newsState).toMatchObject({ canAccept: true, atPublication: { ownerId: 'usr-1', status: 'IN_PROGRESS' } });
    expect(initial.d.references[16].newsState.canAccept).toBe(false);
    expect(JSON.stringify(initial)).not.toContain('fingerprints');
    await incoming.post(path + '/acknowledge').set(headers).send({}).expect(200);
    const all = refs.map(({ id }) => ({ id, version: db.getRow('news', id)!.v }));
    const accept = (items: typeof all, agent = incoming, userId = 'usr-6') => agent.post(path + '/news/accept')
      .set({ ...headers, 'X-Madar-Actor': userId, 'X-Madar-Workspace': db.dbId }).send({ items });
    const selected = all.slice(0, 15);
    await accept(selected, outside, 'usr-2').expect(403);
    await accept([selected[0], all[16]]).expect(403);
    await accept([selected[1], selected[1]]).expect(400);
    const changed = db.getRow('news', selected[14].id)!;
    db.writeRow('news', changed.id, { ...changed.d, title: 'عنوان مصحح' }, changed.p, null);
    await accept(selected).expect(409);
    expect(db.getRow('news', selected[0].id)!.d.deskAssignment.userId).toBe('usr-1');
    const refreshed = (await read()).d.references[14].newsState;
    expect(refreshed.changes).toContain('العنوان');
    selected[14].version = refreshed.current.version;
    const receiver = db.getRow('users', 'usr-6')!;
    db.writeRow('users', receiver.id, { ...receiver.d, customPermissions: ['!news.edit_own', '!news.edit_any'] }, receiver.p, null);
    await accept(selected).expect(403);
    db.writeRow('users', receiver.id, receiver.d, receiver.p, null);
    await accept(selected).expect(200);
    await accept(selected).expect(200);
    await accept([selected[0]], colleague, 'usr-3').expect(409);
    for (const { id } of selected) {
      const current = db.getRow('news', id)!.d;
      expect(current).toMatchObject({ authorId: 'usr-3', internalNotes: 'متابعة المصدر', status: 'IN_PROGRESS',
        deskAssignment: { userId: 'usr-6' }, deskReceipt: { userId: 'usr-6' } });
      expect(current.workflowLogs.map((log: { action: string }) => log.action)).toEqual(['DESK_ASSIGNED','DESK_RECEIVED']);
    }
    expect(db.getRow('news', all[15].id)!.d.deskAssignment.userId).toBe('usr-1');
    const done = await read();
    expect(done.receipts).toHaveLength(1);
    expect(done.d.references[0]).toMatchObject({ note: 'تحقق من الموعد', dueAt: end,
      newsState: { canAccept: false, atPublication: { ownerId:'usr-1', acceptance: { userId: 'usr-6' } }, current: { ownerId:'usr-6' } } });
    await accept([all[15]], colleague, 'usr-3').expect(200);
    expect((await read()).receipts).toHaveLength(1);

    const task = { id: 'item-for-receipt', title: 'مراجعة التغطية', status: 'TODO', assigneeId: 'usr-6' };
    db.writeRow('tasks', task.id, task, 0, null);
    const five = refs.slice(20, 25);
    const mixed = { ...draft, id: 'mixed-incoming', references: [...five, { collection: 'tasks', id: task.id, note: '' }] };
    const mixedPath = base + '/' + mixed.id;
    const written = (await issue.post(base).set(headers).send(mixed).expect(200)).body.row;
    await issue.post(mixedPath + '/publish').set(headers).send({ baseV: written.v }).expect(200);
    const ack = (taskIds: string[]) => incoming.post(mixedPath + '/acknowledge').set(headers).send({ taskIds });
    await ack(['unrelated-task']).expect(403);
    await ack([task.id]).expect(200);
    await ack([task.id]).expect(200);
    await incoming.post(mixedPath + '/news/accept').set({ ...headers, 'X-Madar-Actor': 'usr-6', 'X-Madar-Workspace': db.dbId })
      .send({ items: all.slice(20, 22) }).expect(200);
    const checked = (await incoming.get(mixedPath).expect(200)).body.row;
    expect(checked.receipts).toMatchObject([{ userId: 'usr-6', taskIds: [task.id] }]);
    expect(checked.d.references.slice(2, 5).map((ref: any) => ref.newsState.current.ownerId)).toEqual(['usr-1', 'usr-1', 'usr-1']);
    expect(checked.d.references.filter((ref: any) => ref.offerNews && !ref.newsState.atPublication.acceptance)).toHaveLength(3);
    expect(db.getRow('tasks', task.id)?.d.status).toBe('TODO');
  } finally { server.close(); }
}, 30000);
