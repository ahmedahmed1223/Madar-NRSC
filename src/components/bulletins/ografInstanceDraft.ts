import { useState } from 'react';
import { ografInstancesSchema, ografTimingError, type OgrafInstance } from '../../shared/ografInstances';
import type { OgrafEditorialFields } from '../../shared/ografEditorialFields';
import type { GraphicCheck } from '../../shared/editorialReadiness';
import type { GraphicDefaults } from '../../shared/ografDefaults';

export type GraphicSources = {
  title: string;
  location?: string;
  guest?: string;
  jobTitle?: string;
  presenter?: string;
  mappings?: GraphicDefaults['mappings'];
};

export function sourceValue(field: OgrafEditorialFields[number], sources: GraphicSources) {
  const mapped = sources.mappings?.find(mapping => mapping.key === field.key)?.source;
  if (mapped === 'manual') return;
  const value = mapped ? sources[mapped] : ({
    title: sources.title, headline: sources.title, location: sources.location,
    guest: sources.guest, guestname: sources.guest, jobtitle: sources.jobTitle,
    position: sources.jobTitle, presenter: sources.presenter, anchor: sources.presenter,
  } as Record<string, string | undefined>)[field.key.toLowerCase().replace(/[-_]/g, '')];
  if (typeof value !== 'string') return;
  const text = value.trim().replace(/[\u0000-\u001f\u007f]/gu, ' ');
  if (text && text.length <= field.maxLength && [...text].length >= field.minLength) return text;
}

export function initialGraphicValues(fields: OgrafEditorialFields, sources: GraphicSources, previous: OgrafInstance['values'] = []) {
  return fields.flatMap(field => {
    const prior = previous.find(entry => entry.key === field.key)?.text.trim();
    const text = prior || sourceValue(field, sources);
    return text && text.length <= field.maxLength && [...text].length >= field.minLength ? [{ key: field.key, text }] : [];
  });
}

export function graphicTime(item: OgrafInstance) {
  if (item.startMs === undefined) return item.durationMs ? 'يدوي · ' + item.durationMs / 1000 + ' ث' : 'يدوي';
  return 'من ' + item.startMs / 1000 + ' إلى ' + (item.startMs + (item.durationMs ?? 0)) / 1000 + ' ث';
}

export function useOgrafInstances(initial?: OgrafInstance[]) {
  const [items, setItems] = useState<OgrafInstance[]>(initial ?? []);
  const [check, setCheck] = useState<GraphicCheck>('unknown');
  const normalized = items.map(item => ({ ...item,
    values: item.values.map(({ key, text }) => ({ key, text: text.trim() })).filter(value => value.text) }));
  const parsed = ografInstancesSchema.safeParse(normalized);
  const saved = parsed.success ? parsed.data : normalized;
  const error = (duration?: number) => parsed.success ? ografTimingError(saved, duration)
    : 'راجع الطبقة والمدّة وقيم حقول عناصر الجرافيك.';
  return {
    items, saved, error,
    props: { items, onChange: setItems, onReadiness: setCheck },
    reset: (next?: OgrafInstance[]) => { setItems(next ?? []); setCheck('unknown'); },
    restore: (value: unknown) => {
      const restored = ografInstancesSchema.safeParse(value);
      if (restored.success) setItems(restored.data);
    },
    readiness(primary?: GraphicCheck) {
      if (!items.some(item => !item.hidden)) return primary;
      if (check === 'incomplete' || primary === 'incomplete') return 'incomplete';
      return primary === 'unknown' ? 'unknown' : check;
    },
  };
}
