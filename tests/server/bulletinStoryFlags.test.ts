import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { bulletinTypeSettingsError } from '../../src/shared/bulletins';

const flag = { id: 'bflag-facts', name: 'التحقق من الأسماء' };
const settings = { bulletinStoryFlags: [flag] };

it('protects editorial status IDs and rejects ambiguous or malformed definitions', () => {
  expect(bulletinTypeSettingsError(settings)).toBeNull();
  expect(bulletinTypeSettingsError({}, settings)).toBeTruthy();
  for (const other of [{ ...flag, name: 'أخرى' }, { id: 'bflag-b', name: 'التحقق من الاسماء' },
    { id: 'bflag-a', name: 'معتمدة' }, { id: 'bflag-1', name: '  ' }, { id: 'invalid', name: 'تحرير' }]) {
    expect(bulletinTypeSettingsError({ bulletinStoryFlags: [flag, other] })).toBeTruthy();
  }
});

it('renames and archives editorial statuses without changing the approval state or losing existing references', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const writer = await loginAgent(server.app, 'journalist@akhbar.tv');
    const save = async (actor: typeof admin, c: 'settings' | 'bulletinStories', id: string, patch: object) => {
      const before = server.db.getRow(c, id);
      const reply = await actor.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
        ops: [{ c, id, op: 'upsert', baseV: before?.v, d: { ...before?.d, ...patch, id } }],
      }).expect(200);
      return reply.body.results[0].ok;
    };
    expect(await save(writer, 'settings', 'singleton', settings)).toBe(false);
    expect(await save(admin, 'settings', 'singleton', settings)).toBe(true);
    const story = { bulletinId: 'bul-demo-main', slug: 'تقرير', rank: 18, type: 'READER',
      status: 'DRAFT', script: 'نص التقرير', editorialFlagId: flag.id };
    const id = 'bst-flag';
    expect(await save(writer, 'bulletinStories', id, { ...story, editorialFlagId: 'bflag-unknown' })).toBe(false);
    expect(await save(writer, 'bulletinStories', id, story)).toBe(true);
    expect(await save(admin, 'settings', 'singleton', { bulletinStoryFlags: [] })).toBe(false);
    const retired = { ...flag, name: 'مراجعة الأسماء', archived: true };
    expect(await save(admin, 'settings', 'singleton', { bulletinStoryFlags: [retired] })).toBe(true);
    expect(await save(writer, 'bulletinStories', 'bst-flag-2', story)).toBe(false);
    expect(await save(writer, 'bulletinStories', id, { script: 'نص جديد' })).toBe(true);
    expect(server.db.getRow('bulletinStories', id)?.d).toMatchObject({ status: 'DRAFT', editorialFlagId: flag.id });
    expect(await save(admin, 'settings', 'singleton', settings)).toBe(true);
    expect(await save(writer, 'bulletinStories', 'bst-flag-2', story)).toBe(true);
  } finally { server.close(); }
});
