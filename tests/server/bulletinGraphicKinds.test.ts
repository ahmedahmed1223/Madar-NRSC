import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { bulletinGraphicsDoc } from '../../src/services/documents/builders';
import {
  bulletinGraphicKindsOf, bulletinTypeSettingsError, graphicForKind, prepareStoryGraphics, storyError,
  graphicFieldValueError, switchGraphicTemplate, type BulletinTypeSettings, type GraphicKindDefinition,
} from '../../src/shared/bulletins';

const variant = { id: 'bgk-location', name: 'اسم الموقع', base: 'TITLE' as const };
const settings = { bulletinGraphicLabels: { TITLE: 'الشريط السفلي' }, bulletinGraphicKinds: [variant] };

it('validates and snapshots positional types even when only the field type changes', () => {
  const typed: GraphicKindDefinition = { ...variant, fields: ['السعر', 'النص'], fieldTypes: ['number', 'long'] };
  const config: BulletinTypeSettings = {
    bulletinGraphicKinds: [typed], bulletinGraphicFields: { MAP: ['اليوم'] }, bulletinGraphicFieldTypes: { MAP: ['date'] },
  };
  expect(bulletinTypeSettingsError(config)).toBeNull();
  expect(bulletinTypeSettingsError({ ...config, bulletinGraphicFieldTypes: { MAP: [] } })).toBeTruthy();
  expect(bulletinTypeSettingsError({ bulletinGraphicKinds: [{ ...typed, fieldTypes: ['text', 'bad' as never] }] })).toBeTruthy();
  expect(bulletinTypeSettingsError({ bulletinGraphicFieldTypes: { MAP: ['long'] } })).toBeTruthy();
  const map = bulletinGraphicKindsOf(config).find(item => item.id === 'MAP')!;
  const graphics = [graphicForKind(typed, ['١٢٫۵', 'تفاصيل']), graphicForKind(map, ['2028-02-29'])];
  expect(prepareStoryGraphics(graphics)[0].lines[0]).toBe('١٢٫۵');
  expect(graphics[1].fieldTypes).toEqual(['date']);
  const story = { bulletinId: 'b', slug: 'محلي', rank: 1, type: 'READER', status: 'DRAFT', script: '', graphics };
  expect(storyError(story, config)).toBeNull();
  expect(storyError({ ...story, graphics: [graphicForKind(typed, ['خبر'])] }, config)).toContain('السعر');
  expect(storyError({ ...story, graphics: [graphicForKind(map, ['2026-02-29'])] }, config)).toContain('اليوم');
  const next: GraphicKindDefinition = { ...typed, fieldTypes: ['text', 'long'] };
  const after = { ...config, bulletinGraphicKinds: [next] };
  expect(storyError(story, after)).toBeTruthy();
  expect(storyError(story, after, { graphics })).toBeNull();
  expect(switchGraphicTemplate(next, graphics[0])).toEqual({ ...graphics[0], fieldTypes: next.fieldTypes });
  expect(graphicFieldValueError('date', '0000-01-01')).toBeTruthy();
  expect(graphicFieldValueError('time', '23:59')).toBeNull();
  expect(graphicFieldValueError('time', '24:01')).toBeTruthy();
  expect(graphicFieldValueError('url', 'https://example.com/خبر')).toBeNull();
  expect(graphicFieldValueError('url', 'ftp://example.com/')).toBeTruthy();
});

it('sorts templates, retires names for reuse and keeps historical definitions immutable', () => {
  const order = [variant.id, 'MAP'];
  const sorted = { ...settings, bulletinGraphicOrder: order };
  expect(bulletinGraphicKindsOf(sorted).slice(0, 2).map(item => item.id)).toEqual(order);
  expect(bulletinTypeSettingsError({ ...settings, bulletinGraphicOrder: [...order, 'MAP'] })).toBeTruthy();
  expect(bulletinTypeSettingsError({ ...settings, bulletinGraphicOrder: ['unknown'] })).toBeTruthy();
  const bulletinGraphicDeleted = [variant.id, 'TITLE'];
  expect(bulletinTypeSettingsError({ ...sorted, bulletinGraphicDeleted })).toBeTruthy();
  const retired: BulletinTypeSettings = {
    ...sorted, bulletinGraphicDeleted, bulletinGraphicArchivedBases: ['TITLE'],
    bulletinGraphicKinds: [{ ...variant, archived: true }, { ...variant, id: 'bgk-new' }],
  };
  expect(bulletinTypeSettingsError(retired, sorted)).toBeNull();
  expect(bulletinTypeSettingsError({ ...retired, bulletinGraphicDeleted: [] }, retired)).toBeTruthy();
  expect(bulletinTypeSettingsError({ ...retired, bulletinGraphicLabels: { TITLE: 'تعديل' } }, retired)).toBeTruthy();
  const graphics = [graphicForKind(variant, ['القدس']), { kind: 'TITLE' as const, lines: ['نابلس'] }];
  const story = { bulletinId: 'b', slug: 'محلي', rank: 1, type: 'READER', status: 'DRAFT', script: '', graphics };
  expect(storyError(story, retired)).toBeTruthy();
  expect(storyError(story, retired, { graphics })).toBeNull();
  const forty = Array.from({ length: 40 }, (_, i) => ({ ...variant, name: 'موقع ' + i, id: 'bgk-' + i }));
  expect(bulletinTypeSettingsError({ ...retired, bulletinGraphicKinds: [{ ...variant, archived: true }, ...forty] })).toBeNull();
});

it('does not silently overwrite a customized factory template or lose an existing factory link', () => {
  const place = bulletinGraphicKindsOf().find(item => item.id === 'bgk-default-place')!;
  const saved = { bulletinGraphicKinds: [{ ...place, name: 'موقع الحدث' }] };
  expect(bulletinTypeSettingsError(saved, {})).toBeNull();
  expect(bulletinTypeSettingsError({}, saved)).toBeTruthy();
  const legacy = { bulletinGraphicKinds: [{ ...variant, name: place.name }] };
  expect(bulletinTypeSettingsError(legacy)).toBeNull();
  expect(bulletinTypeSettingsError(legacy, {})).toBeTruthy();
  expect(bulletinGraphicKindsOf(legacy).filter(item => item.name === place.name)).toEqual(legacy.bulletinGraphicKinds);
});

it('keeps positional values and prior labels when the station reconfigures a template', () => {
  const fields = ['الاسم', 'الصفة', 'المكان'];
  const config = { bulletinGraphicFields: { STRAP: fields } };
  const strap = bulletinGraphicKindsOf(config).find(kind => kind.id === 'STRAP')!;
  const graphics = prepareStoryGraphics([graphicForKind(strap, [' زيد ', '', 'نابلس', 'البلدة القديمة']), graphicForKind(strap)]);
  expect(graphics).toEqual([{ kind: 'STRAP', fields, lines: ['زيد', '', 'نابلس\nالبلدة القديمة'] }]);
  const story = { bulletinId: 'b', slug: 'محلي', rank: 1, type: 'READER', status: 'DRAFT', script: '', graphics };
  expect(storyError(story, config)).toBeNull();
  expect(storyError(story, {})).toBeTruthy();
  expect(storyError(story, {}, { graphics })).toBeNull();
  expect(storyError({ ...story, graphics: [...graphics, ...graphics] }, {}, { graphics })).toBeTruthy();
  expect(storyError({ ...story, graphics: [{ ...graphics[0], lines: ['زيد'] }] }, config)).toBeTruthy();
  expect(storyError({ ...story, graphics: [{ ...graphics[0], lines: [1, '', ''] }] }, config)).toBeTruthy();
  const legacy = [{ kind: 'STRAP' as const, lines: ['زيد'] }];
  expect(storyError({ ...story, graphics: legacy }, config, { graphics: legacy })).toBeNull();
});

it('validates field labels on built-in and station templates', () => {
  for (const fields of [[], [' '], ['الاسم', 'الاِسم'], ['س'.repeat(81)], Array.from({ length: 9 }, (_, i) => String(i))]) {
    expect(bulletinTypeSettingsError({ bulletinGraphicFields: { TITLE: fields } })).toBeTruthy();
    expect(bulletinTypeSettingsError({ bulletinGraphicKinds: [{ ...variant, fields }] })).toBeTruthy();
  }
});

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

    const template = { ...variant, fields: ['المكان', 'المنطقة', 'المصدر'] };
    const templates = { bulletinGraphicKinds: [template], bulletinGraphicFields: { STRAP: ['الاسم'] } };
    expect(await save(admin, 'settings', 'singleton', templates)).toBe(true);
    expect(server.db.getRow('settings', 'singleton')!.d).toMatchObject(templates);
    const formatted = graphicForKind(template, ['القدس', '', 'المراسل']);
    const formattedId = 'bst-formatted-graphic';
    expect(await save(writer, 'bulletinStories', formattedId, { ...story, graphics: [graphic] })).toBe(false);
    expect(await save(writer, 'bulletinStories', formattedId, { ...story, graphics: [formatted] })).toBe(true);
    expect(await save(admin, 'settings', 'singleton', archive)).toBe(true);
    expect(await save(writer, 'bulletinStories', formattedId, { status: 'READY' })).toBe(true);
    const updated = server.db.getRow('bulletinStories', formattedId)!.d;
    expect(updated.graphics).toEqual([formatted]);
    const sheet = bulletinGraphicsDoc(server.db.getRow('bulletins', story.bulletinId)!.d, [updated], { bulletinTypes: archive });
    expect(sheet.blocks[0]).toMatchObject({ rows: [{ cells: ['1', story.slug, 'موقع الحدث', 'المكان: القدس\nالمصدر: المراسل'] }] });
  } finally {
    server.close();
  }
});
