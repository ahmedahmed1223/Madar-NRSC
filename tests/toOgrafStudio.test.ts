import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { expect, it } from 'vitest';
import { projectOgrafEditorialFields } from '../src/shared/ografEditorialFields';
import type { OgrafTemplateDocument } from '../src/shared/ografTemplateDocument';
import { toOgrafStudio } from '../src/shared/toOgrafStudio';

const base = { x: 90, y: 300, width: 900, height: 120, startMs: 0, endMs: 4000 };
const text = { ...base, id: 'a', kind: 'text', color: '#ffffff', fontSize: 48, direction: 'rtl',
  alignment: 'right', value: 'موجز فلسطين', fieldLabel: 'عنوان الموجز', field: 'headline', fieldMax: 72, fieldMin: 2 } as const;
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQKK0EAAGXAP/XeyBSAAAAAElFTkSuQmCC';
const logo = { ...base, kind: 'logo', width: 100, id: 'logo', png } as const;
const template: OgrafTemplateDocument = { name: 'حزمة النشرة', schemaVersion: 1, aspectRatio: '9:16', layers: [
  { ...base, id: 'bar', kind: 'shape', color: '#112233', locked: true, group: 'g1', startMs: 200,
    entrance: 'slideRight', entranceMs: 300, exit: 'slideUp', exitMs: 200 },
  { ...text, group: 'g1', autoFit: true, opacity: 90, frames: [{ at: 50, x: 100, y: 420, opacity: 100, rotation: 25, scale: 110 }] },
  { ...text, id: 'b', y: 600, textMode: 'words', textMs: 1000 },
  { ...text, id: 'c', y: 800, textMode: 'ticker', textMs: 3000 },
  { ...base, kind: 'text', value: 'الساعة', color: '#ffffff', id: 'clock', x: 20, y: 30, fontSize: 36,
    direction: 'ltr', alignment: 'left', textMode: 'clockUtc' },
  logo, { ...logo, id: 'second', y: 900 },
] };

it('creates independent editable Studio projects with shared field bindings, layer groups, assets and frames', () => {
  const original = structuredClone(template);
  const output = toOgrafStudio(template);
  const project = JSON.parse(output.source);
  expect(template).toEqual(original);
  expect(project.id).not.toBe(JSON.parse(toOgrafStudio(template).source).id);
  expect(project.documentVersion).toBe(37);
  const scene = project.compositions[0];
  expect(scene).toMatchObject({ id: project.mainCompositionId, width: 1080, height: 1920, frameRate: 50 });
  expect(scene.layers[0]).toMatchObject({ isLocked: true, groupId: scene.layout.layerGroups[0].id, element: { type: 'rectangle', fill: '#112233' } });
  expect(scene.layers[0].keyframes.find((k: {frame:number}) => k.frame === 10).transform).toMatchObject({ opacity: 0, x: 990 });
  expect(scene.layers[1].keyframes.find((k: {frame:number}) => k.frame === 100).transform).toMatchObject({
    rotation: 25, width: 990, height: 132, opacity: 1, x: 55, y: 414,
  });
  expect(scene.transitions.reduce((duration: number, tr: {durationFrames:number}) => duration + tr.durationFrames, 0)).toBe(200);
  expect(scene.dataFields).toHaveLength(1);
  expect(scene.dataFields[0]).toMatchObject({ key: 'headline', label: 'عنوان الموجز', defaultValue: 'موجز فلسطين',
    required: true, constraints: { minLength: 2, maxLength: 72 } });
  for (const layer of scene.layers.slice(1,4)) {
    expect(layer.element.direction).toBe('rtl');
    expect(layer.bindings).toEqual([{ targetProperty: 'content', fieldId: scene.dataFields[0].id }]);
  }
  expect(scene.layers[2].element.textAnimation.type).toBe('word-reveal');
  expect(scene.layers[3].element.crawl.direction).toBe('right');
  expect(scene.layers[4].element.clock.timeZone).toBe('UTC');
  expect(scene.assets).toHaveLength(1);
  expect(scene.layers[5].element.src).toBe('asset:' + scene.assets[0].id);
  expect(scene.layers[6].element.src).toBe(scene.layers[5].element.src);
  expect(output.omitted.join(' ')).toMatch(/تصغير الخط.*الكلمات.*الشريط/);
});

it('keeps simple fields exact, reports unavailable media and effects, rejects arbitrary properties', () => {
  const simple = { ...template, aspectRatio: '16:9' as const, layers: [text] };
  expect(toOgrafStudio(simple).omitted).toEqual([]);
  const image = { ...base, kind: 'image' as const, mediaId: 'privateMedia', id: 'ref' };
  const output = toOgrafStudio({ ...template, layers: [{ ...text, entrance: 'reveal', entranceMs: 400 }, image] });
  expect(output.source).not.toContain('privateMedia');
  expect(output.omitted.join(' ')).toMatch(/القناع.*صورة المكتبة/);
  expect(() => toOgrafStudio({ ...template, layers: [image] })).toThrow(/لا توجد طبقات/);
  expect(() => toOgrafStudio({ ...template, layers: [{ ...text, field: 'constructor' }] })).toThrow(/المحجوز/);
  expect(() => toOgrafStudio({ ...template, layers: [{ ...text, fieldMax: 3 }] })).toThrow(/طول القيمة/);
  expect(() => toOgrafStudio({ ...template, layers: [{ ...logo, png: 'data:image/svg+xml,unsafe' }] })).toThrow();
  expect(() => toOgrafStudio({ ...template, extra: true } as OgrafTemplateDocument)).toThrow();
});

it('holds before the foreground exits even when a background has no exit effect', () => {
  const layers = [{ ...base, id: 'back', kind: 'shape' as const, color: '#112233' },
    { ...text, exit: 'fade' as const, exitMs: 500 }];
  const output = toOgrafStudio({ ...template, layers });
  const scene = JSON.parse(output.source).compositions[0];
  expect(scene.transitions.map((item: { durationFrames: number }) => item.durationFrames)).toEqual([175, 25]);
  expect(scene.layers[1].keyframes.at(-2)).toMatchObject({ frame: 175, transform: { opacity: 1 } });
  expect(scene.layers[1].keyframes.at(-1)).toMatchObject({ frame: 200, transform: { opacity: 0 } });
});

// Optional offline contract test. Supply a trusted checkout of the pinned release with its dependencies.
// Bundle only the immutable upstream parser/validator/compiler. The synthetic document stays JSON data.
it.runIf(process.env.MADAR_OGRAF_UPSTREAM_DIR)('passes the pinned Studio parser, project validation and descriptor compiler', () => {
  const root = resolve(process.env.MADAR_OGRAF_UPSTREAM_DIR!);
  const pin = JSON.parse(readFileSync('integrations/ograf-studio/upstream.json', 'utf8'));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  expect(git('rev-parse', 'HEAD')).toBe(pin.commit);
  expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version).toBe(pin.version);
  expect(git('status', '--porcelain', '--', 'packages', 'apps/editor/src/state/studioDocument.ts')).toBe('');
  const alias = Object.fromEntries(['scene-model','codegen','validation','ograf-types','ograf-runtime','authoring-core']
    .map(name => ['@ograf-editor/' + name, join(root, 'packages', name, 'src/index.ts')]));
  const check = buildSync({ alias, bundle: true, platform: 'node', format: 'cjs', write: false,
    external: ['@ograf-editor/agent-tools/template-set-storage'],
    stdin: { resolveDir: root, contents: `
      const { parseProjectSource } = require('./apps/editor/src/state/studioDocument.ts');
      const { validateProject } = require('./packages/validation/src/validateProject.ts');
      const { validateManifest } = require('./packages/validation/src/validateManifest.ts');
      const { assembleManifest } = require('./packages/codegen/src/assembleManifest.ts');
      const { getLayerTransformAtFrame } = require('./packages/scene-model/src/layerAnimation.ts');
      const { compileDescriptor } = require('./packages/codegen/src/compileDescriptor.ts');
      const { compileDataSchema } = require('./packages/codegen/src/compileDataSchema.ts');
      const project = parseProjectSource(process.env.MADAR_SYNTHETIC_DOCUMENT);
      const result = validateProject(project);
      const scene = project.compositions[0];
      const descriptor = compileDescriptor(scene);
      const manifest = validateManifest(assembleManifest(project, scene, descriptor));
      const pose = getLayerTransformAtFrame(scene.layers[1],100);
      console.log(JSON.stringify({result, manifest, pose, layers: descriptor.layers.length, data: compileDataSchema(scene)}));
    ` } });
  const output = execFileSync(process.execPath, ['-'], { input: check.outputFiles[0].text, encoding: 'utf8',
    env: { ...process.env, MADAR_SYNTHETIC_DOCUMENT: toOgrafStudio(template).source } });
  const compiled = JSON.parse(output);
  expect(compiled.result.errors).toEqual([]);
  expect(compiled.result.valid).toBe(true);
  expect(compiled.manifest.errors).toEqual([]);
  expect(compiled.manifest.valid).toBe(true);
  expect(compiled.pose).toMatchObject({ x: 55, y: 414, rotation: 25, opacity: 1, width: 990, height: 132 });
  expect(compiled.layers).toBe(template.layers.length);
  expect(projectOgrafEditorialFields(compiled.data)).toEqual([{ key: 'headline', label: 'عنوان الموجز',
    minLength: 2, maxLength: 72, required: true }]);
}, 30_000);
