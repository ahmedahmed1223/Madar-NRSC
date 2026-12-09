import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const route = '/api/v1/shift-handovers';
const date = '2026-10-21';
const shift = 'EVENING';
const publicationId = 'roster-replacement';
const fullRoute = `${route}/${publicationId}`;
type Agent = Awaited<ReturnType<typeof loginAgent>>;

const post = (agent: Agent, path: string, data: Record<string, unknown>) =>
  agent.post(path).set('X-NRCS-Client', 'web').send(data);

it('roster replacement gets a new receipt without receiving an out-of-scope historic identity', async () => {
  const server = await createTestServer();
  try {
    const author = await loginAgent(server.app, 'editor@akhbar.tv');
    const manager = await loginAgent(server.app, 'admin@akhbar.tv');
    const past = await loginAgent(server.app, 'journalist@akhbar.tv');
    const substitute = await loginAgent(server.app, 'crew@akhbar.tv');
    const authorId = (await author.get('/api/v1/auth/me')).body.user.id;
    const pastId = (await past.get('/api/v1/auth/me')).body.user.id;
    const substituteId = (await substitute.get('/api/v1/auth/me')).body.user.id;
    const associate = (id: string, stationId: string) => {
      const account = server.db.getRow('users', id)!;
      server.db.writeRow('users', id, { ...account.d, stationId }, account.p, null);
    };
    const settings = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', settings.id, {
      ...settings.d,
      stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] }],
    }, settings.p, null);
    associate(authorId, 'beirut');
    associate(pastId, 'beirut');
    associate(substituteId, 'gaza');

    const roster = (id: string, userId: string) =>
      server.db.writeRow('roster', id, { id, departmentId: 'newsroom', date, shift, userId }, 0, null);
    roster('prior-entrant', pastId);
    const created = await post(author, route, {
      id: publicationId, schemaVersion: 1, departmentId: 'newsroom', title: 'تسليم الورديات', note: '',
      sourceDate: date, sourceShift: 'MORNING', recipientDate: date, recipientShift: shift, references: [],
    });
    expect(created.status).toBe(200);
    expect((await post(author, `${fullRoute}/publish`, { baseV: created.body.row.v })).status).toBe(200);
    const historic = await post(past, `${fullRoute}/acknowledge`, { note: 'ملاحظة الاستلام السابقة' });
    expect(historic.status).toBe(200);
    expect((await substitute.get(fullRoute)).status).toBe(404);
    roster('incoming-substitute', substituteId);
    const whileBothAssigned = await substitute.get(fullRoute);
    expect(whileBothAssigned.body.row.recipients).toEqual([expect.objectContaining({ userId: substituteId, received: false })]);
    expect(whileBothAssigned.body.row.receipts).toEqual([]);
    expect(JSON.stringify(whileBothAssigned.body)).not.toContain(historic.body.receipt.userName);
    expect(JSON.stringify(whileBothAssigned.body)).not.toContain(historic.body.receipt.note);

    server.db.deleteRow('roster', 'prior-entrant', null);
    const list = await substitute.get(route);
    const projected = list.body.rows.find((r: { id: string }) => r.id === publicationId);
    expect(projected.canAcknowledge).toBe(true);
    expect(projected.recipients).toEqual([expect.objectContaining({ userId: substituteId, received: false })]);
    expect(projected.receipts).toEqual([]);
    expect((await post(past, `${fullRoute}/acknowledge`, {})).status).toBe(403);

    expect((await post(manager, `${fullRoute}/remind`, {})).body.sent).toBe(1);
    expect(server.db.listCollection('notifications').filter(row => row.d.linkUrl === `/roster/handover/${publicationId}`)
      .map(row => row.d.userId).sort()).toEqual([pastId, substituteId].sort());

    const next = await post(substitute, `${fullRoute}/acknowledge`, { note: 'تأكيد البديل' });
    expect(next.status).toBe(200);
    expect(next.body.receipt.userId).toBe(substituteId);
    expect(next.body.receipt.id).not.toBe(historic.body.receipt.id);
    expect(next.body.row.recipients).toEqual([expect.objectContaining({ userId: substituteId, received: true })]);
    expect(next.body.row.receipts).toEqual([next.body.receipt]);
    const history = await manager.get(fullRoute);
    expect(history.status).toBe(200);
    expect(history.body.row.receipts).toEqual(expect.arrayContaining([historic.body.receipt, next.body.receipt]));
    expect(history.body.row.receipts).toHaveLength(2);
    expect((await author.get(fullRoute)).body.row.receipts).toEqual([historic.body.receipt]);
    expect((await post(substitute, `${fullRoute}/acknowledge`, { note: 'لا يغير التاريخ' })).body.receipt).toEqual(next.body.receipt);
    expect(server.db.getRow('handoverReceipts', historic.body.receipt.id)?.d).toEqual(historic.body.receipt);
  } finally {
    server.close();
  }
});
