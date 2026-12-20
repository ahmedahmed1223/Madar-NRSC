import { z } from 'zod';

const maxFields = 16;
const maxCharacters = 250;
const reserved = new Set(['__proto__', 'prototype', 'constructor']);
const keyPattern = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;
const control = /[\u0000-\u001f\u007f]/u;
const field = z.strictObject({
  key: z.string().regex(keyPattern).refine(key => !reserved.has(key)),
  label: z.string().trim().min(1).max(80).refine(label => !control.test(label)),
  minLength: z.number().int().min(0).max(maxCharacters),
  maxLength: z.number().int().min(1).max(maxCharacters),
  required: z.boolean(),
}).refine(item => item.minLength <= item.maxLength);

export const ografEditorialFieldsSchema = z.array(field).max(maxFields)
  .refine(items => new Set(items.map(item => item.key)).size === items.length);
export type OgrafEditorialFields = z.infer<typeof ografEditorialFieldsSchema>;

const object = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x);
const rootKeys = new Set(['type', 'properties', 'required', 'additionalProperties']);
const textKeys = new Set(['type', 'title', 'description', 'default', 'gddType', 'minLength', 'maxLength']);

/** JSON export metadata only. Defaults and unsupported schemas must never become editable values. */
export function projectOgrafEditorialFields(schema: unknown): OgrafEditorialFields | null {
  if (schema === undefined) return [];
  if (!object(schema) || schema.type !== 'object' || !object(schema.properties) ||
      Object.keys(schema).some(key => !rootKeys.has(key)) ||
      (schema.additionalProperties !== undefined && schema.additionalProperties !== false)) return null;
  const properties = Object.entries(schema.properties);
  if (properties.length > maxFields) return null;
  const required = schema.required === undefined ? [] : schema.required;
  if (!Array.isArray(required) || required.length > maxFields || new Set(required).size !== required.length ||
      !required.every(key => typeof key === 'string' && Object.hasOwn(schema.properties as object, key))) return null;
  const fields: unknown[] = [];
  for (const [key, definition] of properties) {
    if (!object(definition) || definition.type !== 'string' ||
        (definition.gddType !== undefined && definition.gddType !== 'single-line') ||
        (definition.default !== undefined && typeof definition.default !== 'string') ||
        Object.keys(definition).some(name => !textKeys.has(name))) return null;
    fields.push({ key, label: definition.title, minLength: definition.minLength ?? 0,
      maxLength: definition.maxLength ?? maxCharacters, required: required.includes(key) });
  }
  const parsed = ografEditorialFieldsSchema.safeParse(fields);
  return parsed.success ? parsed.data : null;
}

const usageValues = z.array(z.strictObject({
  key: z.string().regex(keyPattern).refine(key => !reserved.has(key)),
  text: z.string().min(1).max(maxCharacters).refine(text => text === text.trim() && !control.test(text)),
})).max(maxFields).refine(items => new Set(items.map(item => item.key)).size === items.length);
const milliseconds = z.number().int().min(0).max(86_400_000);
export const ografEditorialUsageSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('static'), values: usageValues }),
  z.strictObject({
    mode: z.literal('timed'), values: usageValues, uploadId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    inMs: milliseconds, outMs: milliseconds,
  }),
]).refine(usage => usage.mode === 'static' || usage.inMs < usage.outMs);
export type OgrafEditorialUsage = z.infer<typeof ografEditorialUsageSchema>;

export function ografEditorialValuesMatch(usage: OgrafEditorialUsage, fields: OgrafEditorialFields, requireComplete: boolean) {
  const definitions = new Map(fields.map(item => [item.key, item]));
  const values = new Set(usage.values.map(item => item.key));
  return usage.values.every(({ key, text }) => {
    const def = definitions.get(key);
    if (!def) return false;
    const length = [...text].length;
    return length >= def.minLength && length <= def.maxLength;
  }) && (!requireComplete || fields.every(field => !field.required || values.has(field.key)));
}

export function sameOgrafEditorialUsage(a: unknown, b: unknown) {
  if (a == null || b == null) return a == null && b == null;
  const left = ografEditorialUsageSchema.safeParse(a);
  const right = ografEditorialUsageSchema.safeParse(b);
  if (!left.success || !right.success) return false;
  const first = left.data, second = right.data;
  if (first.mode !== second.mode || first.values.length !== second.values.length) return false;
  if (first.mode === 'timed' && second.mode === 'timed' &&
      (first.uploadId !== second.uploadId || first.inMs !== second.inMs || first.outMs !== second.outMs)) return false;
  const byKey = new Map(first.values.map(item => [item.key, item.text]));
  return second.values.every(item => byKey.get(item.key) === item.text);
}

export const boundStaticOgrafSchema = z.strictObject({
  mode: z.literal('static'),
  values: usageValues,
  reference: z.strictObject({ candidateId: z.uuid(), revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }),
});
