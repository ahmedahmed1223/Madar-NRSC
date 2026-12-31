import { ENTITY_ID_PATTERN } from './collections';

export const PRODUCTION_RECORD_LABELS = {
  stories: 'تغطية', news: 'خبر', bulletins: 'نشرة', bulletinStories: 'قصة نشرة',
  programs: 'برنامج', episodes: 'حلقة', tasks: 'مهمة', productionCards: 'تكليف',
  requests: 'طلب', media: 'وسيط', diary: 'حدث', bookings: 'حجز', workLogEntries: 'إنجاز',
} as const;
export type ProductionRecordKind = keyof typeof PRODUCTION_RECORD_LABELS;
export type ProductionRef = { kind: ProductionRecordKind; id: string };
export const PRODUCTION_RELATION_LABELS = {
  covers: 'تغطية', contains: 'جزء من', 'uses-news': 'مصدر تحريري', assigned: 'تكليف مرتبط',
  request: 'طلب إنتاج', 'uses-media': 'وسائط مستخدمة', booked: 'حجز موارد',
  completion: 'إنجاز مرتبط', depends: 'اعتماد على مهمة', 'derived-from': 'نسخة تحريرية',
} as const;
export type RelationKind = keyof typeof PRODUCTION_RELATION_LABELS;
export type ProductionLink = { ref: ProductionRef; relation: RelationKind; via?: ProductionRef };
export type RelatedProductionItem = { ref: ProductionRef; title: string; status?: string; path: string;
  relations: RelationKind[]; dueAt?: string; stationId?: string; version: number };
export type ProductionRelationsPage = { source: ProductionRef; items: RelatedProductionItem[];
  complete: boolean; nextCursor?: string; scope: { userId: string; dbId: string } };

export function validProductionRef(kind: unknown, id: unknown): ProductionRef | undefined {
  return typeof kind === 'string' && Object.hasOwn(PRODUCTION_RECORD_LABELS, kind) && typeof id === 'string' &&
    id !== '.' && id !== '..' && ENTITY_ID_PATTERN.test(id) ? { kind: kind as ProductionRecordKind, id } : undefined;
}
export const productionRecordKey = (ref: ProductionRef) => JSON.stringify([ref.kind, ref.id]);

const taskKinds: Readonly<Record<string, ProductionRecordKind>> = {
  NEWS: 'news', BULLETIN: 'bulletins', BULLETIN_STORY: 'bulletinStories', PROGRAM: 'programs', EPISODE: 'episodes',
  CARD: 'productionCards', REQUEST: 'requests', DIARY: 'diary', BOOKING: 'bookings',
};
const sourceKinds: Readonly<Record<string, ProductionRecordKind>> = {
  task: 'tasks', productionCard: 'productionCards', news: 'news', episode: 'episodes', bulletin: 'bulletins',
  diary: 'diary', story: 'stories', request: 'requests', program: 'programs',
};
const targetKinds: Readonly<Record<string, ProductionRecordKind>> = { news: 'news', episode: 'episodes', bulletin: 'bulletins' };
const limit = 100;

/** Only declared source fields are evidence; never infer a link from a title, filename or context snapshot. */
export function explicitProductionLinks(kind: ProductionRecordKind, data: Record<string, unknown>) {
  let clipped = false;
  const links = new Map<string, ProductionLink>();
  const add = (target: unknown, value: unknown, relation: RelationKind, via?: ProductionRef) => {
    const ref = validProductionRef(target, value);
    if (!ref) return;
    const key = JSON.stringify([ref.kind, ref.id, relation, via]);
    if (links.has(key)) return;
    if (links.size >= limit) { clipped = true; return; }
    links.set(key, { ref, relation, ...(via && { via }) });
  };
  const each = (value: unknown, f: (entry: unknown) => void) => {
    if (!Array.isArray(value)) return;
    if (value.length > limit) clipped = true;
    value.slice(0, limit).forEach(f);
  };
  const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
  const media = (value: unknown) => each(value, id => add('media', id, 'uses-media'));
  const source = record(data.source);
  const lookupKind = (kinds: Readonly<Record<string, ProductionRecordKind>>, value: unknown) =>
    typeof value === 'string' && Object.hasOwn(kinds, value) ? kinds[value] : undefined;
  switch (kind) {
    case 'news':
      add('stories', data.storyId, 'covers'); add('diary', data.diaryId, 'covers'); media(data.mediaIds);
      each(data.videos, entry => { const v = record(entry); if (v.kind === 'library') add('media', v.mediaId, 'uses-media'); });
      each(data.mediaTimeline, entry => add('media', record(entry).sourceId, 'uses-media'));
      break;
    case 'bulletinStories':
      add('bulletins', data.bulletinId, 'contains'); add('news', data.newsId, 'uses-news');
      add('bulletinStories', data.sourceStoryId, 'derived-from'); add('media', data.clipMediaId, 'uses-media');
      each(data.mediaTimeline, entry => { const id = record(entry).sourceId; if (id !== 'story-clip') add('media', id, 'uses-media'); });
      break;
    case 'episodes':
      add('programs', data.programId, 'contains'); each(data.linkedNewsIds, id => add('news', id, 'uses-news'));
      for (const rundown of [data.rundown, data.rundownSegments]) each(rundown, entry => {
        const segment = record(entry); add('news', segment.newsId, 'uses-news'); media(segment.mediaIds);
      });
      break;
    case 'tasks':
      add(lookupKind(taskKinds, data.relatedEntityType), data.relatedEntityId, 'assigned');
      each(data.dependsOnTaskIds, id => add('tasks', id, 'depends'));
      break;
    case 'productionCards': {
      const target = record(data.target); add(lookupKind(targetKinds, target.kind), target.id, 'assigned'); media(data.mediaIds);
      break;
    }
    case 'requests': {
      const target = record(data.link); const copy = record(data.storyCopy);
      if (target.kind === 'news') add('news', target.newsId, 'request');
      if (target.kind === 'episode' || target.kind === 'segment') add('episodes', target.episodeId, 'request');
      add('productionCards', data.supportCardId, 'request');
      add('bulletinStories', copy.storyId, 'request');
      const via = validProductionRef('bulletinStories', copy.storyId);
      if (via) add('bulletins', copy.bulletinId, 'request', via);
      media(data.sourceMediaIds); add('media', data.resultMediaId, 'uses-media');
      break;
    }
    case 'diary': add('stories', data.storyId, 'covers'); each(data.newsIds, id => add('news', id, 'covers')); break;
    case 'bookings': { const link = record(data.link); add(lookupKind({ ...targetKinds, diary: 'diary' }, link.kind), link.id, 'booked'); break; }
    case 'workLogEntries': add(lookupKind(sourceKinds, source.kind), source.id, 'completion'); break;
    default: break;
  }
  return { links: [...links.values()], clipped };
}

/** Visit only candidate source kinds for the selected target, with bounded keyset pages. */
export const productionReverseKinds: Record<ProductionRecordKind, readonly ProductionRecordKind[]> = {
  stories: ['news', 'diary', 'workLogEntries'],
  news: ['tasks', 'productionCards', 'bulletinStories', 'episodes', 'requests', 'diary', 'bookings', 'workLogEntries'],
  bulletins: ['bulletinStories', 'requests', 'tasks', 'productionCards', 'bookings', 'workLogEntries'],
  bulletinStories: ['requests', 'tasks', 'bulletinStories'], programs: ['episodes', 'tasks', 'workLogEntries'],
  episodes: ['tasks', 'productionCards', 'requests', 'bookings', 'workLogEntries'],
  tasks: ['tasks', 'workLogEntries'], productionCards: ['tasks', 'requests', 'workLogEntries'], requests: ['tasks', 'workLogEntries'],
  media: ['news', 'bulletinStories', 'episodes', 'productionCards', 'requests'], diary: ['news', 'tasks', 'bookings', 'workLogEntries'],
  bookings: ['tasks'], workLogEntries: [],
};

export function mergeProductionItems(previous: readonly RelatedProductionItem[], next: readonly RelatedProductionItem[]) {
  const records = new Map<string, RelatedProductionItem>();
  for (const item of [...previous, ...next]) {
    const key = productionRecordKey(item.ref), prior = records.get(key);
    records.set(key, prior ? { ...(item.version >= prior.version ? item : prior), relations: [...new Set([...prior.relations, ...item.relations])] } : item);
  }
  return [...records.values()];
}

export function requestMatchesProduction(request: Pick<import('./production').DeptRequest, 'link' | 'storyCopy' | 'deletedAt'>,
  kind: 'EPISODE' | 'BULLETIN', id: string, storyIds?: ReadonlySet<string>) {
  if (request.deletedAt) return false;
  if (kind === 'EPISODE') return request.link?.episodeId === id && ['episode', 'segment'].includes(request.link.kind);
  return request.storyCopy?.bulletinId === id && !!storyIds?.has(request.storyCopy.storyId);
}
