import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { importStudioLayers } from '../../src/shared/ografStudioImport';
import { expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { normalizeInstances } from '../../src/server/ografInstances';
import { checkBulletinOgrafUsage } from '../../src/server/bulletinOgrafUsage';
import { ografInstancesSchema, ografTimingError } from '../../src/shared/ografInstances';
import { ografRevisionChanged } from '../../src/shared/ografStory';
import type { BulletinStory } from '../../src/shared/bulletins';
import { nativeFields, nativeTemplate } from '../../src/server/graphicsBuiltinCertification';
import { buildRundownBundle } from '../../src/services/ografRundownBundle';

const reference = { candidateId: randomUUID(), revision: 1 };
it('imports only data from the actual bilingual Studio fixture and reports unsupported layers', () => {
  const source = JSON.parse(readFileSync('tests/fixtures/ograf-output-rehearsal/arabic-two-items.ogs', 'utf8'));
  source.compositions[0].layers.push({ element: { type: 'script', content: 'invalid-script' } });
  const result = importStudioLayers(JSON.stringify(source));
  expect(result.document.layers).toMatchObject([{ kind: 'text', field: 'guest' }, { kind: 'text', field: 'role' }]);
  expect(result.omitted).toEqual([3]);
  expect(JSON.stringify(result.document)).not.toContain('invalid-script');
});
it('converts Studio rectangle fills and omits unsupported paint values', () => {
  const source = JSON.parse(readFileSync('tests/fixtures/ograf-output-rehearsal/arabic-two-items.ogs', 'utf8'));
  source.compositions[0].layers = ['#3b3f4a', 'transparent'].map(fill => ({
    element: { type: 'rectangle', fill },
    keyframes: [{ frame: 0, transform: { x: 860, y: 440, width: 200, height: 200, rotation: 0, opacity: 1 } }],
  }));
  const result = importStudioLayers(JSON.stringify(source));
  expect(result.document.layers).toMatchObject([{ kind: 'shape', color: '#3b3f4a', x: 860, y: 440 }]);
  expect(result.omitted).toEqual([2]);
});
const item = (n = 1) => ({ id: randomUUID(), reference, layer: n, hidden: false, durationMs: 3000, startMs: 0,
  values: [{ key: 'guest', text: 'ضيف ' + n }] });

it('preserves omitted appearances, rejects copied files and duplicates, and invalidates editorial sign-off on edits', () => {
  const items = [item(), item(2)];
  const before = { ografInstances: items };
  const legacy = {};
  expect(normalizeInstances(before, legacy)).toBe(false);
  expect(legacy).toEqual(before);
  expect(normalizeInstances(before, { ografInstances: [] })).toBe(true);
  expect(ografRevisionChanged(before, { ografInstances: items.slice().reverse() })).toBe(true);
  expect(ografRevisionChanged(before, { ografInstances: [items[0], { ...items[1], hidden: true }] })).toBe(true);
  expect(ografInstancesSchema.safeParse([items[0], items[0]]).success).toBe(false);
  expect(ografInstancesSchema.safeParse([{ ...items[0], source: 'blob' }]).success).toBe(false);
  expect(ografInstancesSchema.safeParse(Array.from({length: 50}, (_, i) => item(i))).success).toBe(true);
  expect(ografInstancesSchema.safeParse(Array.from({length: 51}, (_, i) => item(i))).success).toBe(false);
  expect(ografTimingError([item(), item()])).toContain('يتداخل');
  expect(ografTimingError([item(), { ...item(), hidden: true }])).toBeNull();
  expect(ografTimingError([item(), { ...item(), startMs: 3000 }], 6)).toBeNull();
  expect(ografTimingError([item()], 2)).toContain('نهاية');
});

it('rejects overlaps with the implicit primary layer on save, legacy writes and bundle export', async () => {
  const timing = { mode: 'timed' as const, inMs: 3000, outMs: 5000, uploadId: 'video', values: [] };
  const extra = { ...item(0), startMs: 4999 };
  const before = { approvedOgraf: reference, approvedOgrafUsage: timing, ografInstances: [item(0)] } as BulletinStory;
  const save = (after: Partial<BulletinStory>) => checkBulletinOgrafUsage({} as never, {} as never, true, undefined,
    before, { approvedOgraf: reference, ...after } as BulletinStory);
  expect(() => save({ ografInstances: [extra] })).toThrow('القالب الأساسي على الطبقة 0');
  expect(() => save({ approvedOgrafUsage: { ...timing, inMs: 2999 } })).toThrow('القالب الأساسي على الطبقة 0');
  const loader = vi.fn();
  await expect(buildRundownBundle([{ ...before, ografInstances: [extra] }], new AbortController().signal, loader))
    .rejects.toThrow('القالب الأساسي على الطبقة 0');
  expect(loader).not.toHaveBeenCalled();
  expect(ografTimingError([item(0), { ...item(0), startMs: 5000 }, { ...extra, hidden: true },
    { ...extra, layer: 1 }, { ...extra, startMs: undefined }], 8, timing)).toBeNull();
  expect(ografTimingError([extra], 8, { mode: 'static' })).toBeNull();
});

it('bundles 100 three-design stories as exactly 3 verified files with 300 independent cues and excludes hidden or floated content', async () => {
  const references = [reference, { ...reference, candidateId: randomUUID() }, { ...reference, candidateId: randomUUID() }];
  const stories = Array.from({ length: 101 }, (_, i) => ({
    id: String(i), script: 'private', floated: i === 100, approvedOgraf: references[0],
    ografInstances: [ ...references.slice(1).map((ref, j) => ({ ...item(i + j), layer: j, reference: ref })),
      { ...item(), hidden: true, reference: { ...reference, revision: 2 } } ],
  } as BulletinStory));
  const loader = vi.fn(async () => ({ hash: randomUUID(), bytes: new ArrayBuffer(23) }));
  const bytes = await buildRundownBundle(stories, new AbortController().signal, loader);
  expect(loader).toHaveBeenCalledTimes(3);
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  expect(Object.keys(zip.files)).toHaveLength(4);
  const raw = await zip.file('rundown.json')!.async('text');
  expect(raw).not.toContain('private');
  const { rundown, designs } = JSON.parse(raw);
  expect(rundown).toHaveLength(100);
  expect(rundown.every((s: { cues: object[] }) => s.cues.length === 3)).toBe(true);
  expect(rundown[0].cues[1].values[0].text).toBe('ضيف 0');
  expect(rundown[99].cues[1].values[0].text).toBe('ضيف 99');
  expect(designs).toHaveLength(3);
  loader.mockRejectedValueOnce(new Error('scope revoked'));
  await expect(buildRundownBundle(stories, new AbortController().signal, loader)).rejects.toThrow('scope revoked');
});

it('allows native entrance animation and local raster logos only', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/VscvDQAAAABJRU5ErkJggg==';
  const parse = (extra: object) => nativeTemplate(JSON.stringify({ schemaVersion: 1, name: 'شارة', aspectRatio: '16:9',
    layers: [{ kind: 'logo', png, id: 'logo', x: 50, y: 40, width: 120, height: 120, startMs: 0, endMs: 1000,
      entrance: 'slideUp', entranceMs: 200, ...extra }] }));
  expect(nativeFields(parse({})!)).toEqual([]);
  expect(parse({ png: 'https://example.invalid/image.png' })).toBeNull();
  expect(parse({ entrance: 'script' })).toBeNull();
  expect(parse({ entranceMs: 4000 })).toBeNull();
});
