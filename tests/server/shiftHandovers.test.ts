import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
let server: Awaited<ReturnType<typeof createTestServer>>;
let author: Awaited<ReturnType<typeof loginAgent>>;
let recipient: typeof author;
let manager: typeof author;
let authorId: string;
let recipientId: string;
const draft = (id: string, extra = {}) => ({ id, schemaVersion: 1, departmentId: 'newsroom', sourceDate: '2026-10-11', sourceShift: 'MORNING', recipientDate: '2026-10-11', recipientShift: 'EVENING', title: 'Shift', note: 'Department note', references: [], ...extra });
const post = (agent: typeof author, url: string, body: any) => agent.post(`/api/v1/shift-handovers${url}`).set('X-NRCS-Client', 'web').send(body);
const patch = (agent: typeof author, id: string, body: any) => agent.patch(`/api/v1/shift-handovers/${id}`).set('X-NRCS-Client', 'web').send(body);
beforeAll(async () => {
  server = await createTestServer();
  author = await loginAgent(server.app, 'journalist@akhbar.tv');
  recipient = await loginAgent(server.app, 'editor@akhbar.tv');
  manager = await loginAgent(server.app, 'admin@akhbar.tv');
  authorId = (await author.get('/api/v1/auth/me')).body.user.id;
  recipientId = (await recipient.get('/api/v1/auth/me')).body.user.id;
});
afterAll(() => server.close());
it('creates a private versioned draft with server actor and denies guessed IDs even to managers', async () => {
  const bad = await post(author, '', { ...draft('forged'), authorId: 'forged', createdAt: 'yesterday' });
  expect(bad.status).toBe(400);
  const created = await post(author, '', draft('private'));
  expect(created.status).toBe(200);
  expect(created.body.row.d.authorId).toBe(authorId);
  expect(created.body.row.d.state).toBe('DRAFT');
  expect((await manager.get('/api/v1/shift-handovers/private')).status).toBe(404);
  expect((await manager.get('/api/v1/shift-handovers')).body.rows.some((r: any) => r.id === 'private')).toBe(false);
  expect((await patch(author, 'private', { draft: draft('private', { title: 'Changed' }), baseV: 999 })).status).toBe(409);
  const saved = await patch(author, 'private', { draft: draft('private', { title: 'Changed' }), baseV: created.body.row.v });
  expect(saved.status).toBe(200);
  const deleted = await author.delete('/api/v1/shift-handovers/private').set('X-NRCS-Client', 'web').send({ baseV: saved.body.row.v });
  expect(deleted.status).toBe(200);
  expect((await post(author, '', draft('private'))).status).toBe(409);
});
it('requires explicit source authorization and view permission, including missing department', async () => {
  expect((await post(author, '', draft('other-dept', { departmentId: 'graphics' }))).status).toBe(403);
  const user = server.db.getRow('users', authorId)!;
  server.db.writeRow('users', authorId, { ...user.d, customPermissions: ['!handover.view'] }, user.p, null);
  expect((await post(author, '', draft('no-view'))).status).toBe(403);
  server.db.writeRow('users', authorId, { ...user.d, departmentId: undefined }, user.p, null);
  expect((await post(author, '', draft('no-department'))).status).toBe(403);
  server.db.writeRow('roster', 'source-roster', { id: 'source-roster', date: '2026-10-11', shift: 'MORNING', departmentId: 'newsroom', userId: authorId }, 0, null);
  expect((await post(author, '', draft('roster-authorized'))).status).toBe(200);
  server.db.deleteRow('roster', 'source-roster', null);
  expect((await post(author, '/roster-authorized/publish', { baseV: 1 })).status).toBe(403);
  server.db.writeRow('users', authorId, user.d, user.p, null);
});
it('lets a cross-department source author confirm publication without revealing the record', async () => {
  const id = 'cross-source-publication';
  const rosterId = 'cross-source-assignment';
  server.db.writeRow('roster', rosterId, { id: rosterId, date: '2026-10-11', shift: 'MORNING', departmentId: 'graphics', userId: authorId }, 0, null);
  try {
    const created = await post(author, '', draft(id, { departmentId: 'graphics' }));
    expect(created.status).toBe(200);
    const statusUrl = `/api/v1/shift-handovers/${id}/publication-status`;
    expect((await author.get(statusUrl)).body).toEqual({ published: false });
    expect((await post(author, `/${id}/publish`, { baseV: created.body.row.v })).status).toBe(200);
    expect((await author.get(`/api/v1/shift-handovers/${id}`)).status).toBe(404);
    expect((await author.get(statusUrl)).body).toEqual({ published: true });
    expect((await recipient.get(statusUrl)).status).toBe(404);
  } finally {
    server.db.deleteRow('roster', rosterId, null);
  }
  expect((await author.get(`/api/v1/shift-handovers/${id}/publication-status`)).status).toBe(404);
});
it('publishes immutably and creates an explicitly linked correction with its own author', async () => {
  const created = await post(author, '', draft('published'));
  expect(created.status).toBe(200);
  expect((await post(author, '/published/publish', { baseV: 999 })).status).toBe(409);
  const published = await post(author, '/published/publish', { baseV: created.body.row.v });
  expect(published.status).toBe(200);
  expect(published.body.row.d.publishedAt).toBeTruthy();
  expect((await patch(author, 'published', { draft: draft('published'), baseV: published.body.row.v })).status).toBe(409);
  expect((await author.delete('/api/v1/shift-handovers/published').set('X-NRCS-Client', 'web').send({ baseV: published.body.row.v })).status).toBe(409);
  const correction = await post(manager, '', draft('correction', { supersedesId: 'published' }));
  expect(correction.status).toBe(200);
  expect(correction.body.row.d.authorId).not.toBe(authorId);
  expect(correction.body.row.receipts).toEqual([]);
  expect((await post(manager, '', draft('bad-correction', { departmentId: 'graphics', supersedesId: 'published' }))).status).toBe(403);
});
it('preserves the publication snapshot after edits and hides it on permission withdrawal', async () => {
  const { db } = server;
  const id = 'news-snapshot-qa';
  db.writeRow('news', id, { id, title: 'Original headline', status: 'UNDER_REVIEW' }, 0, null);
  const made = await post(author, '', draft('fixed-brief', { references: [{ collection: 'news', id, note: '' }] }));
  const published = await post(author, '/fixed-brief/publish', { baseV: made.body.row.v });
  expect(published.status).toBe(200);
  db.writeRow('news', id, { id, title: 'New headline', status: 'APPROVED' }, 0, null);
  const read = async () => (await author.get('/api/v1/shift-handovers/fixed-brief').expect(200)).body.row.d;
  const visible = await read();
  expect(visible.publicationDigest).toBe(published.body.row.d.publicationDigest);
  expect(visible.references[0]).toMatchObject({ title: 'New headline', atPublication: { title: 'Original headline', status: 'UNDER_REVIEW' } });
  const user = db.getRow('users', authorId)!;
  try {
    db.writeRow('users', authorId, { ...user.d, customPermissions: ['!news.view'] }, user.p, null);
    expect((await read()).references).toEqual([{ available: false }]);
  } finally { db.writeRow('users', authorId, user.d, user.p, null); }
});
it('projects hidden references in list detail and version conflicts without target metadata', async () => {
  server.db.writeRow('news', 'secret-reference', { id: 'secret-reference', title: 'Secret title' }, 0, null);
  const made = await post(author, '', draft('projection', { references: [{ collection: 'news', id: 'secret-reference', note: 'Secret note' }] }));
  expect(made.status).toBe(200);
  const user = server.db.getRow('users', authorId)!;
  server.db.writeRow('users', authorId, { ...user.d, customPermissions: ['!news.view'] }, user.p, null);
  for (const response of [await author.get('/api/v1/shift-handovers/projection'), await patch(author, 'projection', { draft: draft('projection'), baseV: 999 })]) {
    expect(JSON.stringify(response.body)).not.toContain('secret-reference');
    expect(JSON.stringify(response.body)).not.toContain('Secret');
    expect((response.body.row || response.body.current).d.references).toEqual([{ available: false }]);
  }
  server.db.writeRow('users', authorId, user.d, user.p, null);
});
it('never exposes server-only collections through generic bootstrap changes or mutation conflicts', async () => {
  const rev = server.db.currentRev();
  server.db.writeRow('handoverReceipts', 'hidden-receipt', { id: 'hidden-receipt', note: 'secret receipt' }, 0, null);
  server.db.deleteRow('handoverReceipts', 'hidden-receipt', null);
  const bootstrap = await manager.get('/api/v1/data');
  expect(bootstrap.body.collections.shiftHandovers).toEqual([]);
  expect(bootstrap.body.collections.handoverReceipts).toEqual([]);
  const changes = await manager.get(`/api/v1/data/changes?since=${rev}`);
  expect(changes.body.changes.filter((r: any) => ['shiftHandovers', 'handoverReceipts'].includes(r.c))).toEqual([]);
  for (const c of ['shiftHandovers', 'handoverReceipts']) for (const op of ['upsert', 'delete']) {
    const res = await manager.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{ c, op, id: c === 'shiftHandovers' ? 'published' : 'hidden-receipt', baseV: 999, d: {} }] });
    expect(res.body.results[0].code).toBe('FORBIDDEN');
    expect(res.body.results[0]).not.toHaveProperty('current');
  }
});
it('reading never acknowledges and explicit receipts require recipient membership and forbid self receipt', async () => {
  expect((await recipient.get('/api/v1/shift-handovers/published')).body.row.receipts).toEqual([]);
  expect((await post(recipient, '/published/acknowledge', { note: '' })).status).toBe(403);
  for (const id of [authorId, recipientId]) server.db.writeRow('roster', `incoming-${id}`, { id: `incoming-${id}`, date: '2026-10-11', shift: 'EVENING', departmentId: 'newsroom', userId: id }, 0, null);
  expect((await post(author, '/published/acknowledge', { note: '' })).status).toBe(403);
  expect((await post(recipient, '/published/acknowledge', { note: '', userId: authorId })).status).toBe(400);
  expect((await post(recipient, '/published/acknowledge', { note: 'a'.repeat(501) })).status).toBe(400);
  const first = await post(recipient, '/published/acknowledge', { note: 'Received' });
  expect(first.status).toBe(200);
  const again = await post(recipient, '/published/acknowledge', { note: 'Do not overwrite' });
  expect(again.body.receipt).toEqual(first.body.receipt);
  const events = server.db.listCollection('auditLogs').filter(e => e.d.targetId === 'published' &&
    ['SHIFT_HANDOVER_PUBLISH', 'SHIFT_HANDOVER_RECEIPT'].includes(e.d.actionType));
  const signature = first.body.row.d.publicationDigest;
  expect(signature).toMatch(/^[a-f0-9]{64}$/);
  expect(events).toHaveLength(2);
  expect(events.every(e => e.d.details.includes(signature))).toBe(true);
  expect(events.find(e => e.d.actionType === 'SHIFT_HANDOVER_RECEIPT')!.d.userId).toBe(recipientId);
  expect((await recipient.get('/api/v1/shift-handovers/published')).body.row.receipts).toHaveLength(1);
  server.db.deleteRow('roster', `incoming-${recipientId}`, null);
  expect((await post(recipient, '/published/acknowledge', { note: '' })).status).toBe(403);
  expect(server.db.listCollection('handoverReceipts').filter(r => r.d.publicationId === 'published')).toHaveLength(1);
  expect((await manager.get('/api/v1/shift-handovers/correction')).body.row.receipts).toEqual([]);
});
it('recipient roster grants cross-department published reads and removal revokes them', async () => {
  const crew = await loginAgent(server.app, 'crew@akhbar.tv');
  const userId = (await crew.get('/api/v1/auth/me')).body.user.id;
  expect((await crew.get('/api/v1/shift-handovers/published')).status).toBe(404);
  server.db.writeRow('roster', 'cross-recipient', { id: 'cross-recipient', departmentId: 'newsroom', date: '2026-10-11', shift: 'EVENING', userId }, 0, null);
  expect((await crew.get('/api/v1/shift-handovers/published')).status).toBe(200);
  server.db.deleteRow('roster', 'cross-recipient', null);
  expect((await crew.get('/api/v1/shift-handovers/published')).status).toBe(404);
});

it('supports a named recipient without a roster and projects current card work only while authorized', async () => {
  const crew = await loginAgent(server.app, 'crew@akhbar.tv');
  const userId = (await crew.get('/api/v1/auth/me')).body.user.id;
  const user = server.db.getRow('users', userId)!;
  const cardId = 'handover-linked-card';
  server.db.writeRow('productionCards', cardId, {
    id: cardId, status: 'OPEN', title: 'لقاء ميداني', dueAt: '2035-12-12T16:00:00Z',
    steps: [
      { id: 'shot', title: 'تصريح التصوير', type: 'edit', status: 'BLOCKED', dueAt: '2035-12-12T14:00:00Z', blockedReason: 'انتظار تصريح التصوير' },
      { id: 'review', title: 'مراجعة التغطية', type: 'edit', status: 'IN_REVIEW' },
    ],
    log: [{ id: 'info', kind: 'NOTE', at: '2035-12-12T13:00:00Z', text: 'وصل المراسل إلى الموقع' }],
  }, 0, null);
  const id = 'named-handover';
  const input = draft(id, { recipientUserId: userId, references: [{ collection: 'productionCards', id: cardId, note: 'للمتابعة' }] });
  expect((await post(author, '', draft('self-handover', { recipientUserId: authorId }))).status).toBe(400);
  const made = await post(author, '', input);
  expect(made.status).toBe(200);
  expect((await crew.get(`/api/v1/shift-handovers/${id}`)).status).toBe(404);
  expect((await post(author, `/${id}/publish`, { baseV: made.body.row.v })).status).toBe(200);
  try {
    server.db.writeRow('users', userId, { ...user.d, customPermissions: ['cards.view', 'handover.view', 'news.view'] }, user.p, null);
    const seen = await crew.get(`/api/v1/shift-handovers/${id}`);
    expect(seen.status).toBe(200);
    expect(seen.body.row.canAcknowledge).toBe(true);
    expect(seen.body.row.d.references[0].work).toMatchObject({ openSteps: 2, nearestDueAt: '2035-12-12T14:00:00Z', latestUpdate: 'وصل المراسل إلى الموقع',
      openWork: ['تصريح التصوير', 'مراجعة التغطية'],
      openWorkDetails: [{ title: 'تصريح التصوير', status: 'BLOCKED' }, { title: 'مراجعة التغطية', status: 'IN_REVIEW' }],
    });
    expect(seen.body.row.d.references[0].work.decision).toContain('انتظار تصريح التصوير');
    expect((await post(crew, `/${id}/acknowledge`, {})).status).toBe(200);
    server.db.writeRow('users', userId, { ...user.d, customPermissions: ['!cards.view'] }, user.p, null);
    const masked = await crew.get(`/api/v1/shift-handovers/${id}`);
    expect(masked.body.row.d.references).toEqual([{ available: false }]);
    expect(JSON.stringify(masked.body)).not.toContain(cardId);
  } finally {
    server.db.writeRow('users', userId, user.d, user.p, null);
  }
});

it('isolates non-roster managers across unlinked stations for reading and reminders', async () => {
  const isolated = await createTestServer();
  try {
    const settings = isolated.db.getRow('settings', 'singleton')!;
    isolated.db.writeRow('settings', settings.id, {
      ...settings.d,
      stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] }],
    }, settings.p, null);
    const editorUser = isolated.db.listCollection('users').find(r => r.d.email === 'editor@akhbar.tv')!;
    const producerUser = isolated.db.listCollection('users').find(r => r.d.email === 'producer@akhbar.tv')!;
    const journalistUser = isolated.db.listCollection('users').find(r => r.d.email === 'journalist@akhbar.tv')!;
    isolated.db.writeRow('users', editorUser.id, { ...editorUser.d, stationId: 'beirut', departmentId: 'newsroom' }, editorUser.p, null);
    isolated.db.writeRow('users', producerUser.id, {
      ...producerUser.d,
      stationId: 'gaza',
      departmentId: 'production',
      customPermissions: ['handover.view', 'handover.manage'],
    }, producerUser.p, null);
    isolated.db.writeRow('users', journalistUser.id, {
      ...journalistUser.d,
      stationId: 'gaza',
      departmentId: 'newsroom',
      customPermissions: ['handover.view', 'handover.manage'],
    }, journalistUser.p, null);

    const beirutAuthor = await loginAgent(isolated.app, 'editor@akhbar.tv');
    const gazaCrossDeptManager = await loginAgent(isolated.app, 'producer@akhbar.tv');
    const gazaSameDeptManager = await loginAgent(isolated.app, 'journalist@akhbar.tv');
    const created = await post(beirutAuthor, '', draft('station-iso-1'));
    expect(created.status).toBe(200);
    await post(beirutAuthor, '/station-iso-1/publish', { baseV: created.body.row.v }).expect(200);

    expect((await beirutAuthor.get('/api/v1/shift-handovers/station-iso-1')).status).toBe(200);
    expect((await gazaCrossDeptManager.get('/api/v1/shift-handovers/station-iso-1')).status).toBe(404);
    expect((await post(gazaCrossDeptManager, '/station-iso-1/remind', {})).status).toBe(404);
    expect((await gazaCrossDeptManager.get('/api/v1/shift-handovers')).body.rows.some((r: { id: string }) => r.id === 'station-iso-1')).toBe(false);

    const sameDeptRead = await gazaSameDeptManager.get('/api/v1/shift-handovers/station-iso-1');
    expect(sameDeptRead.status).toBe(200);
    expect(sameDeptRead.body.row.canRemind).toBe(false);
    expect(sameDeptRead.body.row.lastReminderAt).toBeUndefined();
    expect((await post(gazaSameDeptManager, '/station-iso-1/remind', {})).status).toBe(403);
  } finally {
    isolated.close();
  }
});
