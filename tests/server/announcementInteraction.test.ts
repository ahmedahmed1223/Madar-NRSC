import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { announcementNeedsAcknowledgment, type AnnouncementRecord, type AnnouncementReport } from '../../src/shared/announcements';
import { createTestServer, loginAgent } from '../helpers';

type Agent = Awaited<ReturnType<typeof loginAgent>>;
const root = '/api/v1/announcements';
const headers = { 'X-NRCS-Client': 'web' };
const poll = { kind: 'poll', question: 'أي موعد يناسبك؟', options: ['الصباح', 'المساء'] };
const audience = { kind: 'stations', ids: ['desk-north'] };
const publish = (agent: Agent, interaction?: unknown, presentation?: string) =>
  agent.post(root).set(headers).send({ title: 'اجتماع التحرير', body: 'يرجى المشاركة', audience, interaction, presentation });
const respond = (agent: Agent, id: string, answer: unknown) =>
  agent.post(root + '/' + id + '/respond').set(headers).send({ answer });
const listed = async (agent: Agent, id: string): Promise<AnnouncementRecord | undefined> =>
  (await agent.get(root).expect(200)).body.rows.find((row: AnnouncementRecord) => row.id === id);
const report = async (agent: Agent, id: string): Promise<AnnouncementReport> =>
  (await agent.get(root + '/' + id + '/report').expect(200)).body.data;

for (const engine of process.env.POSTGRES_TEST_URL ? ['sqlite', 'postgresql'] : ['sqlite']) {
  describe('announcement interactions on ' + engine, () => {
    let server: Awaited<ReturnType<typeof createTestServer>>;
    let admin: Agent, author: Agent, recipient: Agent, peer: Agent, outside: Agent;
    const responseAudits = (id: string) => server.db.listCollection('auditLogs')
      .filter(row => row.d.targetId === id && row.d.actionType === 'ANNOUNCEMENT_RESPONSE');
    const receipts = (id: string) => server.db.listCollection('announcementAcks')
      .filter(row => row.d.announcementId === id);

    beforeAll(async () => {
      server = await createTestServer({ DATABASE_ENGINE: engine });
      const { db, app } = server;
      const settings = db.getRow('settings', 'singleton')!;
      db.writeRow('settings', settings.id, { ...settings.d, stations: [
        { id: 'desk-north', name: 'الشمال', isMain: true }, { id: 'desk-south', name: 'الجنوب' },
      ] }, settings.p, null);
      for (const id of ['usr-2', 'usr-3', 'usr-4', 'usr-6']) {
        const user = db.getRow('users', id)!;
        db.writeRow('users', id, { ...user.d, stationId: id === 'usr-4' ? 'desk-south' : 'desk-north',
          ...(id === 'usr-2' || id === 'usr-6' ? { customPermissions: ['announcements.publish'] } : {}),
        }, user.p, null);
      }
      admin = await loginAgent(app, 'admin@akhbar.tv');
      author = await loginAgent(app, 'editor@akhbar.tv');
      recipient = await loginAgent(app, 'journalist@akhbar.tv');
      peer = await loginAgent(app, 'reporter@akhbar.tv');
      outside = await loginAgent(app, 'producer@akhbar.tv');
    }, 30_000);
    afterAll(() => server?.close());

    it('rechecks the selected audience after the eighth answer and sends two reminders exactly once', async () => {
      const { id } = (await publish(author, poll).expect(200)).body.row;
      const row = server.db.getRow('announcements', id)!;
      const ids = Array.from({ length: 10 }, (_, i) => 'reminder-fixture-' + i);
      const answer = (userId: string) => {
        const key = 'ack-' + createHash('sha256').update(JSON.stringify([id, userId])).digest('hex');
        server.db.writeRow('announcementAcks', key, { id: key, announcementId: id, userId, response: { answer: 'الصباح' } }, 0, null);
      };
      try {
        ids.forEach(userId => server.db.writeRow('users', userId, { id: userId, fullName: userId, isActive: true }, 0, null));
        server.db.writeRow('announcements', id, { ...row.d, recipientIds: ids }, row.p, null);
        ids.slice(0, 7).forEach(answer);
        const selected = (await report(author, id)).recipients.filter(person => !person.response).map(person => person.userId);
        expect(selected).toHaveLength(3);
        answer(selected[0]);
        const remind = (agent: Agent) => agent.post(root + '/' + id + '/remind').set(headers).send({ userIds: [...selected, selected[1]] });
        await remind(recipient).expect(403);
        expect((await remind(author).expect(200)).body).toMatchObject({ sent: 2, answered: 1 });
        expect((await remind(author).expect(200)).body).toMatchObject({ sent: 0, alreadySent: 2 });
        expect(server.db.listCollection('notifications').filter(item => item.id.startsWith('announcement-reminder-')).map(item => item.d.userId).sort()).toEqual(selected.slice(1).sort());
      } finally {
        ids.forEach(userId => server.db.deleteRow('users', userId, null));
      }
    });

    it('keeps inbox-only questions available without forcing a popup, including after a response', async () => {
      await publish(author, poll, 'unsupported').expect(400);
      for (const presentation of ['inbox', 'popup', undefined]) {
        const { id } = (await publish(author, poll, presentation).expect(200)).body.row;
        const item = await listed(recipient, id);
        expect(item?.presentation).toBe(presentation);
        expect(announcementNeedsAcknowledgment(item!, 'usr-3')).toBe(presentation !== 'inbox');
        await respond(recipient, id, 'المساء').expect(200);
        const answered = await listed(recipient, id);
        expect(announcementNeedsAcknowledgment(answered!, 'usr-3')).toBe(presentation !== 'inbox');
        expect(answered?.response?.answer).toBe('المساء');
      }
    });

    it('keeps the bell unread on display and clears only the matching notice after deliberate interaction', async () => {
      const { id } = (await publish(author, poll).expect(200)).body.row;
      const read = (userId: string) => server.db.listCollection('notifications').find(row =>
        row.d.userId === userId && row.d.linkUrl === '/announcements/' + id)?.d.isRead;
      await recipient.post(root + '/' + id + '/view').set(headers).send({}).expect(200);
      expect(read('usr-3')).toBe(false);
      await respond(recipient, id, 'المساء').expect(200);
      expect(read('usr-3')).toBe(true);
      expect(read('usr-6')).toBe(false);
      await peer.post(root + '/' + id + '/open').set(headers).send({}).expect(200);
      expect(read('usr-6')).toBe(true);
    });

    it('keeps one editable vote per recipient and preserves independent open and acknowledgement times', async () => {
      const { row } = (await publish(author, poll).expect(200)).body;
      const id = row.id;
      expect(row.interaction).toEqual(poll);
      expect(await listed(recipient, id)).toMatchObject({ interaction: poll, isRecipient: true });
      await respond(recipient, id, 'الظهر').expect(400);
      expect(receipts(id)).toHaveLength(0);
      const first = (await respond(recipient, id, 'الصباح').expect(200)).body.response;
      expect(first).toEqual({ answer: 'الصباح', respondedAt: expect.any(String) });
      const initial = await report(author, id);
      expect(initial).toMatchObject({ total: 2, interaction: poll, displayed: 1, opened: 1, responded: 1, acknowledged: 0 });
      const reader = initial.recipients.find(item => item.userId === 'usr-3')!;
      expect(reader).toMatchObject({ displayedAt: expect.any(String), openedAt: expect.any(String), response: first });
      expect(reader.acknowledgedAt).toBeUndefined();
      const [before] = receipts(id);
      expect((await respond(recipient, id, 'الصباح').expect(200)).body.response).toEqual(first);
      expect(receipts(id)).toEqual([before]);
      expect(responseAudits(id)).toHaveLength(1);
      const { acknowledgedAt } = (await recipient.post(root + '/' + id + '/ack').set(headers).send({}).expect(200)).body;
      expect(acknowledgedAt).toEqual(expect.any(String));
      expect((await listed(recipient, id))?.response).toEqual(first);
      const changed = (await respond(recipient, id, 'المساء').expect(200)).body.response;
      expect(changed).toEqual({ answer: 'المساء', respondedAt: expect.any(String) });
      expect(receipts(id)).toHaveLength(1);
      expect(receipts(id)[0].id).toBe(before.id);
      expect(responseAudits(id)).toHaveLength(2);
      const updated = await report(admin, id);
      expect(updated).toMatchObject({ responded: 1, acknowledged: 1 });
      expect(updated.recipients.find(item => item.userId === 'usr-3')).toMatchObject({
        response: changed, acknowledgedAt, openedAt: reader.openedAt, displayedAt: reader.displayedAt,
      });
      await respond(peer, id, 'الصباح').expect(200);
      expect((await report(author, id)).responded).toBe(2);
      expect((await listed(recipient, id))?.response).toEqual(changed);
    });

    for (const kind of ['issue', 'suggestion', 'feedback']) {
      it('limits ' + kind + ' answers to the sender and authorized report, including sync and audit', async () => {
        const interaction = { kind, question: 'ما الذي يحتاج إلى تحسين؟' };
        const { id } = (await publish(author, interaction).expect(200)).body.row;
        const answer = 'إجابة خاصة بفريق الشمال ' + kind;
        expect(await listed(outside, id)).toBeUndefined();
        for (const agent of [outside, admin, author]) await respond(agent, id, answer).expect(404);
        for (const invalid of ['', '   ', 'س'.repeat(2001), 10, null]) await respond(recipient, id, invalid).expect(400);
        expect(receipts(id)).toHaveLength(0);
        expect(responseAudits(id)).toHaveLength(0);
        const { response } = (await respond(recipient, id, answer).expect(200)).body;
        expect(response.answer).toBe(answer);
        expect(await listed(recipient, id)).toMatchObject({ response, interaction });
        expect(await listed(recipient, id)).not.toHaveProperty('respondedCount');
        const other = await listed(peer, id);
        expect(other).toBeDefined();
        expect(other).not.toHaveProperty('response');
        expect(other).not.toHaveProperty('respondedCount');
        for (const agent of [peer, recipient]) await agent.get(root + '/' + id + '/report').expect(403);
        for (const agent of [author, admin]) {
          const listRow = await listed(agent, id);
          expect(listRow?.respondedCount).toBe(1);
          expect(listRow).not.toHaveProperty('response');
          const data = await report(agent, id);
          expect(data).toMatchObject({ responded: 1, acknowledged: 0, interaction });
          expect(data.recipients.find(item => item.userId === 'usr-3')?.response).toEqual(response);
          expect(data.recipients.find(item => item.userId === 'usr-6')?.response).toBeUndefined();
        }
        expect(responseAudits(id).map(row => row.d.userId)).toEqual(['usr-3']);
        expect(JSON.stringify(responseAudits(id))).not.toContain(answer);
        for (const agent of [peer, outside]) {
          const snapshot = (await agent.get('/api/v1/data').expect(200)).body;
          expect(JSON.stringify(snapshot.collections)).not.toContain(answer);
        }
      }, 30_000);
    }

    it('rejects malformed questions and poll choices without publishing or notifying', async () => {
      const rev = server.db.currentRev();
      for (const interaction of [
        { ...poll, kind: 'unknown' }, { ...poll, question: ' ' }, { ...poll, question: 'س'.repeat(241) },
        { ...poll, options: undefined }, { ...poll, options: ['واحد'] }, { ...poll, options: ['أ', 'أ'] },
        { ...poll, options: ['أ', ' '] }, { ...poll, options: ['أ', 'ب'.repeat(101)] },
        { ...poll, options: Array.from({ length: 9 }, (_, index) => String(index)) },
        { ...poll, kind: 'suggestion' },
      ]) await publish(author, interaction).expect(400);
      expect(server.db.currentRev()).toBe(rev);
      await publish(author, { ...poll, question: 'س'.repeat(240), options: ['أ'.repeat(100), 'ب'] }).expect(200);
    });

    it('refuses changes to closed announcements and keeps existing responses available to the report', async () => {
      const plain = (await publish(author).expect(200)).body.row;
      await respond(recipient, plain.id, 'نعم').expect(400);
      const { id } = (await publish(author, { kind: 'feedback', question: 'ما رأيك؟' }).expect(200)).body.row;
      const response = (await respond(recipient, id, 'أ'.repeat(2000)).expect(200)).body.response;
      const archive = (archived: boolean) => author.patch(root + '/' + id + '/archive').set(headers).send({ archived });
      await archive(true).expect(200);
      await respond(recipient, id, 'تعديل').expect(404);
      await archive(false).expect(200);
      const row = server.db.getRow('announcements', id)!;
      server.db.writeRow('announcements', id, { ...row.d, expiresAt: '2000-01-01T00:00:00.000Z' }, row.p, null);
      await respond(recipient, id, 'تعديل').expect(404);
      expect((await report(author, id)).recipients.find(item => item.userId === 'usr-3')?.response).toEqual(response);
      expect(responseAudits(id)).toHaveLength(1);
    });
  });
}
