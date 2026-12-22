import { z } from 'zod';
import { videosOf } from './newsVideos';

const day = 86_400_000;
const cueSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['video', 'image', 'cover', 'audio']),
  sourceId: z.string().min(1).max(256).refine(value => value.trim() === value),
  startMs: z.int().nonnegative().max(day),
  inMs: z.int().nonnegative().max(day),
  durationMs: z.int().positive().max(day),
  layer: z.int().min(0).max(7).optional(),
});
export const newsMediaTimelineSchema = z.array(cueSchema).max(100);
export type NewsMediaCue = z.infer<typeof cueSchema>;

function timelineError(cues: unknown, sourceError: (cue: NewsMediaCue) => string | null): string | null {
  if (cues === undefined) return null;
  if (Array.isArray(cues) && cues.length > 100) return 'يمكن ترتيب 100 مقطع على الشريط الزمني كحد أقصى.';
  const parsed = newsMediaTimelineSchema.safeParse(cues);
  if (!parsed.success) return 'تحقّق من بيانات المقاطع والطبقة والتوقيت. يجب أن تكون مدة كل مقطع موجبة.';
  const ids = new Set<string>();
  const endByTrack = new Map<string, number>();
  for (const cue of parsed.data.sort((a, b) => a.startMs - b.startMs)) {
    const id = cue.id.toLowerCase();
    if (ids.has(id)) return 'يوجد معرّف مقطع مكرّر في الشريط الزمني.';
    ids.add(id);
    if (Math.max(cue.startMs, cue.inMs) + cue.durationMs > day) return 'يتجاوز توقيت المقطع الحد الأقصى البالغ 24 ساعة.';
    if ((cue.kind === 'image' || cue.kind === 'cover') && cue.inMs) return 'لا تحتاج الصور إلى نقطة دخول داخل الملف.';
    const issue = sourceError(cue);
    if (issue) return issue;
    const track = (cue.kind === 'audio' ? 'audio' : 'visual') + (cue.layer ?? 0);
    if ((endByTrack.get(track) ?? 0) > cue.startMs) return 'يتداخل مقطعان على المسار نفسه. غيّر التوقيت أو اختر طبقة أخرى.';
    endByTrack.set(track, cue.startMs + cue.durationMs);
  }
  return null;
}

export function cueDurationError(cue: NewsMediaCue, seconds?: number) {
  return seconds && seconds > 0 && cue.inMs + cue.durationMs > Math.round(seconds * 1000)
    ? 'يتجاوز المقطع مدة الملف. عدّل نقطة الدخول أو المدة.' : null;
}

export function newsTimelineError(cues: unknown, news: { videos?: unknown; videoUrl?: string; mainImageUrl?: string; mediaIds?: string[] }) {
  const videos = videosOf(news);
  return timelineError(cues, cue => {
    if (cue.kind === 'cover') return cue.sourceId === 'cover' && typeof news.mainImageUrl === 'string' && news.mainImageUrl.trim()
      ? null : 'اختر صورة رئيسية للخبر أو أزلها من الشريط الزمني.';
    if (cue.kind !== 'video') return Array.isArray(news.mediaIds) && news.mediaIds.includes(cue.sourceId)
      ? null : 'أرفق الملف بالخبر أو أزله من الشريط الزمني.';
    const matches = videos.filter(video => video?.id === cue.sourceId);
    if (matches.length !== 1 || !['library', 'link'].includes(matches[0].kind)) return 'اختر فيديو من مقاطع الخبر القابلة للتشغيل.';
    return cueDurationError(cue, matches[0].seconds);
  });
}

type StorySource = { clipMediaId?: string; clipUrl?: string; clipSeconds?: number; mediaTimeline?: NewsMediaCue[] };

/** PostgreSQL may reorder object keys. An absent layer is equivalent to layer zero. */
export function sameMediaTimeline(left?: NewsMediaCue[], right?: NewsMediaCue[]) {
  if (left === right) return true;
  const a = left ?? [];
  const b = right ?? [];
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((cue, index) => {
    const other = b[index];
    return !!cue && !!other && cue.id === other.id && cue.sourceId === other.sourceId && cue.kind === other.kind &&
      cue.startMs === other.startMs && cue.durationMs === other.durationMs && cue.inMs === other.inMs &&
      (cue.layer ?? 0) === (other.layer ?? 0);
  });
}

/** Edits to a primary source used by the cut must also restart the approval chain. */
export function storyTimelineChanged(before: StorySource | null | undefined, after: StorySource) {
  if (!before) return false;
  if (!sameMediaTimeline(before.mediaTimeline, after.mediaTimeline)) return true;
  return !!after.mediaTimeline?.some(cue => cue.sourceId === 'story-clip') &&
    (before.clipMediaId !== after.clipMediaId || before.clipUrl !== after.clipUrl || before.clipSeconds !== after.clipSeconds);
}

/** Other sources are library IDs, resolved and authorized on the server. */
export function storyTimelineError(cues: unknown, story: StorySource) {
  return timelineError(cues, cue => {
    if (cue.kind === 'cover') return 'اختر صورة من المكتبة لقصة النشرة.';
    if (cue.sourceId !== 'story-clip') return null;
    if (cue.kind !== 'video' || !(story.clipMediaId || story.clipUrl)) return 'اختر لقطة القصة أو أزلها من الشريط الزمني.';
    return cueDurationError(cue, story.clipSeconds);
  });
}
