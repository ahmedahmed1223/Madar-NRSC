import { expect, it } from 'vitest';
import { POLICIES, type PolicyInput } from '../../src/server/policy';
import { createTestServer, loginAgent } from '../helpers';

const flag = { id: 'bflag-guest', name: 'مراجعة أسماء الضيوف' };
const first = { id: 'seg-first', title: 'الحوار', editorialFlagId: flag.id };
const second = { id: 'seg-second', title: 'الخاتمة' };

it('preserves archived episode and segment flags by id through reordering, but rejects new assignments', async () => {
  const server = await createTestServer();
  try {
    const actor = await loginAgent(server.app, 'admin@akhbar.tv');
    const episode = server.db.listCollection('episodes').find(row => !row.d.deletedAt)!;
    const save = async (c: 'settings' | 'episodes', patch: object) => {
      const id = c === 'settings' ? 'singleton' : episode.id;
      const row = server.db.getRow(c, id)!;
      const reply = await actor.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
        ops: [{ c, id, op: 'upsert', baseV: row.v, d: { ...row.d, ...patch, id } }],
      }).expect(200);
      return reply.body.results[0].ok;
    };
    expect(await save('episodes', { editorialFlagId: flag.id })).toBe(false);
    expect(await save('episodes', { rundown: [first] })).toBe(false);
    expect(await save('episodes', { rundownSegments: [first] })).toBe(false);
    expect(await save('settings', { bulletinStoryFlags: [flag] })).toBe(true);
    expect(await save('episodes', { editorialFlagId: flag.id, rundown: [first, second] })).toBe(true);
    expect(await save('settings', { bulletinStoryFlags: [{ ...flag, archived: true }] })).toBe(true);
    expect(await save('episodes', { rundown: [second, first] })).toBe(true);
    expect(await save('episodes', { rundown: [{ ...second, editorialFlagId: flag.id }, first] })).toBe(false);
    expect(server.db.getRow('episodes', episode.id)?.d).toMatchObject({
      status: episode.d.status, editorialFlagId: flag.id, rundown: [second, first],
    });
    expect(await save('episodes', { editorialFlagId: undefined, rundown: [second, { ...first, editorialFlagId: undefined }] })).toBe(true);
    expect(await save('episodes', { editorialFlagId: flag.id })).toBe(false);
    expect(server.db.getRow('episodes', episode.id)?.d.editorialFlagId).toBeUndefined();
  } finally { server.close(); }
});

it('separates rundown reordering, segment editing and episode editing permissions', () => {
  const before = { id: 'ep', rundown: [first, second] };
  const update = (permission: string, patch: object) => POLICIES.episodes({
    auth: { can: (key: string) => key === permission } as PolicyInput['auth'],
    collection: 'episodes', kind: 'update', before, after: { ...before, ...patch },
    list: c => c === 'settings' ? [{ bulletinStoryFlags: [flag] }] : [],
  });
  const edit = { rundown: [{ ...first, editorialFlagId: 'bflag-proofread' }, second] };
  expect(update('rundown.reorder', { rundown: [second, first] })).toBeNull();
  expect(update('rundown.reorder', edit)).toBeTruthy();
  expect(update('rundown.edit', edit)).toBeNull();
  expect(update('rundown.edit', { editorialFlagId: flag.id })).toBeTruthy();
  expect(update('episodes.edit', { editorialFlagId: flag.id })).toBeNull();
});
