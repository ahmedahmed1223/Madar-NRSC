import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createTestServer, loginAgent } from '../helpers';
import { mp4Fixture } from '../uploadFixtures';

it('ordinary REPORT assignment: montage delivers two distinct files, quality rejects then approves the correction exactly once', async () => {
  const server = await createTestServer();
  try {
    const H = { 'X-NRCS-Client': 'web' };
    const cardId = 'qa-ordinary-transfer-82';
    const mediaOwner = 'usr-7';
    const reviewer = 'usr-10';
    const current = () => server.db.getRow('productionCards', cardId)!;
    const completions = () => server.db.listCollection('workLogCompletions')
      .filter(r => r.d.source?.id === cardId && r.d.stepId === 'cut');
    const notes = (employee: string) => server.db.listCollection('notifications').map(r => r.d)
      .filter(row => row.userId === employee && row.linkUrl === '/cards/' + cardId);
    const seed = (id: string, patch: any) => {
      const row = server.db.getRow('users', id)!;
      server.db.writeRow('users', id, { ...row.d, stationId: 'istanbul', ...patch }, row.p, null);
    };
    seed('usr-2', {});
    seed(mediaOwner, { departmentId: 'montage', department: 'المونتاج' });
    seed(reviewer, { departmentId: 'quality', department: 'الجودة', role: 'QUALITY' });
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const cut = await loginAgent(server.app, 'media@akhbar.tv');
    const qa = await loginAgent(server.app, 'crew@akhbar.tv');
    expect((await cut.get('/api/v1/auth/me')).body.user).toMatchObject({ id: mediaOwner, departmentId: 'montage' });
    expect((await qa.get('/api/v1/auth/me')).body.user).toMatchObject({ id: reviewer, departmentId: 'quality', role: 'QUALITY' });
    const sync = async (agent: typeof editor, c: string, id: string, d: any, baseV?: number) => {
      const answer = await agent.post('/api/v1/data/sync').set(H).send({ ops: [{ c, id, d: { ...d, id }, op: 'upsert', baseV }] }).expect(200);
      return answer.body.results[0];
    };
    const update = async (agent: typeof editor, transform: (data: any) => any) => {
      const row = current();
      return sync(agent, 'productionCards', cardId, transform(row.d), row.v);
    };
    const step = (data: any, change: any) => ({ ...data, steps: [{ ...data.steps[0], ...change }] });
    const decision = (agent: typeof editor, change: any) => update(agent, data => step(data, change));
    const close = () => update(editor, data => ({ ...data, status: 'CLOSED' }));
    const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    const upload = async (label: string) => {
      const fileName = label + '.mp4';
      const bytes = mp4Fixture('Synthetic media fixture ' + label + ' ' + 'x'.repeat(1000));
      const response = await cut.post('/api/v1/media/upload').set(H).type('video/mp4').set('X-File-Name', fileName).send(bytes).expect(201);
      const { id, url } = response.body.data;
      const mediaId = 'med-' + id;
      expect(url).toMatch(/^\/api\/v1\/media\/files\//);
      expect(await sync(cut, 'media', mediaId, { title: label, fileName, url, mediaType: 'VIDEO', tags: [] })).toMatchObject({ ok: true });
      return { mediaId, url, digest: digest(bytes), size: bytes.byteLength };
    };
    const submit = async (mediaId: string, index: number) => {
      const result = await update(cut, d => ({ ...d, mediaIds: [...(d.mediaIds || []), mediaId] }));
      expect(result).toMatchObject({ ok: true });
      const sent = await update(cut, d => ({
        ...step(d, { status: 'IN_REVIEW', note: 'تسليم ' + index }),
        log: [...d.log, { id: 'delivery-' + index, kind: 'NOTE', stepId: 'cut', delivery: 'FINAL', text: 'نسخة ' + index, mediaIds: [mediaId] }],
      }));
      expect(sent).toMatchObject({ ok: true });
      expect(current().d.steps[0]).toMatchObject({ status: 'IN_REVIEW', reviewerId: reviewer });
      expect(notes(reviewer).filter(n => n.title === 'تسليم بانتظار مراجعتك')).toHaveLength(index);
    };
    const verify = async (file: Awaited<ReturnType<typeof upload>>) => {
      const data = (await qa.get('/api/v1/data').expect(200)).body.collections;
      const card = data.productionCards.find((r: any) => r.id === cardId)?.d;
      expect(card?.mediaIds).toContain(file.mediaId);
      const asset = data.media.find((r: any) => r.id === file.mediaId)?.d;
      expect(asset?.url).toBe(file.url);
      const download = await qa.get(asset.url).buffer(true).parse((res: any, cb: any) => {
        const parts: Buffer[] = [];
        res.on('data', (chunk: Buffer) => parts.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      }).expect(200);
      expect(digest(download.body)).toBe(file.digest);
    };
    expect(await sync(editor, 'productionCards', cardId, {
      title: 'تقرير اختباري لتسليم المونتاج إلى الجودة', kind: 'REPORT', priority: 'NORMAL', status: 'OPEN',
      steps: [{ id: 'cut', type: 'montage', status: 'TODO', complexity: 1, assigneeId: mediaOwner, reviewerId: reviewer }], log: [],
    })).toMatchObject({ ok: true });
    expect(await decision(cut, { status: 'IN_PROGRESS' })).toMatchObject({ ok: true });
    const first = await upload('cut-v1');
    await submit(first.mediaId, 1);
    await verify(first);
    expect(await decision(cut, { status: 'DONE' })).toMatchObject({ ok: false });
    expect(await close()).toMatchObject({ ok: false });
    expect(await decision(qa, { status: 'IN_PROGRESS', returnedReason: 'راجع الصوت' })).toMatchObject({ ok: false });
    const dueAt = new Date(Date.now() + 86400000).toISOString();
    const reason = 'صحح مستوى الصوت وأعد تسليم النسخة للمراجعة';
    expect(await decision(qa, { status: 'IN_PROGRESS', returnedReason: reason, dueAt })).toMatchObject({ ok: true });
    expect(current().d.steps[0]).toMatchObject({ status: 'IN_PROGRESS', returnedById: reviewer, returnedReason: reason, dueAt });
    expect(notes(mediaOwner).filter(n => n.message.includes(reason))).toHaveLength(1);
    expect(completions()).toHaveLength(0);
    expect(await close()).toMatchObject({ ok: false });
    const second = await upload('cut-v2-fixed');
    expect(second.digest).not.toBe(first.digest);
    await submit(second.mediaId, 2);
    const reviews = () => notes(reviewer).filter(n => n.actionKind === 'card-review');
    expect(reviews().filter(n => !n.resolvedAt)).toHaveLength(1);
    expect(notes(mediaOwner).filter(n => n.actionKind === 'card-rework')).toMatchObject([
      { resolvedAt: expect.any(String), actionStepId: 'cut', isRead: false },
    ]);
    await verify(second);
    await verify(first);
    expect(await decision(qa, { status: 'DONE' })).toMatchObject({ ok: true });
    expect(current().d.steps[0]).toMatchObject({ status: 'DONE', doneById: reviewer });
    expect(reviews()).toHaveLength(2);
    expect(reviews().every(n => n.resolvedAt && !n.isRead && !n.acknowledgedAt)).toBe(true);
    expect(notes(mediaOwner).filter(n => n.title === 'قُبلت مخرجات مهمتك')).toHaveLength(1);
    expect(await close()).toMatchObject({ ok: true });
    const history = current().d.log.filter((entry: any) => entry.delivery === 'FINAL');
    expect(history.map((entry: any) => [entry.byId, ...entry.mediaIds])).toEqual([[mediaOwner, first.mediaId], [mediaOwner, second.mediaId]]);
    expect(completions()).toHaveLength(1);
    expect(completions()[0].d).toMatchObject({ employeeId: mediaOwner, reviewStatus: 'approved' });
  } finally {
    server.close();
  }
});
