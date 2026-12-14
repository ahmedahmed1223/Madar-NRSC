import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { bulletinGraphicsDoc } from '../../src/services/documents/builders';
import { bulletinGraphicKindsOf, bulletinTypeSettingsError } from '../../src/shared/bulletins';

const variant = { id: 'bgk-location', name: 'اسم الموقع', base: 'TITLE' as const };
const settings = { bulletinGraphicLabels: { TITLE: 'الشريط السفلي' }, bulletinGraphicKinds: [variant] };

it('keeps legacy names and rejects duplicate labels, retired IDs and changes to the operating kind', () => {
  expect(bulletinTypeSettingsError(settings)).toBeNull();
  expect(bulletinGraphicKindsOf(settings).map(item => item.name)).toContain('الشريط السفلي');
  expect(bulletinTypeSettingsError({ ...settings, bulletinGraphicKinds: [{ ...variant, name: 'الشريط السُّفلي' }] })).toBeTruthy();
  expect(bulletinTypeSettingsError({ bulletinGraphicKinds: [{ ...variant, id: 'TITLE' }] })).toBeTruthy();
  expect(bulletinTypeSettingsError({ bulletinGraphicKinds: [{ ...variant, base: 'MAP' }] }, settings)).toBeTruthy();
  expect(bulletinTypeSettingsError({}, settings)).toBeTruthy();
});

it('archives a graphic without breaking existing story edits, approval or the graphics sheet', async () => {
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
    const graphic = { kind: variant.base, graphicKindId: variant.id, lines: ['رام الله'] };
    const story = { bulletinId: 'bul-demo-main', slug: 'خبر محلي', rank: 9, type: 'READER', status: 'DRAFT', script: 'مقدمة', graphics: [graphic] };
    const id = 'bst-local-graphic';
    expect(await save(writer, 'bulletinStories', id, { ...story, graphics: [{ ...graphic, kind: 'MAP' }] })).toBe(false);
    expect(await save(writer, 'bulletinStories', id, { ...story, graphics: [{ ...graphic, graphicKindId: 'bgk-missing' }] })).toBe(false);
    expect(await save(writer, 'bulletinStories', id, story)).toBe(true);
    const archive = { bulletinGraphicKinds: [{ ...variant, name: 'موقع الحدث', archived: true }] };
    expect(await save(admin, 'settings', 'singleton', archive)).toBe(true);
    expect(await save(writer, 'bulletinStories', 'bst-archived-graphic', story)).toBe(false);
    expect(await save(writer, 'bulletinStories', id, { graphics: [graphic, graphic] })).toBe(false);
    expect(await save(writer, 'bulletinStories', id, { status: 'READY', graphics: [{ ...graphic, lines: ['القدس'] }] })).toBe(true);
    expect(await save(admin, 'bulletinStories', id, { status: 'APPROVED' })).toBe(true);
    const saved = server.db.getRow('bulletinStories', id)!.d;
    expect(saved.graphics[0]).toMatchObject({ kind: 'TITLE', graphicKindId: variant.id });
    const doc = bulletinGraphicsDoc(server.db.getRow('bulletins', story.bulletinId)!.d, [saved], { bulletinTypes: archive });
    expect(doc.blocks[0]).toMatchObject({ rows: [{ cells: ['1', story.slug, 'موقع الحدث', 'القدس'] }] });
    expect(await save(admin, 'settings', 'singleton', settings)).toBe(true);
    expect(await save(writer, 'bulletinStories', 'bst-restored-graphic', story)).toBe(true);
  } finally {
    server.close();
  }
});
