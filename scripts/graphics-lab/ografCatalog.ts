import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  boundStaticOgrafSchema, type OgrafEditorialFields, ografEditorialValuesMatch, projectOgrafEditorialFields,
} from '../../src/shared/ografEditorialFields';

// Read Studio's static v1 declaration. Neither a template module nor a supplied
// JSON schema is executed. Keep the same text-only boundary as an ordinary cue.
const id = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._:-]{0,127}$/)
  .refine(key => !['__proto__', 'prototype', 'constructor'].includes(key));
const name = z.string().trim().min(1).max(256).regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/u);
const ids = z.array(id).max(256).refine(keys => new Set(keys).size === keys.length);
const named = z.strictObject({ id, name });
const form = z.record(z.string(), z.unknown());
const actions = z.array(z.unknown()).max(512);
const startup = z.strictObject({ slots: z.record(id, z.strictObject({ stateId: z.union([id, z.literal('')]), data: form })) });
const stateSchema = z.strictObject({
  type: z.literal('object'), title: name.optional(), properties: form, default: form, additionalProperties: z.literal(false),
});
const discovery = z.discriminatedUnion('kind', [
  z.strictObject({ version: z.literal(1), kind: z.literal('graphic') }),
  z.strictObject({ version: z.literal(1), kind: z.literal('package'), catalog: named.extend({
    version: z.literal(1), templates: z.array(named).min(1).max(256), actions, defaults: startup,
    slots: z.array(named.extend({
      stateIds: ids, requireOn: ids, blockWhileActive: ids, layoutWhen: ids.optional(),
    })).min(1).max(64),
    states: z.array(named.extend({
      slotId: id, templateId: id, schema: stateSchema, defaults: form, actions,
    })).min(1).max(256),
  }) }),
]);

function unique<T extends { id: string }>(items: T[]) {
  const byId = new Map(items.map(item => [item.id, item]));
  if (byId.size !== items.length) throw Error('Duplicate OGraf identity');
  return byId;
}

export function textDefaults(fields: OgrafEditorialFields, defaults: Record<string, unknown>) {
  const values = boundStaticOgrafSchema.shape.values.parse(fields.flatMap(({ key }) => {
    const value = Object.hasOwn(defaults, key) ? defaults[key] : undefined;
    return value === undefined || value === '' ? [] : [{ key, text: value }];
  }));
  if (!ografEditorialValuesMatch({ mode: 'static', values }, fields, true)) throw Error('Invalid OGraf text defaults');
  return values;
}

// The patch command is the per-state public field allowlist. A slot's union
// schema can also contain fields belonging to a different state.
const conditional = z.object({ if: z.object({ properties: form }), then: form });
const commandForm = z.object({ type: z.literal('object'), additionalProperties: z.literal(false),
  properties: z.object({ slotId: z.object({ enum: ids }) }),
});
const laneForm = z.object({ properties: z.object({ stateId: z.object({ enum: z.array(z.string()) }) }) });
function branch(schema: Record<string, unknown> | undefined, selector: string, value: string) {
  const matches = z.array(conditional).max(256).parse(schema?.allOf)
    .filter(item => z.object({ const: z.literal(value) }).safeParse(item.if.properties[selector]).success);
  if (matches.length !== 1) throw Error('Missing or ambiguous OGraf action form');
  return matches[0].then;
}

// Disallow prototype keys before projecting JSON records with Zod and bound
// the nesting of opaque action metadata before making structural comparisons.
function checkKeys(value: unknown, depth = 0) {
  if (!value || typeof value !== 'object') return;
  if (depth > 64) throw Error('Excessively nested OGraf declaration');
  for (const [key, child] of Object.entries(value)) {
    if (key === 'customActions' || key === 'actions') continue; // checked separately
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw Error('Invalid OGraf property');
    checkKeys(child, depth + 1);
  }
}

// A template may offer extra actions. Parse only explicit forms and omit
// unsupported actions without losing an otherwise usable design.
const reservedAction = /^(?:transition|template|graphic|loop|play|stop|next|update|load|unload|clear|out|cut|take|clock)(?:[.:]|$)/i;
const clock = /^clock:([A-Za-z0-9_!~*'().%-]+):(start|pause|reset|restart)$/;
const toolId = z.string().max(512).refine(value => {
  const timer = clock.exec(value);
  if (!timer) return !reservedAction.test(value) && id.safeParse(value).success;
  try {
    const layer = decodeURIComponent(timer[1]);
    return encodeURIComponent(layer) === timer[1] && !/[\u0000-\u001f\u007f]/u.test(layer);
  } catch { return false; }
});
const actionKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/).refine(key => id.safeParse(key).success);
const scalar = z.union([z.string(), z.number(), z.boolean()]);
const numberLimit = z.number().min(-1e9).max(1e9);
const lengthLimit = z.int().min(0).max(250);
const toolField = z.strictObject({
  type: z.enum(['string', 'number', 'integer', 'boolean']),
  title: name.optional(), description: z.string().optional(),
  enum: z.array(scalar).min(1).max(64).optional(), default: scalar.optional(),
  minimum: numberLimit.optional(), maximum: numberLimit.optional(),
  minLength: lengthLimit.optional(), maxLength: lengthLimit.optional(),
  gddType: z.enum(['single-line', 'select']).optional(),
}).refine(field => {
  const { type, minLength, maxLength, minimum, maximum } = field;
  if (field.gddType === 'select' && !field.enum || field.gddType === 'single-line' && type !== 'string') return false;
  if (type !== 'string' && (minLength !== undefined || maxLength !== undefined)) return false;
  if (type !== 'integer' && type !== 'number' && (minimum !== undefined || maximum !== undefined)) return false;
  if ((minimum ?? -1e9) > (maximum ?? 1e9) || (minLength ?? 0) > (maxLength ?? 250)) return false;
  const valid = (value: z.infer<typeof scalar>) => {
    if (type === 'boolean') return typeof value === 'boolean';
    if (type === 'string') return typeof value === 'string' && !/[\u0000-\u001f\u007f]/u.test(value) &&
      [...value].length >= (minLength ?? 0) && [...value].length <= (maxLength ?? 250);
    return typeof value === 'number' && (type !== 'integer' || Number.isInteger(value)) &&
      value >= (minimum ?? -1e9) && value <= (maximum ?? 1e9);
  };
  return (!field.enum || new Set(field.enum).size === field.enum.length && field.enum.every(valid)) &&
    (field.default === undefined || valid(field.default) && (!field.enum || field.enum.includes(field.default)));
});
const toolForm = z.strictObject({
  type: z.literal('object'), title: name.optional(), description: z.string().optional(),
  properties: z.record(actionKey, toolField), required: z.array(actionKey).max(16).default([]),
  additionalProperties: z.literal(false).optional(),
}).refine(form => Object.keys(form.properties).length <= 16 &&
  new Set(form.required).size === form.required.length && form.required.every(key => Object.hasOwn(form.properties, key)));
const tool = z.object({ id: toolId, name, schema: toolForm.optional() });

function declared(entries: unknown, wanted: string) {
  if (!Array.isArray(entries)) return undefined;
  const matches = entries.filter(item => item?.id === wanted);
  return matches.length === 1 ? matches[0] : undefined;
}

export function graphicTools(entries: unknown, allowed?: Set<string>) {
  if (!Array.isArray(entries) || entries.length > 512) return undefined;
  const tools = entries.flatMap(raw => {
    try { checkKeys(raw); } catch { return []; }
    const parsed = tool.safeParse(raw);
    if (!parsed.success) return [];
    const { id, name, schema } = parsed.data;
    if (!declared(entries, id) || (allowed && !allowed.has(id))) return [];
    const fields = Object.entries(schema?.properties ?? {}).map(([key, field]) => {
      const { type, title, minimum, maximum, minLength, maxLength } = field;
      return { key, label: title ?? key, type, required: schema!.required.includes(key),
        ...(type === 'string' ? { minLength: minLength ?? 0, maxLength: maxLength ?? 250 } :
          type === 'boolean' ? {} : { minimum: minimum ?? -1e9, maximum: maximum ?? 1e9 }),
        ...(field.enum ? { enum: field.enum } : {}),
        ...(field.default !== undefined ? { default: field.default } : {}) };
    });
    if (clock.test(id) && fields.length) return [];
    return [{ id, name, fields }];
  });
  return tools.length && tools.length <= 64 ? tools : undefined;
}

const targetForm = z.object({ properties: z.object({ actionId: z.object({ enum: z.array(z.string()) }) }) });
function slotActions(manifest: unknown, catalog: unknown, slotId: string) {
  // Studio's wrapper has an open data object. It grants no editable fields.
  // Only a separately declared state-specific action can contribute those.
  try {
    const wrapper = declared(manifest, 'template.action');
    if (!wrapper) return new Set<string>();
    checkKeys(wrapper);
    checkKeys(declared(catalog, 'template.action'));
    if (!isDeepStrictEqual(wrapper, declared(catalog, 'template.action')) ||
        !commandForm.parse(wrapper.schema).properties.slotId.enum.includes(slotId)) return new Set<string>();
    const all = targetForm.parse(wrapper.schema).properties.actionId.enum;
    const active = targetForm.parse(branch(wrapper.schema, 'slotId', slotId)).properties.actionId.enum;
    return new Set(active.filter(action => all.includes(action)));
  } catch { return new Set<string>(); }
}

export function studioCatalog(manifest: Record<string, unknown>, png: (path: string) => boolean) {
  checkKeys(manifest);
  const declaration = manifest.v_ografDiscovery === undefined ? undefined : discovery.parse(manifest.v_ografDiscovery);
  if (declaration?.kind !== 'package') {
    if (manifest.v_ografTransitionLogic !== undefined || manifest.v_ografDockThumbnails !== undefined) {
      throw Error('Expected a coordinated OGraf discovery catalog');
    }
    return undefined;
  }
  const catalog = declaration.catalog;
  z.strictObject({ version: z.literal(1) }).parse(manifest.v_ografTransitionLogic);
  if (catalog.id !== manifest.id || manifest.stepCount !== 1) throw Error('Inconsistent OGraf package identity');
  const commands = new Map<string, Record<string, unknown>>();
  const templates = unique(catalog.templates), slots = unique(catalog.slots), states = unique(catalog.states);
  for (const command of ['transition.take', 'transition.patch', 'transition.out', 'transition.clear']) {
    const declaration = declared(catalog.actions, command);
    const exported = declared(manifest.customActions, command);
    checkKeys(declaration);
    checkKeys(exported);
    if (!declaration || !isDeepStrictEqual(declaration, exported)) throw Error('Inconsistent OGraf command');
    const form = commandForm.parse(declaration.schema);
    commands.set(command, declaration.schema);
    if (!isDeepStrictEqual(form.properties.slotId.enum, [...slots.keys()])) throw Error('Invalid OGraf command slots');
  }
  const root = z.object({ default: startup, properties: z.object({ slots: z.object({ properties: form }) }) }).parse(manifest.schema);
  if (!isDeepStrictEqual(root.default, catalog.defaults) || Object.keys(root.default.slots).length !== slots.size ||
      Object.keys(root.properties.slots.properties).length !== slots.size) throw Error('Inconsistent OGraf startup slots');
  const images = z.record(id, z.string()).optional().parse(manifest.v_ografDockThumbnails);
  for (const [template, path] of Object.entries(images ?? {})) {
    if (!templates.has(template) || !/^assets\/dock-thumbnails\/[a-z0-9][a-z0-9_-]*\.png$/i.test(path) || !png(path)) {
      throw Error('Invalid OGraf template thumbnail');
    }
  }
  const normalizedSlots = catalog.slots.map(({ id, name, stateIds, requireOn, blockWhileActive, layoutWhen }) => {
    const active = root.default.slots[id];
    const forms = [root.properties.slots.properties[id], ...['transition.take', 'transition.patch']
      .map(action => branch(commands.get(action), 'slotId', id))];
    if (!active || (active.stateId && !stateIds.includes(active.stateId)) ||
        !isDeepStrictEqual(active.data, states.get(active.stateId || stateIds[0])?.defaults ?? {}) ||
        forms.some(form => !isDeepStrictEqual(laneForm.parse(form).properties.stateId.enum, ['', ...stateIds])) ||
        stateIds.some(key => states.get(key)?.slotId !== id) ||
        [...requireOn, ...blockWhileActive, ...layoutWhen ?? []].some(key => key === id || !slots.has(key)) ||
        requireOn.some(key => blockWhileActive.includes(key))) throw Error('Invalid OGraf slot or dependency');
    return { id, name, stateIds, requireOn, blockWhileActive };
  });
  const guards = new Map(catalog.slots.map(slot =>
    [slot.id, slotActions(manifest.customActions, catalog.actions, slot.id)]));
  const normalizedStates = catalog.states.map(({ id, name, slotId, templateId, schema, defaults, actions }) => {
    if (!slots.get(slotId)?.stateIds.includes(id) || !templates.has(templateId) ||
        !isDeepStrictEqual(schema.default, defaults) || Object.keys(defaults).some(key => !Object.hasOwn(schema.properties, key))) {
      throw Error('Invalid OGraf state reference or defaults');
    }
    const lane = branch(commands.get('transition.patch'), 'slotId', slotId);
    const patch = branch(lane, 'stateId', id);
    const data = z.object({ data: stateSchema }).parse(patch.properties).data;
    if (!isDeepStrictEqual(data.properties, schema.properties)) throw Error('OGraf state fields differ from patch permissions');
    const fields = projectOgrafEditorialFields({ type: 'object', properties: data.properties, additionalProperties: false });
    if (!fields) throw Error('Unsupported OGraf state fields');
    return { id, name, slotId, templateId, fields, values: textDefaults(fields, defaults),
      tools: graphicTools(actions, guards.get(slotId)) };
  });
  return { slots: normalizedSlots, states: normalizedStates };
}
