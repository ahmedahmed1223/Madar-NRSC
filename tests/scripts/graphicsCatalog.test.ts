import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { readBundleFile, readRehearsal } from '../../scripts/graphics-lab/rehearsalBundle';

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const reference = { candidateId: randomUUID(), revision: 8 };
const base = { id: 'news', name: 'الأخبار', main: 'main.js', supportsRealTime: true, stepCount: 1 };
const field = { type: 'string', title: 'النص', gddType: 'single-line', maxLength: 16 };

// Mirror Studio's v1 discovery and conditional patch contracts. Different text
// fields for two states of the same lane catch accidental permission unions.
function manifest() {
  const states = [
    ['guest', 'strap', 'person', 'مريم'],
    ['breaking', 'strap', 'headline', 'خبر عاجل'],
    ['crawl', 'ticker', 'text', 'أخبار اليوم'],
  ].map(([id, slotId, key, value]) => ({
    id, name: id, slotId, templateId: id + '-template', actions: [], defaults: { [key]: value },
    schema: { type: 'object', properties: { [key]: field }, default: { [key]: value }, additionalProperties: false },
  }));
  const templates = states.map(state => ({ id: state.templateId, name: state.name }));
  const slots = [
    { id: 'strap', name: 'تعريف', stateIds: ['guest', 'breaking'], requireOn: [], blockWhileActive: [] },
    { id: 'ticker', name: 'الشريط', stateIds: ['crawl'], requireOn: ['strap'], blockWhileActive: [] },
  ];
  const defaults = { slots: {
    strap: { stateId: 'guest', data: states[0].defaults },
    ticker: { stateId: '', data: states[2].defaults },
  } };
  const properties = Object.fromEntries(slots.map(slot => [slot.id, {
    properties: { stateId: { enum: ['', ...slot.stateIds] } },
  }]));
  const actions = ['transition.take', 'transition.patch', 'transition.out', 'transition.clear'].map(id => ({
    id, name: id, schema: { type: 'object', properties: { slotId: { enum: slots.map(slot => slot.id) } },
      additionalProperties: false,
      allOf: slots.map(slot => ({
        if: { properties: { slotId: { const: slot.id } } },
        then: { ...properties[slot.id], allOf: states.filter(state => state.slotId === slot.id).map(state => ({
          if: { properties: { stateId: { const: state.id } } },
          then: { properties: { data: { ...state.schema, default: {} } } },
        })) },
      })),
    },
  }));
  return structuredClone({ ...base, customActions: actions, v_ografTransitionLogic: { version: 1 },
    schema: { type: 'object', properties: { slots: { properties } }, default: defaults },
    v_ografDiscovery: { version: 1, kind: 'package',
      catalog: { version: 1, id: base.id, name: base.name, templates, states, slots, defaults, actions } },
  });
}

function pack(data: unknown, edit?: (zip: JSZip) => void) {
  const zip = new JSZip().file('news.ograf.json', JSON.stringify(data))
    .file('main.js', 'throw Error("no module execution in the loader")')
    .file('README.md', 'Operator notes').file('licenses/OGRAF-STUDIO-AGPL-3.0.txt', 'License');
  edit?.(zip);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function bundle(bytes: Buffer, values: {key: string; text: string}[] = []) {
  const file = 'designs/' + sha(bytes) + '.zip';
  const data = { schemaVersion: 1, purpose: 'REHEARSAL_ONLY', designs: [{ file, ...reference }],
    rundown: [{ storyId: 'story', cues: [{ id: 'primary', reference, values }] }] };
  return new JSZip().file('rundown.json', JSON.stringify(data)).file(file, bytes, { createFolders: false })
    .generateAsync({ type: 'nodebuffer' });
}

it('opens a selected, pinned Studio file without treating arbitrary ZIPs as standalone packages', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'madar-catalog-'));
  try {
    const file = join(folder, 'News.OGRAF.zip'), other = join(folder, 'News.zip');
    const bytes = await pack(manifest());
    await writeFile(file, bytes);
    await writeFile(other, bytes);
    await expect(readBundleFile(file, 'f'.repeat(64))).rejects.toThrow(/SHA-256/);
    await expect(readBundleFile(other, sha(bytes))).rejects.toThrow(/rundown/);
    const { cues, packages } = await readBundleFile(file, sha(bytes).toUpperCase());
    expect(cues).toMatchObject([{ id: 'primary', storyId: base.name, layer: 0, revision: 1, values: [] }]);
    const pkg = packages.get(cues[0].file);
    if (pkg?.kind !== 'ograf') throw Error('Expected OGraf');
    expect([...pkg.files.keys()].sort()).toEqual(['main.js', 'news.ograf.json']);
    expect(pkg.fields).toEqual([]);
    expect(pkg.catalog?.slots[1]).toMatchObject({ requireOn: ['strap'] });
    expect(pkg.catalog?.states.map(s => [s.id, s.fields.map(f => f.key), s.values])).toEqual([
      ['guest', ['person'], [{ key: 'person', text: 'مريم' }]],
      ['breaking', ['headline'], [{ key: 'headline', text: 'خبر عاجل' }]],
      ['crawl', ['text'], [{ key: 'text', text: 'أخبار اليوم' }]],
    ]);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

it('retains bundled identity, verifies state fields and denies global cue overrides', async () => {
  const design = await pack(manifest());
  const bytes = await bundle(design);
  const { cues, packages } = await readRehearsal(bytes, sha(bytes));
  expect(cues).toMatchObject([{ storyId: 'story', revision: 8, values: [] }]);
  expect(packages.get(cues[0].file)?.catalog?.states).toHaveLength(3);
  const unsafe = await bundle(design, [{ key: 'person', text: 'بديل' }]);
  await expect(readRehearsal(unsafe, sha(unsafe))).rejects.toThrow(/values/);
  await expect(readRehearsal(bytes, sha(bytes), true)).rejects.toThrow();
});

it('uses only validated public text defaults in ordinary standalone graphics', async () => {
  const graphic = { ...base, v_ografDiscovery: { version: 1, kind: 'graphic' },
    schema: { type: 'object', required: ['guest'], properties: {
      guest: { ...field, default: 'ضيف' }, dark: { type: 'boolean', default: true },
    } } };
  const bytes = await pack(graphic);
  expect((await readRehearsal(bytes, sha(bytes), true)).cues[0].values).toEqual([{ key: 'guest', text: 'ضيف' }]);
  graphic.schema.properties.guest.default = 'x'.repeat(17);
  const changed = await pack(graphic);
  await expect(readRehearsal(changed, sha(changed), true)).rejects.toThrow();
});

it.each<[string, (m: any, c: any) => void]>([
  ['unrecognized version', m => { m.v_ografDiscovery.version++; }],
  ['missing catalog', m => { delete m.v_ografDiscovery; }],
  ['false package marker', m => { m.v_ografDiscovery = { version: 1, kind: 'graphic' }; }],
  ['inconsistent identity', (_, c) => { c.id = 'another'; }],
  ['duplicate state', (_, c) => { c.states.push(c.states[0]); }],
  ['dangling state', (_, c) => { c.states[0].slotId = 'ticker'; }],
  ['missing template', (_, c) => { c.states[0].templateId = 'other'; }],
  ['unresolved slot', (_, c) => { c.slots[0].requireOn = ['other']; }],
  ['unknown startup field', (_, c) => { c.defaults.slots.strap.data = { internal: 'not exposed' }; }],
  ['missing action', (_, c) => { c.actions.pop(); }],
  ['changed public form', (_, c) => { c.states[0].schema.properties = { text: field }; }],
  ['ambiguous patch guard', (_, c) => { c.actions[1].schema.allOf.push(c.actions[1].schema.allOf[0]); }],
  ['reserved property', (_, c) => { c.states[0].schema.properties = JSON.parse('{"__proto__":{}}'); }],
  ['missing thumbnail', m => { m.v_ografDockThumbnails = { 'guest-template': 'assets/dock-thumbnails/img.png' }; }],
  ['oversize text', (_, c) => { c.states[1].defaults.headline = c.states[1].schema.default.headline = 'x'.repeat(17); }],
  ['remote requirement', m => { m.renderRequirements = [{ accessToPublicInternet: true }]; }],
])('fails closed with %s even under an updated pin', async (_, edit) => {
  const data = manifest();
  edit(data, data.v_ografDiscovery.catalog);
  const bytes = await pack(data);
  await expect(readRehearsal(bytes, sha(bytes), true)).rejects.toThrow();
});

it.each(['../logo.png', 'a/../assets/', '/root.png', 'licenses/shared.js', 'assets/logo.png', 'rundown.json'])(
  'rejects unsafe, ambiguous or unexpected archive path %s', async path => {
    const bytes = await pack(manifest(), zip => {
      zip.file('assets/Logo.png', 'image').file(path, 'extra', { createFolders: false });
    });
    await expect(readRehearsal(bytes, sha(bytes), true)).rejects.toThrow();
  });

it('does not let local names override the central directory', async () => {
  const bytes = await pack(manifest());
  bytes.write('base.js', bytes.lastIndexOf('main.js'));
  await expect(readRehearsal(bytes, sha(bytes), true)).rejects.toThrow(/ZIP path/);
});

const action = (id: string) => ({ id, name: id });
const clock = 'clock:' + encodeURIComponent('["instance","layer:3"]') + ':restart';
const custom = {
  id: 'score', name: 'ضبط النتيجة', schema: {
    type: 'object', properties: {
      home: { type: 'integer', title: 'المحلي', maximum: 25, minimum: 0, default: 0 },
      mark: { type: 'boolean', default: false },
      team: { type: 'string', enum: ['فريق أ', 'فريق ب'], minLength: 1, maxLength: 10, default: 'فريق أ' },
      rate: { type: 'number', minimum: .1, maximum: 2, default: .75 },
    }, required: ['home'], additionalProperties: false,
  },
};

it('projects only explicitly supported scalar action fields and no-argument commands', async () => {
  const graphic = { ...base, v_ografDiscovery: { version: 1, kind: 'graphic' },
    customActions: [custom, action('showName'), action(clock), action('loop.pause'), action('transition.out'),
      action('template.action'), action('load'), action('constructor'), action('clock:bad%:start'),
      action('ambiguous'), action('ambiguous'), action('clock:layer:erase')] };
  const bytes = await pack(graphic);
  const { packages, cues } = await readRehearsal(bytes, sha(bytes), true);
  const tools = packages.get(cues[0].file)?.tools;
  expect(tools?.map(t => t.id)).toEqual(['score', 'showName', clock]);
  expect(tools?.[0].fields).toMatchObject([
    { key: 'home', label: 'المحلي', type: 'integer', minimum: 0, maximum: 25, default: 0, required: true },
    { key: 'mark', label: 'mark', type: 'boolean', default: false, required: false },
    { key: 'team', type: 'string', enum: ['فريق أ', 'فريق ب'], minLength: 1, maxLength: 10, default: 'فريق أ' },
    { key: 'rate', type: 'number', minimum: .1, maximum: 2, default: .75 },
  ]);
  expect(tools?.[1].fields).toEqual([]);
  expect(tools?.[2].fields).toEqual([]);
});

it('omits unsafe action contracts without invalidating a compatible template', async () => {
  const invalid = [
    { type: 'object', properties: {} },
    { type: 'array', items: { type: 'string' } },
    { type: 'number', default: 2, maximum: 1 },
    { type: 'integer', default: 1.5 },
    { type: 'boolean', default: 0 },
    { type: 'string', pattern: 'abc' },
    { type: 'string', maxLength: 251 },
    { type: 'string', enum: ['A', 'B'], default: 'C' },
    { type: 'string', enum: [1, 'B'] },
  ].map((input, i) => ({ ...action('tool' + i), schema: {
    type: 'object', properties: { input }, additionalProperties: false,
  } }));
  const graphic = { ...base, v_ografDiscovery: { version: 1, kind: 'graphic' },
    customActions: [...invalid, action('guest'),
      { ...action('bad'), schema: { type: 'object', additionalProperties: true, properties: {} } },
      { ...action('bad2'), schema: { type: 'object', properties: JSON.parse('{"__proto__":{"type":"string"}}') } },
      { ...action('bad3'), schema: { type: 'object', properties: {}, required: ['other'] } },
    ] };
  const bytes = await pack(graphic);
  const { packages, cues } = await readRehearsal(bytes, sha(bytes), true);
  expect(packages.get(cues[0].file)?.tools).toEqual([{ id: 'guest', name: 'guest', fields: [] }]);
});

it('intersects template actions with the active state, slot form and top-level action list', async () => {
  const data: any = manifest();
  const catalog = data.v_ografDiscovery.catalog;
  const selector = (ids: string[]) => ({ actionId: { type: 'string', enum: ids } });
  const wrapper = { id: 'template.action', name: 'Run', schema: {
    type: 'object', additionalProperties: false,
    properties: { slotId: { type: 'string', enum: ['strap'] }, ...selector(['score', clock, 'text']),
      data: { type: 'object', properties: {}, additionalProperties: true } },
    allOf: [{ if: { properties: { slotId: { const: 'strap' } } },
      then: { properties: selector(['score', clock, 'unlisted']) } }],
  } };
  data.customActions.push(wrapper);
  catalog.states[0].actions = [action(clock), action('unlisted'), action('text')];
  catalog.states[1].actions = [custom];
  catalog.states[2].actions = [action(clock)];
  const bytes = await pack(data);
  const { packages, cues } = await readRehearsal(bytes, sha(bytes), true);
  const pkg = packages.get(cues[0].file);
  expect(pkg?.tools).toBeUndefined();
  expect(pkg?.catalog?.states.map(state => state.tools?.map(t => t.id))).toEqual([[clock], ['score'], undefined]);
  expect(pkg?.catalog?.states[0].tools?.[0].fields).toEqual([]);
  expect(pkg?.catalog?.states[1].tools?.[0].fields).toHaveLength(4);
  data.customActions = data.customActions.filter((a: any) => a.id !== 'template.action');
  const changed = await pack(data);
  const bundle = await readRehearsal(changed, sha(changed), true);
  expect(bundle.packages.get(bundle.cues[0].file)?.catalog?.states.every(s => !s.tools)).toBe(true);
});
