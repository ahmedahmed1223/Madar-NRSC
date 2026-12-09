import { z } from 'zod';

export const archiveAchievementPageSize = 20;
const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const archiveAchievementPage = z.object({
  items: z.array(z.object({
    materialId: z.string().regex(/^[\w:.-]{1,200}$/),
    title: z.string().min(1).max(500),
    action: z.enum(['uploaded', 'described', 'corrected']),
    performedAt: z.iso.datetime(),
    folder: z.string().max(1024).optional(),
    state: z.enum(['uploaded_only', 'indexed']).optional(),
  })).max(50),
  counts: z.object({ uploaded: counter, described: counter, corrected: counter, uniqueMaterials: counter }),
  total: counter,
}).refine(({ counts, total, items }) =>
  items.length <= total && counts.uniqueMaterials <= total &&
  Math.max(counts.uploaded, counts.described, counts.corrected) <= counts.uniqueMaterials,
);
export type ArchiveAchievementPage = z.infer<typeof archiveAchievementPage>;

export function archiveAchievementQuery(input: Record<string, unknown>) {
  if (Object.keys(input).some(key => !['from', 'to', 'limit', 'offset'].includes(key))) return null;
  const { from, to, limit = String(archiveAchievementPageSize), offset = '0' } = input;
  if (typeof from !== 'string' || typeof to !== 'string' || from.length > 30 || to.length > 30 ||
      !z.iso.datetime().safeParse(from).success || !z.iso.datetime().safeParse(to).success) return null;
  const duration = Date.parse(to) - Date.parse(from);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 366 * 86_400_000) return null;
  if (typeof limit !== 'string' || !/^[1-9]\d?$/.test(limit) || Number(limit) > 50 ||
      typeof offset !== 'string' || !/^(0|[1-9]\d{0,5})$/.test(offset)) return null;
  return { params: new URLSearchParams({ from, to, limit, offset }), from, to, limit: Number(limit), offset: Number(offset) };
}
