import { z } from 'zod';
import { STORY_TYPES } from './bulletins';
import { ENTITY_ID_PATTERN } from './collections';

export const graphicDataSources = {
  title: 'العنوان', location: 'الموقع', guest: 'اسم الضيف', jobTitle: 'المنصب', presenter: 'المذيع',
  editor: 'المحرّر', writer: 'الكاتب', reporter: 'المراسل المكلّف', program: 'اسم البرنامج',
  episode: 'عنوان الحلقة', producer: 'المنتج', bulletin: 'عنوان النشرة',
};
export const graphicSourceNames = { ...graphicDataSources, manual: 'يدوي' };
export const segmentTypeNames = {
  INTRO: 'مقدمة', REPORT: 'تقرير', LIVE_INTERVIEW: 'مقابلة', NEWS_ITEM: 'خبر',
  BREAK: 'فاصل', OUTRO: 'خاتمة', DISCUSSION: 'نقاش',
};
const keysOf = <T extends Record<string, unknown>>(obj: T) => Object.keys(obj) as [keyof T & string, ...(keyof T & string)[]];
export const graphicDefaultsSchema = z.strictObject({
  version: z.int().min(0).max(Number.MAX_SAFE_INTEGER - 1),
  mappings: z.array(z.strictObject({
    key: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/),
    source: z.enum(keysOf(graphicSourceNames)),
  })).max(16).refine(rows => new Set(rows.map(item => item.key)).size === rows.length),
  news: z.boolean(),
  storyType: z.union([z.literal('*'), z.enum(STORY_TYPES.map(type => type.id))]).optional(),
  segmentType: z.union([z.literal('*'), z.enum(keysOf(segmentTypeNames))]).optional(),
  programId: z.string().regex(ENTITY_ID_PATTERN).optional(),
}).refine(item => !item.programId || !!item.segmentType);
export type GraphicDefaults = z.infer<typeof graphicDefaultsSchema>;
export function suggestedGraphic(defaults: GraphicDefaults | undefined, context: 'story' | 'segment' | 'news',
  type?: string, programId?: string) {
  if (!defaults) return false;
  if (context === 'news') return defaults.news;
  if (context === 'story') return !!defaults.storyType && (defaults.storyType === '*' || defaults.storyType === type);
  return !!defaults.segmentType && (defaults.segmentType === '*' || defaults.segmentType === type)
    && (!defaults.programId || defaults.programId === programId);
}
