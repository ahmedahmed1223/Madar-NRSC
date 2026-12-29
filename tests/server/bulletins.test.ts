import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lockIdFor } from '../../src/shared/collections';
import type request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';
import { createScheduledBulletins } from '../../src/server/scheduler';
import { addDaysIso, fromLocalInputValue } from '../../src/shared/dates';
import { scheduledBulletinId, storyStatusOptions } from '../../src/shared/bulletins';
import { groupNotifications } from '../../src/shared/notificationInbox';
import { captureBroadcastPlan } from '../../src/server/broadcastArchive';
import { generateBulletinMosXml } from '../../src/server/mos';

let server: Awaited<ReturnType<typeof createTestServer>>;
const H = { 'X-NRCS-Client': 'web' };
beforeAll(async () => {
  server = await createTestServer();
});
afterAll(() => server.close());

const sync = (agent: request.Agent, ops: any[]) => agent.post('/api/v1/data/sync').set(H).send({ ops });
const put = (c: string, d: any, baseV?: number) => ({ c, op: 'upsert', id: d.id, d, ...(baseV ? { baseV } : {}) });
const row = (c: any, id: string) => server.db.getRow(c, id)!;
const now = new Date().toISOString();
const bulletin = (id: string, extra: any = {}) => ({
  id, title: 'نشرة الاختبار', kind: 'MAIN', date: '2026-10-01', startTime: '20:00', plannedSeconds: 1800,
  anchors: ['فيصل العتيبي'], status: 'PLANNING', editorId: 'usr-2', createdAt: now, updatedAt: now, ...extra,
});
const story = (id: string, extra: any = {}) => ({
  id, bulletinId: 'bul-t1', rank: 1000, slug: 'القمة', type: 'READER', script: 'نص الخبر للمذيع', status: 'DRAFT', createdAt: now, updatedAt: now, ...extra,
});

describe('bulletins', () => {
  it('keeps MOS and the archived plan on the same VO clock as the edition', () => {
    const edition = bulletin('bul-t1', { readingWpm: 240 });
    const rows = [story('voice', { type: 'VO', clipSeconds: 20, script: 'كلمة '.repeat(60) })];
    const xml = generateBulletinMosXml(edition, rows, []);
    expect(xml).toContain('<storyReadTime>15</storyReadTime>');
    expect(xml).toContain('<storyDuration>20</storyDuration>');
    expect(xml).toContain('<roTotalDuration>20</roTotalDuration>');
    const recorded = captureBroadcastPlan(edition.id, c => c === 'bulletinStories' ? rows : [],
      c => c === 'bulletins' ? edition : undefined);
    expect(recorded[0].plannedSeconds).toBe(20);
  });

  it('limits the approval preview to its bulletin and reads locks in bulk without exposing owners', async () => {
    const fixture = await createTestServer();
    const { db, app } = fixture;
    try {
      const admin = await loginAgent(app, 'admin@akhbar.tv');
      const actor = (await admin.get('/api/v1/auth/me')).body.user;
      const id = 'approval-preview-batch';
      db.writeRow('bulletins', id, bulletin(id, { editorId: actor.id }), 0, null);
      for (let i = 0; i < 32; i++) {
        const key = 'qa-batch-' + i;
        db.writeRow('bulletinStories', key, story(key, { bulletinId: i === 31 ? 'different' : id, deletedAt: i === 30 ? now : undefined }), i, null);
        if (i < 4) {
          const lockId = lockIdFor('bulletinStories', key);
          db.writeRow('editLocks', lockId, { id: lockId, userId: i === 1 ? actor.id : 'other-editor',
            expiresAt: new Date(Date.now() + (i === 2 ? -60_000 : 60_000)).toISOString(),
            revokedAt: i === 3 ? now : undefined }, 0, null);
        }
      }
      const read = vi.spyOn(db, 'getRow');
      const list = vi.spyOn(db, 'listCollection');
      const response = await admin.get('/api/v1/bulletins/' + id + '/approval-scope').expect(200);
      const rows = response.body.stories;
      expect(rows.map((r: {id:string}) => r.id)).toEqual(Array.from({length:30}, (_, i) => 'qa-batch-' + i));
      expect(rows.filter((r: {locked:boolean}) => r.locked)).toEqual([expect.objectContaining({ id: 'qa-batch-0' })]);
      expect(response.text).not.toContain('other-editor');
      expect(read.mock.calls.filter(([c]) => c === 'editLocks')).toHaveLength(0);
      expect(read.mock.calls.filter(([c, key]) => c === 'bulletins' && key === id)).toHaveLength(1);
      expect(list.mock.calls.filter(([c]) => c === 'bulletinStories')).toHaveLength(0);
    } finally { fixture.close(); }
  });

  it('only bulletin managers create bulletins; the editor name comes from the directory', async () => {
    const journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
    expect((await sync(journalist, [put('bulletins', bulletin('bul-x'))])).body.results[0].code).toBe('FORBIDDEN');
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    const res = await sync(producer, [put('bulletins', bulletin('bul-t1', { editorName: 'مزيف' }))]);
    expect(res.body.results[0].ok).toBe(true);
    expect(row('bulletins', 'bul-t1').d.editorName).not.toBe('مزيف');
    // The assigned editor is told.
    expect(server.db.listCollection('notifications').some((n) => n.d.userId === 'usr-2' && n.d.title.includes('محرر النشرة'))).toBe(true);
  });

  it('writers mark stories ready; only the bulletin editor approves; edits send approved copy back', async () => {
    const journalist = await loginAgent(server.app, 'journalist@akhbar.tv'); // usr-3
    const created = await sync(journalist, [put('bulletinStories', story('bst-1', { status: 'APPROVED', writerId: 'usr-9' }))]);
    expect(created.body.results[0].ok).toBe(true);
    expect(row('bulletinStories', 'bst-1').d).toMatchObject({ status: 'DRAFT', writerId: 'usr-3' });

    const ready = await sync(journalist, [put('bulletinStories', { ...row('bulletinStories', 'bst-1').d, status: 'READY' }, row('bulletinStories', 'bst-1').v)]);
    expect(ready.body.results[0].ok).toBe(true);
    expect(server.db.listCollection('notifications').some((n) => n.d.userId === 'usr-2' && n.d.title.includes('بانتظار اعتمادك'))).toBe(true);

    const selfApprove = await sync(journalist, [put('bulletinStories', { ...row('bulletinStories', 'bst-1').d, status: 'APPROVED' }, row('bulletinStories', 'bst-1').v)]);
    expect(selfApprove.body.results[0].code).toBe('FORBIDDEN');

    const editor = await loginAgent(server.app, 'editor@akhbar.tv'); // usr-2, the bulletin editor
    const approved = await sync(editor, [put('bulletinStories', { ...row('bulletinStories', 'bst-1').d, status: 'APPROVED' }, row('bulletinStories', 'bst-1').v)]);
    expect(approved.body.results[0].ok).toBe(true);
    expect(row('bulletinStories', 'bst-1').d.approvedById).toBe('usr-2');

    // The writer changes the approved copy: it goes back for approval.
    const edited = await sync(journalist, [put('bulletinStories', { ...row('bulletinStories', 'bst-1').d, script: 'نص معدل بعد الاعتماد' }, row('bulletinStories', 'bst-1').v)]);
    expect(edited.body.results[0].ok).toBe(true);
    expect(row('bulletinStories', 'bst-1').d.status).toBe('READY');
    expect(row('bulletinStories', 'bst-1').d.approvedById).toBeUndefined();

    // Floating or reordering is not a copy change and keeps approval.
    await sync(editor, [put('bulletinStories', { ...row('bulletinStories', 'bst-1').d, status: 'APPROVED' }, row('bulletinStories', 'bst-1').v)]);
    await sync(journalist, [put('bulletinStories', { ...row('bulletinStories', 'bst-1').d, rank: 500, floated: true }, row('bulletinStories', 'bst-1').v)]);
    expect(row('bulletinStories', 'bst-1').d.status).toBe('APPROVED');

    // Sent back to the writer with a note.
    const lastApproved = row('bulletinStories', 'bst-1');
    const blank = await sync(editor, [put('bulletinStories', { ...lastApproved.d, status: 'DRAFT', returnNote: '  \n ' }, lastApproved.v)]);
    expect(blank.body.results[0]).toMatchObject({ ok: false, code: 'INVALID' });
    expect(row('bulletinStories', 'bst-1').v).toBe(lastApproved.v);
    await sync(editor, [put('bulletinStories', { ...row('bulletinStories', 'bst-1').d, status: 'DRAFT', returnNote: 'اختصر المقدمة' }, row('bulletinStories', 'bst-1').v)]);
    const returned = row('bulletinStories', 'bst-1');
    expect(returned.d).toMatchObject({ returnedById: 'usr-2', returnedByName: expect.any(String), returnedAt: expect.any(String) });
    expect(server.db.getHistoryVersion('bulletinStories', 'bst-1', lastApproved.v)).toMatchObject({ status: 'APPROVED', script: lastApproved.d.script });
    await sync(journalist, [put('bulletinStories', { ...returned.d, returnNote: 'ملاحظة مغيّرة', returnedByName: 'محرر آخر', script: 'المقدمة المختصرة' }, returned.v)]);
    expect(row('bulletinStories', 'bst-1').d).toMatchObject({ returnNote: 'اختصر المقدمة', returnedByName: returned.d.returnedByName, script: 'المقدمة المختصرة' });
    expect(server.db.listCollection('notifications').some((n) => n.d.userId === 'usr-3' && n.d.message.includes('اختصر المقدمة'))).toBe(true);
  });

  it('a story being edited is locked for colleagues, while other stories stay editable', async () => {
    const journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    await sync(journalist, [put('bulletinStories', story('bst-l1')), put('bulletinStories', story('bst-l2', { rank: 2000 }))]);
    const lock = await sync(journalist, [
      { c: 'editLocks', op: 'upsert', id: 'bulletinStories:bst-l1', d: { id: 'bulletinStories:bst-l1', collection: 'bulletinStories', entityId: 'bst-l1', expiresAt: new Date(Date.now() + 60_000).toISOString() } },
    ]);
    expect(lock.body.results[0].ok).toBe(true);
    const blocked = await sync(editor, [put('bulletinStories', { ...row('bulletinStories', 'bst-l1').d, slug: 'تعديل' }, row('bulletinStories', 'bst-l1').v)]);
    expect(blocked.body.results[0].code).toBe('CONFLICT');
    const other = await sync(editor, [put('bulletinStories', { ...row('bulletinStories', 'bst-l2').d, slug: 'تعديل' }, row('bulletinStories', 'bst-l2').v)]);
    expect(other.body.results[0].ok).toBe(true);
  });

  it('presenters read but cannot write stories, and bad stories are refused', async () => {
    const presenter = await loginAgent(server.app, 'presenter@akhbar.tv');
    expect((await sync(presenter, [put('bulletinStories', story('bst-p'))])).body.results[0].code).toBe('FORBIDDEN');
    const journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
    expect((await sync(journalist, [put('bulletinStories', story('bst-bad', { type: 'X' }))])).body.results[0].ok).toBe(false);
    expect((await sync(journalist, [put('bulletinStories', story('bst-orphan', { bulletinId: 'nope' }))])).body.results[0].ok).toBe(false);
  });

  it('runs on air like an episode, and exports a MOS running order', async () => {
    const director = await loginAgent(server.app, 'director@akhbar.tv');
    const first = server.db.listCollection('bulletinStories').map((r) => r.d).filter((s) => s.bulletinId === 'bul-demo-main' && !s.floated).sort((a, b) => a.rank - b.rank)[0];
    const premature = await sync(director, [{ c: 'onAir', op: 'upsert', id: 'bul-demo-main', d: { id: 'bul-demo-main', episodeId: 'bul-demo-main', status: 'LIVE', currentSegmentId: first.id } }]);
    expect(premature.body.results[0].ok).toBe(false);
    server.db.writeRow('media', 'ready-video', { id: 'ready-video', mediaType: 'VIDEO', durationSeconds: 30 }, 0, null);
    for (const r of server.db.listCollection('bulletinStories').filter(r => r.d.bulletinId === 'bul-demo-main')) {
      server.db.writeRow('bulletinStories', r.id, { ...r.d, status: 'APPROVED', script: r.d.script || 'نص مكتمل للبث', clipMediaId: 'ready-video', clipSeconds: 30, manualSeconds: 30 }, r.p, null);
    }
    server.db.writeRow('bulletinStories', 'bst-late-lead', story('bst-late-lead', {
      bulletinId: 'bul-demo-main', slug: 'عاجل وصل بعد الاعتماد', rank: first.rank - 1, status: 'APPROVED', script: 'افتتاحية جديدة معتمدة',
    }), 0, null);
    const stale = await sync(director, [{ c: 'onAir', op: 'upsert', id: 'bul-demo-main', d: { id: 'bul-demo-main', episodeId: 'bul-demo-main', status: 'LIVE', currentSegmentId: first.id } }]);
    expect(stale.body.results[0]).toMatchObject({ ok: false, message: expect.stringContaining('تغيّر ترتيب النشرة') });
    expect(server.db.getRow('onAir', 'bul-demo-main')).toBeNull();
    const live = await sync(director, [{ c: 'onAir', op: 'upsert', id: 'bul-demo-main', d: { id: 'bul-demo-main', episodeId: 'bul-demo-main', status: 'LIVE', currentSegmentId: 'bst-late-lead' } }]);
    expect(live.body.results[0].ok).toBe(true);
    expect(row('bulletins', 'bul-demo-main').d.status).toBe('ON_AIR');
    expect(row('onAir', 'bul-demo-main').d.episodeTitle).toContain('نشرة');
    expect(row('onAir', 'bul-demo-main').d.log[0].segmentId).toBe('bst-late-lead');

    const mos = await director.get('/api/v1/bulletins/bul-demo-main/mos');
    expect(mos.status).toBe(200);
    expect(mos.text).toContain('<roCreate>');
    expect(mos.text).toContain('<storyType>PKG</storyType>');
    expect(mos.text).not.toContain('خبر احتياطي'); // floated stories are not in the running order
    expect((await director.get('/api/v1/bulletins/bul-demo-main/mos?mode=air')).status).toBe(200);

    server.db.writeRow('bulletinStories', 'bst-late-unapproved', story('bst-late-unapproved', {
      bulletinId: 'bul-demo-main', slug: 'عاجل لم يكتمل بعد', rank: first.rank - 0.5, status: 'DRAFT', script: 'نص ينتظر الاعتماد',
    }), 0, null);
    const current = row('onAir', 'bul-demo-main');
    const move = (segmentId: string) => sync(director, [{ c: 'onAir', op: 'upsert', id: current.id, baseV: current.v, d: {
      ...current.d, currentSegmentId: segmentId,
    } }]);
    expect((await move('bst-late-unapproved')).body.results[0]).toMatchObject({
      ok: false, message: expect.stringContaining('الفقرة غير جاهزة للبث'),
    });
    expect(row('onAir', current.id).d.currentSegmentId).toBe('bst-late-lead');
    expect((await director.get('/api/v1/bulletins/bul-demo-main/mos?mode=air')).status).toBe(409);
    expect((await director.get('/api/v1/bulletins/bul-demo-main/mos')).status).toBe(200);
    expect((await move(first.id)).body.results[0].ok).toBe(true);
  });

  it.each([
    { zone: 'Asia/Riyadh (GMT+3)', instant: '2029-12-31T21:00:00Z', days: [0, 1, 2, 3, 4, 5, 6], expected: ['2030-01-01', '2030-01-02'] },
    // New York's 23-hour Sunday starts after this Saturday. Adding 24h skips Sunday.
    { zone: 'America/New_York', instant: '2030-03-10T04:30:00Z', days: [0], expected: ['2030-03-10'] },
    // Adding 24h during a 25-hour Sunday gives the same date twice.
    { zone: 'America/New_York', instant: '2030-11-03T04:30:00Z', days: [1], expected: ['2030-11-04'] },
    { zone: 'America/Los_Angeles', instant: '2030-01-08T07:59:59Z', days: [1], expected: ['2030-01-07'] },
  ])('schedules station calendar days in $zone at $instant regardless of the device clock', ({ zone, instant, days, expected }) => {
    const settings = row('settings', 'singleton');
    const f = row('bulletinFormats', 'fmt-main');
    try {
      server.db.writeRow('settings', settings.id, { ...settings.d, defaultTimezone: zone, dateTime: { ...settings.d.dateTime, timeBasis: 'device' } }, settings.p, null);
      server.db.writeRow('bulletinFormats', f.id, { ...f.d, days, autoCreate: true }, f.p, null);
      const created = createScheduledBulletins(server.db, new Date(instant));
      expect(created).toEqual(expected.map(date => scheduledBulletinId(f.id, date)));
      expect(created.map(bulletinId => row('bulletins', bulletinId).d.date)).toEqual(expected);
      expect(createScheduledBulletins(server.db, new Date(instant))).toEqual([]);
    } finally {
      server.db.writeRow('settings', settings.id, settings.d, settings.p, null);
      server.db.writeRow('bulletinFormats', f.id, f.d, f.p, null);
    }
  });

  it('creates scheduled bulletins once, only for formats set to auto-create', () => {
    const f = server.db.getRow('bulletinFormats', 'fmt-main')!;
    // Pin the scheduler to the date that already has the seeded bulletin.
    const today = row('bulletins', 'bul-demo-main').d.date;
    const schedulerTime = new Date(fromLocalInputValue(`${today}T12:00`, row('settings', 'singleton').d.defaultTimezone));
    const tomorrowId = scheduledBulletinId(f.id, addDaysIso(today, 1));
    expect(createScheduledBulletins(server.db, schedulerTime)).toEqual([]); // autoCreate is off
    server.db.writeRow('bulletinFormats', f.id, { ...f.d, autoCreate: true }, f.p, null);
    expect(createScheduledBulletins(server.db, schedulerTime)).toEqual([tomorrowId]);
    expect(server.db.listCollection('bulletinStories').filter((r) => r.d.bulletinId === tomorrowId)).toHaveLength(8);
    expect(createScheduledBulletins(server.db, schedulerTime)).toEqual([]);
  });
});

describe('bulletin approval chain', () => {
  it('keeps editorial flags independent, audits transitions and requires fresh sign-offs after reopening', async () => {
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const author = await loginAgent(server.app, 'journalist@akhbar.tv');
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const id = 'bst-status-check';
    const bulletinId = 'bul-status-check';
    const config = bulletin(bulletinId);
    expect((await sync(admin, [put('bulletins', config)])).body.results[0].ok).toBe(true);
    const draft = story(id, { bulletinId });
    const actor = { id: 'usr-3', canEdit: true, canApprove: false };
    expect(storyStatusOptions(draft, config, actor).map(s => s.id)).toEqual(['DRAFT', 'READY']);
    expect(storyStatusOptions(draft, config, actor, true).map(s => s.id)).toEqual(['DRAFT']);
    expect((await sync(author, [put('bulletinStories', draft)])).body.results[0].ok).toBe(true);
    const change = async (who: request.Agent, patch: object) => {
      const current = row('bulletinStories', id);
      return (await sync(who, [put('bulletinStories', { ...current.d, ...patch }, current.v)])).body.results[0].ok;
    };
    expect(await change(author, { editorialFlagId: 'bflag-proofread', status: 'READY' })).toBe(true);
    expect(await change(editor, { status: 'APPROVED' })).toBe(true);
    const approved = row('bulletinStories', id).d;
    expect(storyStatusOptions(approved, config, actor).map(s => s.id)).toEqual(['APPROVED']);
    expect(await change(author, { status: 'READY' })).toBe(false);
    expect(await change(author, { editorialFlagId: 'bflag-duplicate' })).toBe(true);
    expect(row('bulletinStories', id).d).toMatchObject({ status: 'APPROVED', approvals: approved.approvals });
    expect(await change(editor, { status: 'READY' })).toBe(true);
    expect(row('bulletinStories', id).d.approvals).toEqual([]);
    expect(await change(author, { status: 'APPROVED' })).toBe(false);
    const entries = server.db.listCollection('auditLogs').map(r => r.d)
      .filter(item => item.targetEntity === 'BULLETIN_STORY' && item.targetId === id && item.actionType === 'STATUS_CHANGE');
    expect(entries).toHaveLength(4);
    expect(entries).toContainEqual(expect.objectContaining({ userId: 'usr-3', details: expect.stringContaining('الحالة التحريرية') }));
    expect(entries).toContainEqual(expect.objectContaining({ userId: 'usr-2', details: expect.stringContaining('تسجيل الاعتماد') }));
    expect(server.db.getRow('onAir', bulletinId)).toBeNull();
  });

  it('needs every sign-off in order; editing the copy restarts the chain', async () => {
    const producer = await loginAgent(server.app, 'producer@akhbar.tv'); // bulletins.manage
    const chain = [
      { id: 'editor', kind: 'BULLETIN_EDITOR' },
      { id: 'chief', kind: 'CHIEF' },
    ];
    expect((await sync(producer, [put('bulletins', bulletin('bul-chain', { approvalSteps: chain }))])).body.results[0].ok).toBe(true);
    const journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
    await sync(journalist, [put('bulletinStories', story('bst-chain', { bulletinId: 'bul-chain' }))]);
    const r0 = row('bulletinStories', 'bst-chain');
    await sync(journalist, [put('bulletinStories', { ...r0.d, status: 'READY' }, r0.v)]);
    const reviewNotices = () => server.db.listCollection('notifications').map(r => r.d)
      .filter(n => n.linkUrl === '/bulletins/bul-chain?story=bst-chain' && n.actionKind === 'story-review');
    const pending = () => reviewNotices().filter(n => !n.resolvedAt);
    expect(pending()).toMatchObject([{ userId: 'usr-2', actionStepId: 'editor' }]);
    const otherDevice = await loginAgent(server.app, 'editor@akhbar.tv');
    const noticeId = pending()[0].id;
    const deviceInbox = async () => {
      const snapshot = (await otherDevice.get('/api/v1/data').expect(200)).body;
      const notices = snapshot.collections.notifications.filter((item: {id: string}) => item.id === noticeId)
        .map((item: {d: unknown}) => item.d);
      return groupNotifications(notices, 'usr-2', {}, Date.now());
    };
    expect((await deviceInbox()).unreadCount).toBe(1);

    // The bulletin editor (usr-2, also a chief editor) gives the first sign-off only.
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const r1 = row('bulletinStories', 'bst-chain');
    expect((await sync(editor, [put('bulletinStories', { ...r1.d, status: 'APPROVED' }, r1.v)])).body.results[0].ok).toBe(true);
    expect(row('bulletinStories', 'bst-chain').d).toMatchObject({ status: 'READY' });
    expect(row('bulletinStories', 'bst-chain').d.approvals).toHaveLength(1);
    expect(pending().map(n => n.actionStepId)).toContain('chief');
    expect(pending().some(n => n.actionStepId === 'editor')).toBe(false);
    for (const _refresh of [1, 2]) {
      const inbox = await deviceInbox();
      expect(inbox.unreadCount).toBe(0);
      expect(inbox.groups).toMatchObject([{ id: 'resolved', items: [{ id: noticeId, isRead: false }] }]);
      expect(inbox.groups[0].items[0].acknowledgedAt).toBeUndefined();
    }

    // A writer cannot give the managing editor's sign-off.
    const r2 = row('bulletinStories', 'bst-chain');
    const refused = await sync(journalist, [put('bulletinStories', { ...r2.d, status: 'APPROVED' }, r2.v)]);
    expect(refused.body.results[0].ok).toBe(false);
    expect(refused.body.results[0].message).toContain('مدير التحرير');

    // Editing the copy restarts the chain.
    const r3 = row('bulletinStories', 'bst-chain');
    await sync(journalist, [put('bulletinStories', { ...r3.d, script: 'نص جديد تماماً' }, r3.v)]);
    expect(row('bulletinStories', 'bst-chain').d.approvals).toEqual([]);
    expect(pending()).toMatchObject([{ userId: 'usr-2', actionStepId: 'editor' }]);

    // Two sign-offs complete the chain (the admin holds bulletins.approve).
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    for (const who of [editor, admin]) {
      const r = row('bulletinStories', 'bst-chain');
      expect((await sync(who, [put('bulletinStories', { ...r.d, status: 'APPROVED' }, r.v)])).body.results[0].ok).toBe(true);
    }
    expect(row('bulletinStories', 'bst-chain').d.status).toBe('APPROVED');
    expect(pending()).toHaveLength(0);
    expect(reviewNotices().every(n => n.resolvedAt && n.resolution && !n.isRead && !n.acknowledgedAt)).toBe(true);
    expect(row('bulletinStories', 'bst-chain').d.approvals.map((a: any) => a.stepId)).toEqual(['editor', 'chief']);
    const changedBulletin = row('bulletins', 'bul-chain');
    const additional = [...changedBulletin.d.approvalSteps, { id: 'additional', kind: 'USER', userId: 'usr-2' }];
    expect((await sync(admin, [put('bulletins', { ...changedBulletin.d, approvalSteps: additional }, changedBulletin.v)])).body.results[0].ok).toBe(true);
    const oldApproved = row('bulletinStories', 'bst-chain');
    expect((await sync(editor, [put('bulletinStories', { ...oldApproved.d, status: 'APPROVED' }, oldApproved.v)])).body.results[0].ok).toBe(true);
    expect(row('bulletinStories', 'bst-chain').d.approvals.map((a: any) => a.stepId)).toEqual(['editor', 'chief', 'additional']);
  });

  it('a named approver step and only managers change the chain', async () => {
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    await sync(producer, [put('bulletins', bulletin('bul-user', { editorId: 'usr-3', approvalSteps: [{ id: 'p', kind: 'USER', userId: 'usr-5', userName: 'فيصل العتيبي' }] }))]);
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
    // The bulletin's own editor (without bulletins.manage) may not remove the named step.
    const b = row('bulletins', 'bul-user');
    expect((await sync(journalist, [put('bulletins', { ...b.d, approvalSteps: [] }, b.v)])).body.results[0].code).toBe('FORBIDDEN');
    await sync(journalist, [put('bulletinStories', story('bst-user', { bulletinId: 'bul-user', status: 'READY' }))]);
    expect(server.db.listCollection('notifications').some((n) => n.d.userId === 'usr-5' && n.d.title.includes('بانتظار اعتمادك'))).toBe(true);
    const r = row('bulletinStories', 'bst-user');
    expect((await sync(editor, [put('bulletinStories', { ...r.d, status: 'APPROVED' }, r.v)])).body.results[0].ok).toBe(false);
  });
});


it('lets settings revoke or grant former implicit control-room access', async () => {
  const { app, db, close } = await createTestServer();
  try {
    const worker = db.getRow('users', 'usr-3')!;
    const setProfile = (customPermissions: string[]) =>
      db.writeRow('users', worker.id, { ...worker.d, departmentId: 'control', customPermissions }, worker.p, null);
    setProfile(['!tasks.intercom_broadcast']);
    const employee = await loginAgent(app, worker.d.email);
    const cue = (id: string) => sync(employee, [put('cues', { id, message: 'تنبيه تجريبي', targetDepartmentIds: ['presenters'] })]);
    expect((await cue('test-cue-with-department-grant')).body.results[0]).toMatchObject({ ok: true });
    setProfile(['!tasks.intercom_broadcast', '!onair.control']);
    expect((await cue('test-cue-after-revocation')).body.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    setProfile(['!tasks.intercom_broadcast', 'onair.control']);
    expect((await cue('test-cue-with-account-grant')).body.results[0]).toMatchObject({ ok: true });
  } finally {
    close();
  }
});
