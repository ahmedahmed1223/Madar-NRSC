import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { sendDueDeskEscalations } from '../../src/server/fieldDeskRouting';
import { fieldDispatchFingerprint } from '../../src/shared/fieldDispatch';

type TestServer = Awaited<ReturnType<typeof createTestServer>>;
type Client = Awaited<ReturnType<typeof loginAgent>>;
const minute = 60_000;

async function fixture(server: TestServer, duty = 2, policy = 'auto') {
  const { db, app } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d, defaultTimezone: 'UTC',
    editorialByStation: { gaza: { deskDutyPolicy: policy, deskBackupId: 'usr-7', deskChiefId: 'usr-8',
      deskBackupMinutes: 1, deskChiefMinutes: 4 } } }, settings.p, null);
  const reporters = ['usr-3', 'usr-4', 'usr-5', 'usr-6', 'usr-10'];
  const editors = ['usr-2', 'usr-1', 'usr-7', 'usr-8', 'usr-9', 'usr-extra', 'usr-other'];
  const editor = db.getRow('users', editors[0])!.d;
  for (const id of [...reporters, ...editors]) {
    const row = db.getRow('users', id);
    db.writeRow('users', id, { ...(row?.d ?? { ...editor, email: id + '@example.test' }), id, isActive: true,
      fullName: 'عضو ' + id, customRoleId: undefined, role: reporters.includes(id) ? 'REPORTER' : 'EDITOR',
      departmentId: 'newsroom', stationId: id === 'usr-other' ? 'beirut' : 'gaza' }, row?.p ?? 100, null);
  }
  const start = new Date(Date.now() - 30 * minute).toISOString();
  const end = new Date(Date.now() + 30 * minute).toISOString();
  for (const userId of [...editors.slice(0, duty), 'usr-other']) {
    const id = 'duty-' + userId;
    db.writeRow('roster', id, { id, departmentId: 'newsroom', userId, date: start.slice(0, 10),
      startTime: start.slice(11, 16), endTime: end.slice(11, 16), shift: 'MORNING' }, 0, null);
  }
  const clients = new Map<string, Client>();
  const client = async (id: string) => {
    if (!clients.has(id)) clients.set(id, await loginAgent(app, db.getRow('users', id)!.d.email));
    return clients.get(id)!;
  };
  const recipients = (id: string) => db.listCollection('notifications').filter(row => row.d.linkUrl === '/news/' + id && row.d.urgent)
    .map(row => row.d.userId).sort();
  return { client, reporters, editors, recipients };
}

function dispatch(id: string, authorId = 'usr-6') {
  const at = '2024-01-01T00:00:00Z';
  return {
    id, title: 'عاجل تجريبي من الميدان', summary: 'سطر ميداني ' + id, content: '', priority: 'URGENT' as const,
    authorId, breakingRequest: { byId: authorId, byName: 'عضو ' + authorId, at }, status: 'UNDER_REVIEW' as const,
    isBreaking: false, eventDate: at, workflowLogs: [], createdAt: at, updatedAt: at,
    fieldDispatchFingerprint: 'spoof',
  };
}

async function save(agent: Client, item: { id: string }, baseV?: number) {
  const response = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
    .send({ ops: [{ c: 'news', op: 'upsert', id: item.id, d: item, baseV }] });
  expect(response.status).toBe(200);
  if (response.body.results[0].code !== 'CONFLICT') expect(response.body.results[0], response.body.results[0].message).toMatchObject({ ok: true });
  return response.body.results[0];
}

it('M038 hands overdue dispatch to one on-duty backup and awaits explicit receipt', async () => {
  const server = await createTestServer();
  try {
    const { client } = await fixture(server, 3);
    const row = (await save(await client('usr-6'), dispatch('nws-overdue'))).row;
    const due = Date.parse(row.d.breakingRequest.at) + minute;
    expect(sendDueDeskEscalations(server.db, due)).toBe(0);
    expect(sendDueDeskEscalations(server.db, due)).toBe(0);
    const assigned = server.db.getRow('news', row.id)!;
    expect(assigned.d.deskAssignment).toMatchObject({ userId: 'usr-7', reason: expect.stringContaining('مهلة') });
    const reminders = server.db.listCollection('notifications').filter(n => n.d.userId === 'usr-7' && n.d.linkUrl === '/news/' + row.id);
    expect(reminders).toHaveLength(1);
    expect(reminders[0].d.title).toContain('انتهت المهلة');
    expect(assigned.d.deskReceipt).toBeUndefined();
    expect(assigned.d.workflowLogs.filter((l: { action: string }) => l.action === 'DESK_ASSIGNED')).toHaveLength(1);
    const accepted = await save(await client('usr-7'), { ...assigned.d, deskReceipt: { userId: 'usr-7' } }, assigned.v);
    expect(accepted.ok).toBe(true);
    expect(sendDueDeskEscalations(server.db, due + 4 * minute)).toBe(0);
  } finally { server.close(); }
});
it('M01/E05 · two on-duty editors out of six, backup then chief once, receipt halts escalation', async () => {
  const server = await createTestServer();
  try {
    const { client, recipients } = await fixture(server);
    const reporter = await client('usr-6');
    const dispatchA = (await save(reporter, dispatch('nws-duty-a'))).row;
    const dispatchB = (await save(reporter, dispatch('nws-duty-b'))).row;
    expect(recipients(dispatchA.id)).toEqual(['usr-1', 'usr-2']);
    const start = Date.parse(dispatchB.d.breakingRequest.at);
    expect(sendDueDeskEscalations(server.db, start + 30_000)).toBe(0);
    expect(sendDueDeskEscalations(server.db, start + minute)).toBe(2);
    expect(sendDueDeskEscalations(server.db, start + minute)).toBe(0);
    expect(recipients(dispatchA.id)).toEqual(['usr-1', 'usr-2', 'usr-7']);
    const accepted = await save(await client('usr-2'), { ...dispatchA.d, deskReceipt: { userId: 'usr-2' } }, dispatchA.v);
    expect(accepted.ok).toBe(true);
    expect(sendDueDeskEscalations(server.db, start + 4 * minute)).toBe(1);
    expect(sendDueDeskEscalations(server.db, start + 5 * minute)).toBe(0);
    expect(recipients(dispatchA.id)).toEqual(['usr-1', 'usr-2', 'usr-7']);
    expect(recipients(dispatchB.id)).toEqual(['usr-1', 'usr-2', 'usr-7', 'usr-8']);
  } finally { server.close(); }
});

it('E05 · assignment alone is not a receipt and escalation does not reassign the story', async () => {
  const server = await createTestServer();
  try {
    const { client, recipients } = await fixture(server);
    const row = (await save(await client('usr-6'), dispatch('nws-assigned-duty'))).row;
    const assigned = await save(await client('usr-1'), { ...row.d, deskAssignment: { userId: 'usr-2' } }, row.v);
    expect(assigned.ok).toBe(true);
    expect(sendDueDeskEscalations(server.db, Date.now() + 6 * minute)).toBe(2);
    expect(recipients(row.id)).toEqual(['usr-1', 'usr-2', 'usr-7', 'usr-8']);
    expect(server.db.getRow('news', row.id)?.d.deskAssignment.userId).toBe('usr-2');
  } finally { server.close(); }
});

it('M01 · rechecks station and eligibility at escalation and skips previously notified users', async () => {
  const server = await createTestServer();
  try {
    const { client, recipients } = await fixture(server, 3);
    const saved = (await save(await client('usr-6'), dispatch('nws-revoked'))).row;
    const { db } = server;
    const chief = db.getRow('users', 'usr-8')!;
    db.writeRow('users', chief.id, { ...chief.d, stationId: 'beirut' }, chief.p, null);
    expect(sendDueDeskEscalations(db, Date.now() + 6 * minute)).toBe(0);
    expect(recipients(saved.id)).toEqual(['usr-1', 'usr-2', 'usr-7']);
  } finally { server.close(); }
});

it.each([['required', 0], ['auto', 6]] as const)('M01 · no roster policy %s', async (policy, count) => {
  const server = await createTestServer();
  try {
    const { client, recipients } = await fixture(server, 0, policy);
    const row = (await save(await client('usr-6'), dispatch('nws-empty'))).row;
    expect(row.d.deskAlertCount).toBe(count);
    expect(recipients(row.id)).toHaveLength(count);
  } finally { server.close(); }
});

it('M05/E03 · original receipt survives a desk rewrite and a fresh request clock, differing reports conflict', async () => {
  const server = await createTestServer();
  try {
    const { client, recipients } = await fixture(server);
    const reporter = await client('usr-6');
    const first = dispatch('nws-replay');
    const row = (await save(reporter, first)).row;
    const fingerprint = fieldDispatchFingerprint(first);
    expect(row.d.fieldDispatchFingerprint).toBe(fingerprint);
    const edit = await save(await client('usr-2'), { ...row.d, title: 'عنوان الديسك الجديد',
      content: 'تحرير الخبر من غرفة الأخبار', fieldDispatchFingerprint: 'changed' }, row.v);
    expect(edit.ok).toBe(true);
    const lock = 'news:' + first.id;
    server.db.writeRow('editLocks', lock, { id: lock, userId: 'usr-2', expiresAt: new Date(Date.now() + minute).toISOString() }, 0, null);
    const retry = { ...first, eventDate: new Date().toISOString() };
    expect(await save(reporter, retry)).toMatchObject({ ok: true,
      row: { v: edit.row.v, d: { title: 'عنوان الديسك الجديد', fieldDispatchFingerprint: fingerprint } } });
    const other = { ...retry, summary: 'تصحيح مختلف' };
    expect(await save(reporter, other)).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(recipients(first.id)).toEqual(['usr-1', 'usr-2']);
  } finally { server.close(); }
});

it('E02 · five updates to one rewritten story stay separate, original reporter only, even on retry', async () => {
  const server = await createTestServer();
  try {
    const { client } = await fixture(server);
    const reporter = await client('usr-6');
    const row = (await save(reporter, dispatch('nws-updates'))).row;
    const editor = await client('usr-2');
    const receipt = (await save(editor, { ...row.d, deskReceipt: { userId: 'usr-2' } }, row.v)).row;
    const edited = (await save(editor, {
      ...receipt.d, title: 'صياغة الديسك الجديدة', content: 'هذا نص الخبر بعد تحديث المحرر',
    }, receipt.v)).row;
    const updates = Array.from({ length: 5 }, (_, n) => ({
      id: 'field-followup-' + n, target: { kind: 'news', id: row.id, title: row.d.title },
      text: 'تحديث ميداني ' + n, mentions: [], fieldUpdate: { title: 'عنوان التحديث ' + n, locationName: '', mediaIds: [] },
    }));
    const submit = async (actor: Client, items: typeof updates) => {
      const response = await actor.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
        .send({ ops: items.map(item => ({ c: 'comments', op: 'upsert', id: item.id, d: item })) });
      expect(response.status).toBe(200);
      return response.body.results;
    };
    for (let i = 0; i < 2; i++) {
      const results = await submit(reporter, updates);
      expect(results).toHaveLength(5);
      for (const result of results) expect(result, result.message).toMatchObject({ ok: true });
    }
    const unrelated = await submit(await client('usr-5'), [{ ...updates[0], id: 'field-unrelated' }]);
    expect(unrelated[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const stored = server.db.listCollection('comments').filter(r => r.d.target.id === row.id);
    expect(stored).toHaveLength(5);
    expect(stored.map(r => r.d.text).sort()).toEqual(updates.map(item => item.text));
    expect(stored.every(r => r.d.authorId === 'usr-6')).toBe(true);
    const alerts = server.db.listCollection('notifications').filter(r => r.d.linkUrl === '/news/' + row.id &&
      r.d.title.startsWith('تحديث ميداني من'));
    expect(alerts).toHaveLength(5);
    expect(alerts.every(r => r.d.userId === 'usr-2')).toBe(true);
    expect(server.db.getRow('news', row.id)).toMatchObject({ v: edited.v, d: { title: edited.d.title, content: edited.d.content } });
  } finally { server.close(); }
});

it('E01 · five concurrent reporters and 20 alerts reach all three duty editors exactly once across retries', async () => {
  const server = await createTestServer();
  try {
    const { client, reporters, recipients } = await fixture(server, 3);
    const agents = await Promise.all(reporters.map(client));
    const items = Array.from({ length: 20 }, (_, n) => dispatch('nws-rush-' + n, reporters[n % reporters.length]));
    const send = () => Promise.all(items.map((item, n) => save(agents[n % agents.length], item)));
    const [batch, replay] = await Promise.all([send(), send()]);
    expect([...batch, ...replay].every(row => row.ok)).toBe(true);
    expect(server.db.listCollection('news').filter(row => row.id.startsWith('nws-rush-'))).toHaveLength(20);
    for (const item of items) expect(recipients(item.id)).toEqual(['usr-1', 'usr-2', 'usr-7']);
  } finally { server.close(); }
});
