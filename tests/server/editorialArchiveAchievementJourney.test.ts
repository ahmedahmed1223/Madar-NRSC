import { generateKeyPairSync, verify } from 'node:crypto';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { createTestServer, listen, loginAgent } from '../helpers';

const csrf = { 'X-NRCS-Client': 'web' };
const archive = '/api/v1/media-archive';
type Agent = Awaited<ReturnType<typeof loginAgent>>;

it('keeps classic editorial work and adds a scoped archive source before rundown and task approval', async () => {
  vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', '');
  vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', '');
  vi.stubEnv('MEDIADB_INTERNAL_ALLOWED_ORIGINS', '');
  const server = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  const { app, db } = server;
  let upstream: Awaited<ReturnType<typeof listen>> | undefined;
  const originalFetch = globalThis.fetch;
  const subjects: string[] = [];
  const outsideFetches: string[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'object' && 'url' in input ? input.url : String(input));
    if (url.origin === upstream?.baseUrl) return originalFetch(input, init);
    outsideFetches.push(url.origin);
    throw new Error('Fixture refused an external network request');
  });
  try {
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stationGroups: [], stations: [
      { id: 'gaza', name: 'محطة التدريب أ', linkedIds: [] },
      { id: 'beirut', name: 'محطة التدريب ب', linkedIds: [] },
    ] }, settings.p, null);
    for (const [id, stationId] of [['usr-2', 'gaza'], ['usr-6', 'gaza'], ['usr-3', 'beirut']]) {
      const user = db.getRow('users', id)!;
      db.writeRow('users', id, { ...user.d, stationId,
        customPermissions: [...(user.d.customPermissions ?? []), 'media.view'] }, user.p, null);
    }
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const editor = await loginAgent(app, 'editor@akhbar.tv');
    const reporter = await loginAgent(app, 'reporter@akhbar.tv');
    const outsider = await loginAgent(app, 'journalist@akhbar.tv');
    async function write(agent: Agent, c: string, d: { id: string } & Record<string, unknown>, baseV?: number) {
      const response = await agent.post('/api/v1/data/sync').set(csrf).send({
        ops: [{ c, id: d.id, op: 'upsert', d, baseV }],
      }).expect(200);
      return response.body.results[0];
    }
    const liveState = () => (['onAir', 'offlineAirSessions', 'broadcastState'] as const).map(c => db.listCollection(c));
    const originalLiveState = liveState();
    const completed = (id: string) => db.listCollection('workLogCompletions').filter(row => row.d.source?.id === id);
    const start = async (suffix: string) => {
      const newsId = 'training-news-' + suffix;
      const bulletinId = 'training-bulletin-' + suffix;
      const taskId = 'training-task-' + suffix;
      const time = new Date().toISOString();
      const text = 'نص تدريب اصطناعي ' + suffix;
      db.writeRow('news', newsId, { id: newsId, title: text, content: text, status: 'APPROVED',
        stationId: 'gaza', authorId: 'usr-2', createdAt: time, updatedAt: time }, 0, 'usr-2');
      expect(await write(admin, 'bulletins', { id: bulletinId, title: text, stationId: 'gaza', kind: 'MAIN',
        date: '2099-02-04', startTime: '10:00', plannedSeconds: 1200, anchors: [], status: 'PLANNING',
        editorId: 'usr-2', createdAt: time, updatedAt: time, approvalSteps: [{ id: 'editor', kind: 'BULLETIN_EDITOR' }],
      })).toMatchObject({ ok: true });
      const task = await write(admin, 'tasks', { id: taskId, title: text, priority: 'NORMAL', status: 'TODO',
        stationId: 'gaza', assigneeId: 'usr-6', relatedEntityType: 'NEWS', relatedEntityId: newsId,
      });
      expect(task).toMatchObject({ ok: true, row: { d: { relatedEntityId: newsId, assigneeId: 'usr-6' } } });
      const working = await write(reporter, 'tasks', { ...task.row.d, status: 'IN_PROGRESS' }, task.row.v);
      expect(working).toMatchObject({ ok: true });
      return { newsId, bulletinId, taskId, time, text, working: working.row };
    };
    const finish = async (flow: Awaited<ReturnType<typeof start>>) => {
      const { newsId, bulletinId, taskId, time, text, working } = flow;
      const delivered = await write(reporter, 'tasks', { ...working.d, status: 'IN_REVIEW',
        deliveryNote: 'نص التسليم للمراجعة' }, working.v);
      expect(delivered).toMatchObject({ ok: true, row: { d: { deliveryNote: 'نص التسليم للمراجعة' } } });
      expect(completed(taskId)).toEqual([]);
      const storyId = bulletinId + '-item';
      const draft = await write(editor, 'bulletinStories', { id: storyId, bulletinId, newsId, newsUpdatedAt: time,
        newsSourceSnapshot: text, rank: 1000, slug: text, type: 'READER', script: text, status: 'DRAFT',
        createdAt: time, updatedAt: time,
      });
      expect(draft).toMatchObject({ ok: true });
      const ready = await write(editor, 'bulletinStories', { ...draft.row.d, status: 'READY' }, draft.row.v);
      expect(ready).toMatchObject({ ok: true });
      const approved = await write(editor, 'bulletinStories', { ...ready.row.d, status: 'APPROVED' }, ready.row.v);
      expect(approved).toMatchObject({ ok: true, row: { d: { newsId, status: 'APPROVED',
        approvals: [{ stepId: 'editor', byId: 'usr-2' }] } } });
      expect(db.getRow('bulletins', bulletinId)?.d.status).toBe('PLANNING');
      expect(db.listCollection('bulletinStories').filter(row => row.d.bulletinId === bulletinId).map(row => row.id)).toEqual([storyId]);
      expect(completed(taskId)).toEqual([]);
      const complete = await write(admin, 'tasks', { ...delivered.row.d, status: 'COMPLETED' }, delivered.row.v);
      expect(complete).toMatchObject({ ok: true, row: { d: { relatedEntityId: newsId, status: 'COMPLETED' } } });
      expect(completed(taskId)).toEqual([expect.objectContaining({ d: expect.objectContaining({
        employeeId: 'usr-6', stationId: 'gaza', source: { kind: 'task', id: taskId },
      }) })]);
      const report = (await reporter.get('/api/v1/work-log/mine').expect(200)).body;
      expect(report.items.filter((item: { title: string }) => item.title === text))
        .toEqual([expect.objectContaining({ kind: 'task', title: text })]);
      const attempt = await write(admin, 'tasks', { ...delivered.row.d, status: 'COMPLETED' }, delivered.row.v);
      expect(attempt).toMatchObject({ ok: false, code: 'CONFLICT' });
      expect(completed(taskId)).toHaveLength(1);
    };

    // Archive/AI are not prerequisites: prove the existing control end to end first.
    await reporter.get(archive + '/capabilities').expect(200, { enabled: false });
    await finish(await start('classic'));
    expect(subjects).toEqual([]);

    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const fake = express();
    fake.use((req, res, next) => {
      const [header, payload, signature] = (req.get('Authorization') ?? '').replace(/^Bearer /, '').split('.');
      if (!signature || !verify('RSA-SHA256', Buffer.from(header + '.' + payload), keys.publicKey, Buffer.from(signature, 'base64url'))) {
        res.sendStatus(401); return;
      }
      const actor = JSON.parse(Buffer.from(payload, 'base64url').toString());
      if (actor.iss !== 'madar' || actor.aud !== 'mediadb-archive-v1' || !['usr-2', 'usr-6'].includes(actor.sub)) {
        res.sendStatus(403); return;
      }
      subjects.push(actor.sub);
      next();
    });
    const material = { materialId: 'id:training-reference', title: 'مادة أرشيف تدريبية', canPlay: true };
    fake.get('/internal/v1/archive/materials/:id/availability', (req, res) =>
      req.params.id === material.materialId ? res.json({ canPlay: true }) : res.sendStatus(404));
    fake.get('/internal/v1/archive/materials/:id', (req, res) =>
      req.params.id === material.materialId ? res.json(material) : res.sendStatus(404));
    upstream = await listen(fake);
    vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', upstream.baseUrl);
    vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString());
    const flow = await start('linked');
    const taskPath = archive + '/attachments/tasks/' + flow.taskId;
    const newsPath = archive + '/attachments/news/' + flow.newsId;
    const clip = { materialId: material.materialId, startMs: 1250, endMs: 4000 };
    await outsider.get(taskPath).expect(404);
    await outsider.post(taskPath).set(csrf).send(clip).expect(404);
    await outsider.get(newsPath).expect(404);
    expect(subjects).toEqual([]);
    const onTask = (await reporter.post(taskPath).set(csrf).send(clip).expect(201)).body;
    const onNews = (await editor.post(newsPath).set(csrf).send(clip).expect(201)).body;
    await reporter.post(taskPath).set(csrf).send(clip).expect(200, onTask);
    await finish(flow);
    expect(subjects.splice(0)).toEqual(['usr-6', 'usr-2', 'usr-6']);
    await reporter.get(taskPath).expect(200).expect(({ body }) => expect(body.items).toEqual([
      expect.objectContaining({ id: onTask.id, startMs: clip.startMs, endMs: clip.endMs }),
    ]));
    await reporter.get(taskPath + '/' + onTask.id).expect(200).expect(({ body }) => expect(body).toMatchObject(material));
    expect(subjects.splice(0)).toEqual(['usr-6', 'usr-6']);
    await editor.get(newsPath).expect(200).expect(({ body }) => expect(body.items).toEqual([onNews]));
    await editor.get(newsPath + '/' + onNews.id).expect(200).expect(({ body }) => expect(body).toMatchObject(material));
    expect(subjects).toEqual(['usr-2', 'usr-2']);
    const outsiderReport = (await outsider.get('/api/v1/work-log/mine').expect(200)).body;
    expect(outsiderReport.items.some((item: { title: string }) => item.title === flow.text)).toBe(false);
    expect(liveState()).toEqual(originalLiveState);
    expect(outsideFetches).toEqual([]);
  } finally {
    await upstream?.close();
    server.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

