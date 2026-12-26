import { useState } from 'react';
import { ografInstancesSchema, ografTimingError, type OgrafInstance, type PrimaryTiming } from '../../shared/ografInstances';
import type { OgrafEditorialFields } from '../../shared/ografEditorialFields';
import type { GraphicCheck } from '../../shared/editorialReadiness';
import { graphicDataSources, type GraphicDefaults } from '../../shared/ografDefaults';
import { bulletinClipUploadId } from '../../shared/bulletinMediaReview';
import type { MediaFile } from '../../types';

type SourceKey = keyof typeof graphicDataSources;
export type GraphicSources = Partial<Record<SourceKey, string>> & {
  title: string;
  mappings?: GraphicDefaults['mappings'];
};

export function sourceValue(field: OgrafEditorialFields[number], sources: GraphicSources) {
  const mapped = sources.mappings?.find(mapping => mapping.key === field.key)?.source;
  if (mapped === 'manual') return;
  // Older automatic story and episode bindings used these names for the parent title and producer.
  // Explicit mappings use the selected source only, even when another source has a value.
  const program = sources.program ?? sources.bulletin;
  const value = mapped ? sources[mapped] : ({
    title: sources.title, headline: sources.title, location: sources.location,
    guest: sources.guest, guestname: sources.guest, jobtitle: sources.jobTitle,
    position: sources.jobTitle, presenter: sources.presenter, anchor: sources.presenter, editor: sources.editor ?? sources.producer,
    author: sources.writer, writer: sources.writer, program, programme: program, programname: program, programmename: program,
    reporter: sources.reporter, reportername: sources.reporter, producer: sources.producer, producername: sources.producer,
    episode: sources.episode, episodetitle: sources.episode, bulletin: sources.bulletin, bulletintitle: sources.bulletin,
  } as Record<string, string | undefined>)[field.key.toLowerCase().replace(/[-_]/g, '')];
  return validSourceText(field, value);
}

function validSourceText(field: OgrafEditorialFields[number], value?: string) {
  if (typeof value !== 'string') return;
  const text = value.trim().replace(/[\u0000-\u001f\u007f]/gu, ' ');
  if (text && text.length <= field.maxLength && [...text].length >= field.minLength) return text;
}

export function graphicFieldChoices(field: OgrafEditorialFields[number], sources: GraphicSources) {
  return (Object.keys(graphicDataSources) as SourceKey[]).flatMap(key => {
    const text = validSourceText(field, sources[key]);
    return text ? [{ key, label: graphicDataSources[key], text }] : [];
  });
}

export type GraphicVideo = { uploadId: string; label: string; seconds?: number };
export function linkedGraphicVideos(media: readonly (MediaFile & { trashedAt?: string | null })[], ids: readonly string[]): GraphicVideo[] {
  const attached = new Set(ids);
  const files = new Map(media.filter(asset => attached.has(asset.id)).map(asset => [asset.id, asset]));
  const seen = new Set<string>();
  return [...attached].flatMap(id => {
    const file = files.get(id);
    if (!file || file.deletedAt || file.trashedAt || file.privateMessageMedia || file.mediaType !== 'VIDEO') return [];
    const uploadId = bulletinClipUploadId(file);
    if (!uploadId || seen.has(uploadId)) return [];
    seen.add(uploadId);
    return [{ uploadId, label: file.title || file.fileName || 'فيديو', seconds: file.durationSeconds }];
  });
}

export function initialGraphicValues(fields: OgrafEditorialFields, sources: GraphicSources, previous: OgrafInstance['values'] = []) {
  return fields.flatMap(field => {
    const prior = previous.find(entry => entry.key === field.key)?.text.trim();
    const text = prior || sourceValue(field, sources);
    return text && text.length <= field.maxLength && [...text].length >= field.minLength ? [{ key: field.key, text }] : [];
  });
}

export function graphicTime(item: Pick<OgrafInstance, 'startMs' | 'durationMs'>) {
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
  const error = (duration?: number, primary?: PrimaryTiming) => parsed.success ? ografTimingError(saved, duration, primary)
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
