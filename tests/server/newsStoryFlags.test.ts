import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('applies newsroom editorial flags to standalone news with content edit permissions and no status transition', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const writer = await loginAgent(server.app, 'journalist@akhbar.tv');
    const colleague = await loginAgent(server.app, 'reporter@akhbar.tv');
    const save = async (actor: typeof writer, c: 'news' | 'settings', id: string, patch: object) => {
      const row = server.db.getRow(c, id);
      const response = await actor.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
        ops: [{ c, id, op: 'upsert', baseV: row?.v, d: { ...row?.d, ...patch, id } }],
      }).expect(200);
      return response.body.results[0];
    };
    const flag = { id: 'bflag-source', name: 'التحقق من المصدر' };
    const id = 'news-editorial-flag';
    const draft = { title: 'خبر مستقل', authorId: 'usr-3', content: '<p>نص الخبر</p>', status: 'DRAFT', editorialFlagId: flag.id };
    expect((await save(writer, 'news', id, draft)).ok).toBe(false);
    expect((await save(admin, 'settings', 'singleton', { bulletinStoryFlags: [flag] })).ok).toBe(true);
    expect((await save(writer, 'news', id, draft)).ok).toBe(true);
    expect((await save(colleague, 'news', id, { editorialFlagId: 'bflag-proofread' })).ok).toBe(false);
    expect((await save(writer, 'news', id, { editorialFlagId: 'bflag-unknown' })).ok).toBe(false);
    expect((await save(admin, 'settings', 'singleton', { bulletinStoryFlags: [{ ...flag, archived: true }] })).ok).toBe(true);
    expect((await save(writer, 'news', id, { summary: 'تعديل في الملخص' })).ok).toBe(true);
    expect(server.db.getRow('news', id)?.d).toMatchObject(draft);
    expect((await save(writer, 'news', id, { editorialFlagId: undefined })).ok).toBe(true);
    expect(server.db.getRow('news', id)?.d).not.toHaveProperty('editorialFlagId');
    expect((await save(writer, 'news', id, { editorialFlagId: flag.id })).ok).toBe(false);
    expect((await save(writer, 'news', id, { editorialFlagId: 'bflag-postponed' })).ok).toBe(true);
    expect(server.db.getRow('news', id)?.d).toMatchObject({ status: 'DRAFT', editorialFlagId: 'bflag-postponed' });
  } finally { server.close(); }
});
