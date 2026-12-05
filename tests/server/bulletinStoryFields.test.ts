import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import type { CollectionName } from '../../src/shared/collections';
import { reconcileBulletinStory, restoreBulletinStoryDraft } from '../../src/server/bulletinStoryVersions';

it('configures separate bulletin story fields and enforces them on review and approval', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const writer = await loginAgent(server.app, 'journalist@akhbar.tv');
    const row = (c: CollectionName, id: string) => server.db.getRow(c, id);
    const put = async (actor: typeof admin, c: CollectionName, id: string, data: Record<string, unknown>, baseV?: number) => {
      const reply = await actor.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{ c, id, op: 'upsert', baseV, d: { ...data, id } }] }).expect(200);
      return reply.body.results[0];
    };
    const settings = row('settings', 'singleton')!;
    const typeId = 'bsk-regional';
    const source = { id: 'bsf-source', label: 'المصدر', kind: 'text', requiredForReview: true };
    const count = { id: 'bsf-count', label: 'عدد الضيوف', kind: 'number', requiredForReview: true };
    const definitions = { READER: [source], [typeId]: [count] };
    const config = { ...settings.d, bulletinStoryKinds: [...(settings.d.bulletinStoryKinds ?? []), { id: typeId, base: 'READER', name: 'متابعة محلية' }], bulletinStoryFields: definitions };
    expect((await put(writer, 'settings', 'singleton', config, settings.v)).ok).toBe(false);
    expect((await put(admin, 'settings', 'singleton', config, settings.v)).ok).toBe(true);
    const id = 'bst-custom-fields';
    const create = { bulletinId: 'bul-demo-main', slug: 'اختبار حقول القصة', rank: 1, type: 'READER', status: 'DRAFT', script: 'نص المذيع' };
    expect((await put(writer, 'bulletinStories', id, create)).ok).toBe(true);
    const update = (changes: Record<string, unknown>, actor = writer) => {
      const current = row('bulletinStories', id)!;
      return put(actor, 'bulletinStories', id, { ...current.d, ...changes }, current.v);
    };
    expect((await update({ status: 'READY' })).message).toContain('المصدر');
    expect((await update({ status: 'APPROVED' }, admin)).ok).toBe(false);
    expect((await update({ customFieldValues: { READER: { 'bsf-count': 3 } } })).ok).toBe(false);
    const first = { READER: { 'bsf-source': 'وكالة محلية' } };
    expect((await update({ customFieldValues: first, status: 'READY' })).ok).toBe(true);
    expect((await update({ status: 'DRAFT', storyKindId: typeId })).ok).toBe(true);
    expect((await update({ status: 'READY' })).message).toContain('عدد الضيوف');
    expect((await update({ customFieldValues: { ...first, [typeId]: { 'bsf-count': 'bad' } } })).ok).toBe(false);
    const values = { ...first, [typeId]: { 'bsf-count': 0 } };
    expect((await update({ customFieldValues: values, status: 'READY' })).ok).toBe(true);
    const previous = row('bulletinStories', id)!;
    const legacy = { ...previous.d, rank: 2 };
    delete legacy.customFieldValues;
    expect((await put(writer, 'bulletinStories', id, legacy, previous.v)).ok).toBe(true);
    const current = row('bulletinStories', id)!.d;
    expect(current).toMatchObject({ customFieldValues: values, script: 'نص المذيع' });
    expect(reconcileBulletinStory(previous.d, current, { ...legacy, anchorName: 'مذيع' })?.data.customFieldValues).toEqual(values);
    expect(restoreBulletinStoryDraft(current, { ...current, customFieldValues: first }).customFieldValues).toEqual(first);
    const latest = row('settings', 'singleton')!;
    expect((await put(admin, 'settings', 'singleton', { ...latest.d, bulletinStoryFields: { [typeId]: [count] } }, latest.v)).ok).toBe(false);
    expect((await put(admin, 'settings', 'singleton', { ...latest.d, bulletinStoryFields: { ...definitions, READER: [{ ...source, archived: true }] } }, latest.v)).ok).toBe(true);
    expect((await put(writer, 'bulletinStories', 'bst-retired-field', { ...create, status: 'READY' })).ok).toBe(true);
  } finally {
    server.close();
  }
});
