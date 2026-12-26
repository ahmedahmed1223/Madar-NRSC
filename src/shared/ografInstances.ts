import { z } from 'zod';
import { boundStaticOgrafSchema } from './ografEditorialFields';

/** Only per-appearance data. The approved design and its resources never travel in editorial writes. */
export const ografInstanceSchema = boundStaticOgrafSchema.omit({ mode: true }).extend({
  id: z.uuid(),
  layer: z.int().min(0).max(99),
  hidden: z.boolean(),
  scriptAnchor: z.strictObject({ index: z.int().nonnegative(), words: z.int().nonnegative(), stamp: z.int().nonnegative() }).optional(),
  startMs: z.int().min(0).max(86_400_000).optional(),
  durationMs: z.int().min(1).max(86_400_000).optional(),
}).strict();
export type OgrafInstance = z.infer<typeof ografInstanceSchema>;
export const ografInstancesSchema = z.array(ografInstanceSchema).max(50)
  .refine(list => new Set(list.map(item => item.id)).size === list.length);

// The original primary cue has no layer in the file. The Windows player assigns it layer zero.
export const primaryOgrafLayer = 0;
export type PrimaryTiming = { mode: 'timed'; inMs: number; outMs: number } | { mode: 'static' } | null;
export function overlapsPrimary(item: OgrafInstance, primary?: PrimaryTiming) {
  return primary?.mode === 'timed' && !item.hidden && item.layer === primaryOgrafLayer &&
    item.startMs !== undefined && !!item.durationMs && item.startMs < primary.outMs &&
    item.startMs + item.durationMs > primary.inMs;
}

export function ografTimingError(items: readonly OgrafInstance[], durationSeconds?: number, primary?: PrimaryTiming): string | null {
  const timed = items.filter(item => !item.hidden && item.startMs !== undefined).sort((a,b) => a.startMs! - b.startMs!);
  const ends = new Map<number, number>();
  for (const item of timed) {
    if (!item.durationMs) return 'حدّد مدة ظهور كل عنصر له وقت دخول.';
    const end = item.startMs! + item.durationMs;
    if (end > 86_400_000 || (durationSeconds && durationSeconds > 0 && end > Math.floor(durationSeconds * 1000))) {
      return 'ينتهي أحد عناصر الجرافيك بعد نهاية المادة. راجع التوقيت.';
    }
    if (overlapsPrimary(item, primary)) return 'يتداخل ظهور الجرافيك مع القالب الأساسي على الطبقة 0. غيّر التوقيت أو الطبقة.';
    if ((ends.get(item.layer) ?? 0) > item.startMs!) return 'يتداخل عنصران على الطبقة ' + item.layer + '. غيّر التوقيت أو الطبقة.';
    ends.set(item.layer, end);
  }
  return null;
}

export function sameOgrafInstances(a?: OgrafInstance[], b?: OgrafInstance[]) {
  if (!Array.isArray(a ?? []) || !Array.isArray(b ?? [])) return false;
  if (!a?.length && !b?.length) return true;
  const left = ografInstancesSchema.safeParse(a);
  const right = ografInstancesSchema.safeParse(b);
  return left.success && right.success && JSON.stringify(left.data) === JSON.stringify(right.data);
}
