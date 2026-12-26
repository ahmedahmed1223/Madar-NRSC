import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { parseOgrafTemplateDocument, type OgrafTemplateDocument } from '../../src/shared/ografTemplateDocument';
import { graphicPose, graphicText } from '../../src/shared/ografMotion';
import { certifyNativeTemplate } from '../../src/server/graphicsBuiltinCertification';
import { applyMotion, arrangeLayers, copyGraphicMotion, dataGraphic, moveSelection, pasteGraphicLayers,
  pasteGraphicMotion } from '../../src/components/media/graphicsStudioTools';
import { adjacentGraphicFrame } from '../../src/components/media/GraphicsTimeline';
import { alignGraphic, transformGraphic } from '../../src/components/media/GraphicsCanvas';
import { graphicCategories } from '../../src/components/media/GraphicsCatalog';

const doc: OgrafTemplateDocument = {
  schemaVersion: 1, name: 'الحركة', aspectRatio: '16:9',
  layers: [{ kind: 'text', id: 'a', x: 100, y: 100, width: 200, height: 80, fontSize: 35,
    color: '#ffffff', alignment: 'right', direction: 'rtl', field: 'guest', fieldLabel: 'اسم الضيف',
    fieldRequired: false, fieldMin: 2, fieldMax: 42, value: 'ضيف النشرة', startMs: 0, endMs: 2000,
    opacity: 80, easing: 'linear', entrance: 'fade', entranceMs: 200, exit: 'slideUp', exitMs: 400,
    frames: [{ at: 50, x: 300, y: 100, opacity: 100 }] }],
};

it('matches the Windows midpoint transform and retains rotation on later position-only frames', () => {
  const [layer] = parseOgrafTemplateDocument({ ...doc, layers: [{ ...doc.layers[0], frames: [
    { at: 50, rotation: 180, scale: 200, x: 100, y: 100, opacity: 100 },
    { at: 90, x: 200, y: 100, opacity: 100 },
  ] }] }).layers;
  expect(graphicPose(layer, 500)).toMatchObject({ rotation: 90, scale: 150 });
  expect(graphicPose(layer, 1600)).toMatchObject({ rotation: 180, scale: 200 });
  const pasted = pasteGraphicMotion(doc, new Set(['a']), copyGraphicMotion(layer));
  expect(pasted.layers[0].frames).toEqual(layer.frames);
});

it('renders UTC, two ticker directions and word boundaries without changing the saved field or its value', () => {
  const layer = doc.layers[0];
  if (layer.kind !== 'text') throw new Error('text fixture');
  const value = 'صباح الخير يا وطن';
  const ticker = { ...layer, textMode: 'ticker' as const, textMs: 1000 };
  const words = { ...layer, textMode: 'words' as const, textMs: 1000 };
  expect(graphicText({ ...layer, textMode: 'clockUtc' }, value, 0, new Date('2026-01-01T03:01:09Z')).text).toBe('03:01:09');
  expect(graphicText(ticker, value, 1250)).toEqual({ text: value, ticker: .25 });
  expect(graphicText({ ...ticker, direction: 'ltr' }, value, 250).ticker).toBe(.75);
  expect(graphicText(words, value, 480).text).toBe('صباح الخير');
  expect(graphicText(words, value, 1100).text).toBe(value);
  expect(graphicText(words, value).text).toBe(value);
  const pasted = pasteGraphicMotion(doc, new Set(['a']), copyGraphicMotion(ticker));
  expect(pasted.layers[0]).toMatchObject({ field: 'guest', value: 'ضيف النشرة', textMode: 'ticker', textMs: 1000 });
  expect(() => pasteGraphicMotion({ ...doc, layers: dataGraphic('9:16', 'table', 'a,b\nc,d', '#aa5500') },
    new Set(), copyGraphicMotion(words))).not.toThrow();
});

it('rejects unsafe or ambiguous data before generating native output', () => {
  for (const patch of [{ rotation: 721 }, { scale: 0 }, { scale: 1.1 }, { textMode: 'clockUtc' },
    { textMode: 'clockLocal' }, { textMode: 'words', textMs: 1 }, { textMode: 'ticker', textMs: 120001 },
    { textMs: 1000 }, { autoFit: 'true' }, { textMode: 'url' }, { frames: [{ ...doc.layers[0].frames![0], scale: 500 }] }]) {
    expect(() => parseOgrafTemplateDocument({ ...doc, layers: [{ ...doc.layers[0], ...patch }] })).toThrow();
  }
});

it('turns pasted RTL data into editable rows that survive certification with time and motion options', async () => {
  const table = dataGraphic('9:16', 'table', 'المنطقة\tالقيمة\nالجنوب\t٢٤', '#112233');
  expect(table).toHaveLength(6);
  expect(table[1].x).toBeGreaterThan(table[2].x);
  expect(table[4]).toMatchObject({ value: 'الجنوب', autoFit: true });
  expect(() => dataGraphic('9:16', 'table', 'أ،ب\nج', '#112233')).toThrow();
  expect(() => pasteGraphicMotion({ ...doc, layers: table }, new Set([table[0].id]),
    { ...copyGraphicMotion(doc.layers[0]), textMode: 'words' })).toThrow();
  const source = JSON.stringify({ ...doc, layers: [...table, { ...table[1], id: 'clock', textMode: 'clockUtc' },
    { ...doc.layers[0], textMode: 'ticker', textMs: 1500, autoFit: true, rotation: 30, scale: 70 }] });
  const result = await certifyNativeTemplate({ id: 'test', revision: 1, source, sha256: createHash('sha256').update(source).digest('hex') });
  expect(await (await JSZip.loadAsync(result.packageBytes)).file('template.json')!.async('string')).toBe(source);
  expect(result.evidence.editorialFields.map(f => f.key)).toEqual(['guest']);
});

it('evaluates entrance, interpolated keyframes, hold and exit at precise times', () => {
  const [text] = parseOgrafTemplateDocument(doc).layers;
  expect(graphicPose(text, 0).opacity).toBe(0);
  expect(graphicPose(text, 100).opacity).toBeCloseTo(.41);
  expect(graphicPose(text, 500)).toMatchObject({ x: 200, y: 100, opacity: .9 });
  expect(graphicPose(text, 1300)).toMatchObject({ x: 300, y: 100, opacity: 1 });
  expect(graphicPose(text, 1800)).toMatchObject({ x: 300, y: 60, opacity: .5 });
  const motion = applyMotion(doc, new Set(['a']), 'كشف الشريط');
  expect(graphicPose(motion.layers[0], 250).clip).toBe(.5);
});

it('copies relative motion only and rejects short, locked or out-of-bounds targets atomically', () => {
  const source = doc.layers[0];
  const pattern = copyGraphicMotion(source);
  const target = { ...doc, layers: [{ ...source, id: 'b', x: 500, y: 320, frames: undefined }] };
  const ids = new Set(['b']);
  const pasted = pasteGraphicMotion(target, ids, pattern);
  expect(pasted.layers[0]).toMatchObject({ id: 'b', x: 500, y: 320, frames: [{ at: 50, x: 700, y: 320, opacity: 100 }] });
  expect(applyMotion(pasted, ids, 'بلا حركة').layers[0].frames).toBeUndefined();
  for (const patch of [{ locked: true }, { endMs: 450 }, { x: 1650 }]) {
    expect(() => pasteGraphicMotion({ ...target, layers: [{ ...target.layers[0], ...patch }] }, ids, pattern)).toThrow();
  }
  expect(target.layers[0].frames).toBeUndefined();
});

it('pastes linked fields and groups as separate copies, keeping unrelated original pins unchanged', () => {
  const source = { ...doc.layers[0], group: 'labels' };
  const pasted = pasteGraphicLayers(doc, [source, { ...source, id: 'b' }]);
  const [a,b,c] = pasted.layers;
  expect(a).toEqual(doc.layers[0]);
  expect(b.id).not.toBe(c.id);
  expect(b.group).toBe(c.group);
  expect(b.group).not.toBe('labels');
  if (b.kind !== 'text' || c.kind !== 'text') throw Error('expected text');
  expect(b.field).not.toBe('guest');
  expect(b.field).toBe(c.field);
  expect(parseOgrafTemplateDocument(pasted)).toEqual(pasted);
  expect(new Set(graphicCategories).size).toBe(18);
});

it('aligns the closest center, edge or guide and preserves configurable grid spacing', () => {
  const box = { x: 449, y: 42, width: 100, height: 80 };
  const size = { width: 1000, height: 720 };
  const guides = { smart: true, rulers: false, step: 50, y: 6 };
  expect(alignGraphic(box, size, [], guides, 3).box).toMatchObject({ x: 450, y: 43 });
  expect(alignGraphic(box, size, [{ ...box, y: 40 }], { ...guides, y: undefined }, 3).box.y).toBe(40);
  expect(transformGraphic(box, size, 'move', 30, 60, true, 50)).toMatchObject({ x: 500, y: 100 });
});

it.each([24,25,30,50,60])('steps on exact %s fps boundaries without accumulating rounding drift', fps => {
  let time = 0;
  for (let i = 0; i < fps; i++) time = adjacentGraphicFrame(time, fps, 1);
  expect(time).toBe(1000);
  for (let i = 0; i < fps; i++) time = adjacentGraphicFrame(time, fps, -1);
  expect(time).toBe(0);
});

it('rejects invalid nested motion and inconsistent linked field contracts', () => {
  const [layer] = doc.layers;
  for (const patch of [{ locked: 1 }, { exitMs: 1900 }, { easing: 'script' }, { opacity: -1 },
    { frames: [] }, { frames: [layer.frames![0], layer.frames![0]] }, { frames: [{ ...layer.frames![0], x: 1900 }] },
    { frames: [{ ...layer.frames![0], html: 'unsafe' }] }, { fieldMax: 1 }, { fieldRequired: 'true' }, { field: undefined }]) {
    expect(() => parseOgrafTemplateDocument({ ...doc, layers: [{ ...layer, ...patch }] })).toThrow();
  }
  expect(() => parseOgrafTemplateDocument({ ...doc, layers: [layer, { ...layer, id: 'b', fieldMin: 3 }] })).toThrow();
});

it('moves whole groups within the canvas, honors locks, and distributes by actual widths', () => {
  const layers = [200, 480, 1200].map((x, i) => ({ ...doc.layers[0], id: String(i), group: 'g', x }));
  const template = { ...doc, layers };
  const all = new Set(['0','1','2']);
  expect(moveSelection(template, '0', new Set(), 1720, 100).layers.map(l => l.x)).toEqual([720, 1000, 1720]);
  expect(arrangeLayers(template, all, 'across').layers.map(l => l.x)).toEqual([200, 700, 1200]);
  const locked = { ...doc, layers: [layers[0], { ...layers[1], locked: true }] };
  expect(moveSelection(locked, '0', new Set(), 120, 100)).toBe(locked);
});

it('compiles Arabic chart values and discrete counters into valid editable native layers', () => {
  const chart = dataGraphic('9:16', 'chart', 'شمال، ١٢٠\nجنوب، ٦٠', '#224466');
  const bars = chart.filter(l => l.kind === 'shape');
  expect(bars[0].width).toBe(2 * bars[1].width);
  const counter = dataGraphic('9:16', 'counter', '٢٥٠', '#224466');
  expect(counter.at(-1)).toMatchObject({ value: '250', endMs: 10000 });
  expect(parseOgrafTemplateDocument({ ...doc, aspectRatio: '9:16', layers: [...chart, ...counter] }).layers).toHaveLength(15);
  expect(() => dataGraphic('16:9', 'chart', 'أ، ٠\nب، ٠', '#224466')).toThrow();
});

it('keeps editable field constraints and the exact source in the certified package', async () => {
  const source = JSON.stringify(doc);
  const result = await certifyNativeTemplate({ id: 'example', revision: 2, source,
    sha256: createHash('sha256').update(source).digest('hex') });
  const zip = await JSZip.loadAsync(result.packageBytes);
  expect(await zip.file('template.json')!.async('string')).toBe(source);
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
  expect(manifest.editorialFields).toEqual([{ key: 'guest', label: 'اسم الضيف', minLength: 2, maxLength: 42, required: false }]);
});
