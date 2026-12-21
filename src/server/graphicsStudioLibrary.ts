import { z } from 'zod';
import type { CollectionName } from '../shared/collections';
import { matchesQuery } from '../shared/search';
import type { AuthContext } from './auth';
import type { CollectionPagePosition, NewsroomDatabase } from './db';
import { canRead } from './policy';

const category = z.string().trim().max(60).regex(/^[^\u0000-\u001f\u007f]*$/);
const revision = z.number().int().positive().safe();
export const managementInput = z.discriminatedUnion('action', [
  z.strictObject({ revision, action: z.literal('favorite'), favorite: z.boolean() }),
  z.strictObject({ revision, action: z.literal('categorize'), category }),
  z.strictObject({ revision, action: z.enum(['archive', 'restore', 'trash', 'duplicate']) }),
]);
export const libraryQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  q: z.string().trim().max(160).optional(),
  category: category.optional(),
  favorite: z.enum(['true', 'false']).optional(),
  templateId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  folder: z.enum(['active', 'archive', 'trash']).default('active'),
  status: z.enum(['draft', 'review', 'approved', 'returned']).optional(),
});

type ListItem = {
  name: string; reviewedByName?: string; category?: string; favorite?: boolean; templateId?: string;
  folder?: string; status?: string;
};
export function graphicsPage<T extends ListItem>(items: T[], query: z.infer<typeof libraryQuery>) {
  const visible = items.filter(item => (item.folder ?? 'active') === query.folder &&
    (!query.templateId || query.templateId === item.templateId));
  const matches = visible.filter(item => (!query.q || matchesQuery(query.q, item.name, item.reviewedByName, item.category)) &&
    (!query.category || item.category === query.category) && (!query.status || item.status === query.status) &&
    (query.favorite !== 'true' || item.favorite));
  // Keep the original picker response for clients that request all summaries.
  if (!query.page && !query.pageSize) return { items: matches };
  const pageSize = query.pageSize ?? 12;
  const page = Math.min(query.page ?? 1, Math.max(1, Math.ceil(matches.length / pageSize)));
  const categories = [...new Set(visible.flatMap(item => item.category ? [item.category] : []))].sort();
  return { items: matches.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: matches.length, categories };
}

type Link = { candidateId: string; revision: number };
type GraphicRow = { approvedOgraf?: Link; approvedOgrafUsage?: { reference?: Link }; ografInstances?: { reference?: Link }[] };
function references(row: GraphicRow) {
  return [row?.approvedOgraf ?? row?.approvedOgrafUsage?.reference,
    ...(Array.isArray(row?.ografInstances) ? row.ografInstances.map(item => item?.reference) : [])];
}

// Count only occurrences the caller can read. Walk each collection once per
// management page, never per template or per story picker. Bound the row batch.
export function graphicsUsage(db: NewsroomDatabase, actor: AuthContext, stationId: string, items: { id: string; revision: number }[]) {
  const revisions = new Map(items.map(item => [item.id, item.revision]));
  const counts = new Map<string, number>();
  if (!items.length) return counts;
  for (const collection of ['news', 'bulletinStories', 'episodes'] as const) {
    let cursor: CollectionPagePosition | null = null;
    for (;;) {
      const rows = db.listCollectionPageAfter(collection, cursor, 200);
      const cache = new Map<string, Record<string, unknown> | undefined>();
      const lookup = (c: CollectionName, id: string) => {
        if (typeof id !== 'string' || !id) return undefined;
        const key = c + ':' + id;
        if (!cache.has(key)) cache.set(key, db.getRow(c, id)?.d);
        return cache.get(key);
      };
      for (const { d } of rows) {
        if (d.deletedAt || d.killed) continue;
        let refs = references(d);
        if (collection === 'episodes') {
          const segments = new Map<string, GraphicRow>();
          for (const list of [d.rundown, d.rundownSegments]) {
            if (Array.isArray(list)) for (const row of list) if (row?.id && !segments.has(row.id)) segments.set(row.id, row);
          }
          refs = [...segments.values()].flatMap(references);
        }
        const matches = refs.filter((ref): ref is Link => !!ref?.candidateId && revisions.has(ref.candidateId) &&
          revisions.get(ref.candidateId) === ref.revision);
        if (!matches.length) continue;
        const parent = collection === 'bulletinStories' ? lookup('bulletins', d.bulletinId)
          : collection === 'episodes' ? lookup('programs', d.programId) : d;
        if (!parent || parent.deletedAt || (parent.stationId ?? parent.ownerStationId) !== stationId ||
            [parent.ownerStationId, d.stationId, d.ownerStationId].some(value => value && value !== stationId) ||
            !canRead(actor, collection, d, lookup)) continue;
        for (const ref of matches) counts.set(ref.candidateId, (counts.get(ref.candidateId) ?? 0) + 1);
      }
      if (rows.length < 200) break;
      const last = rows[rows.length - 1];
      cursor = { position: last.p, id: last.id };
    }
  }
  return counts;
}
