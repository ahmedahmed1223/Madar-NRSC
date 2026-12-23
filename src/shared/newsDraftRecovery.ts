import { boundStaticOgrafSchema } from './ografEditorialFields';
import { ografInstancesSchema, sameOgrafInstances, type OgrafInstance } from './ografInstances';
import { DIGITAL_FIELDS, digitalCopyOf } from './digitalPublishing';
import { videosOf } from './newsVideos';
import { newsMediaTimelineSchema, sameMediaTimeline, type NewsMediaCue } from './newsMediaTimeline';
import { wordDiff, type DiffRun } from './textDiff';
import { plainText } from './bulletins';
import { z } from 'zod';

// Device-only selection. The editor must resolve the exact candidate and revision
// from the current owner's verified list again before any preview.
export const privateRehearsalSchema = z.strictObject({
  candidateId: z.uuid(),
  revision: z.number().int().positive(),
  overrides: z.array(z.strictObject({
    key: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/),
    text: z.string().max(500),
  })).max(16),
  confirmedHeadline: z.string().nullable(),
});
export type PrivateRehearsal = z.infer<typeof privateRehearsalSchema>;

const labels = {
  title: 'العنوان', shortTitle: 'عنوان الشريط', summary: 'المقدمة', content: 'النص',
  embargoUntil: 'موعد حظر النشر', embargoNote: 'ملاحظة الحظر',
  categoryId: 'التصنيف', editorialFlagId: 'العلامة التحريرية', sourceId: 'المصدر',
  priority: 'الأولوية', locationName: 'الموقع', eventDate: 'وقت الحدث',
  mainImageUrl: 'الصورة الرئيسية', videos: 'مقاطع الفيديو', keywords: 'الكلمات المفتاحية',
  isBreaking: 'عاجل', internalNotes: 'الملاحظات الداخلية', storyId: 'القصة',
  mediaIds: 'الوسائط', tagInput: 'كلمة قيد الإدخال', fieldBreaking: 'نموذج العاجل', fieldLine: 'سطر العاجل',
};

export interface DraftDifference {
  key: string;
  label: string;
  runs: DiffRun[];
  value: unknown;
}

function display(value: unknown) {
  if (typeof value === 'boolean') return value ? 'نعم' : 'لا';
  if (typeof value === 'string') return value || 'فارغ';
  return JSON.stringify(value);
}

export function draftDifferences(current: Record<string, unknown>, draft: Record<string, unknown>, allowFieldForm: boolean, allowPrivateRehearsal = false) {
  const result: DraftDifference[] = [];
  function add(key: string, label: string, before: unknown, value: unknown) {
    if (typeof before !== typeof value || value == null || JSON.stringify(before) === JSON.stringify(value)) return;
    if (Array.isArray(before)) {
      if (!Array.isArray(value) || !value.every(v => key === 'videos'
        ? v && typeof v.id === 'string' && typeof v.title === 'string' && ['library', 'link', 'location'].includes(v.kind)
        : typeof v === 'string')) return;
    } else if (typeof value === 'object') return;
    const from = display(before);
    const to = display(value);
    const runs = key === 'content' ? wordDiff(plainText(from), plainText(to)) : wordDiff(from, to);
    result.push({ key, label, value, runs: runs.some(r => r.kind !== 'same')
      ? runs : [{ kind: 'del', text: from }, { kind: 'add', text: to }] });
  }
  for (const [key, label] of Object.entries(labels)) {
    if (!allowFieldForm && (key === 'fieldBreaking' || key === 'fieldLine')) continue;
    if (key === 'priority' && !['CRITICAL', 'URGENT', 'HIGH', 'NORMAL', 'LOW', 'MEDIUM'].includes(String(draft[key]))) continue;
    const value = key === 'videos' && !draft.videos && typeof draft.videoUrl === 'string'
      ? videosOf({ videoUrl: draft.videoUrl }) : draft[key];
    add(key, label, current[key], value);
  }
  const graf = draft.grafDraft === null ? null : boundStaticOgrafSchema.safeParse(draft.grafDraft);
  if ((graf === null || graf.success) && JSON.stringify(current.grafDraft ?? null) !== JSON.stringify(graf && graf.success ? graf.data : null)) {
    const value = graf && graf.success ? graf.data : null;
    const names = (input: unknown) => {
      const item = boundStaticOgrafSchema.safeParse(input);
      return item.success ? 'مراجعة ' + item.data.reference.revision + ' · ' +
        (item.data.values.map(field => field.text).join('، ') || 'حقول فارغة') : 'بدون قالب';
    };
    result.push({ key: 'grafDraft', label: 'قالب الجرافيك وحقوله', value,
      runs: [{ kind: 'del', text: names(current.grafDraft) }, { kind: 'add', text: names(value) }] });
  }
  const originalCut = newsMediaTimelineSchema.safeParse(current.mediaTimeline ?? []);
  const draftCut = newsMediaTimelineSchema.safeParse(draft.mediaTimeline);
  if (originalCut.success && draftCut.success && !sameMediaTimeline(originalCut.data, draftCut.data)) {
    const names = { video: 'فيديو', image: 'صورة', audio: 'صوت', cover: 'غلاف' };
    const summary = (items: NewsMediaCue[]) => items.map(cue => [
      names[cue.kind], cue.sourceId, 'طبقة ' + (cue.layer ?? 0), 'بدء ' + cue.startMs / 1000 + ' ث',
      'دخول ' + cue.inMs / 1000 + ' ث', 'مدة ' + cue.durationMs / 1000 + ' ث',
    ].join(' · ')).join('\n') || 'بدون مقاطع';
    result.push({ key: 'mediaTimeline', label: 'مونتاج الوسائط', value: draftCut.data,
      runs: [{ kind: 'del', text: summary(originalCut.data) }, { kind: 'add', text: summary(draftCut.data) }] });
  }
  const before = ografInstancesSchema.safeParse(current.ografInstances);
  const instances = ografInstancesSchema.safeParse(draft.ografInstances);
  if (before.success && instances.success && !sameOgrafInstances(before.data, instances.data)) {
    const summary = (items: OgrafInstance[]) => items.map((item, i) => [
      i + 1, 'مراجعة ' + item.reference.revision, 'طبقة ' + item.layer, item.hidden ? 'مخفي' : '',
      item.startMs == null ? 'دخول يدوي' : 'دخول ' + item.startMs / 1000 + ' ث',
      item.durationMs ? 'مدة ' + item.durationMs / 1000 + ' ث' : '', ...item.values.map(field => field.text),
    ].filter(Boolean).join(' · ')).join('\n') || 'بدون عناصر';
    result.push({ key: 'ografInstances', label: 'عناصر الجرافيك وترتيبها', value: instances.data,
      runs: [{ kind: 'del', text: summary(before.data) }, { kind: 'add', text: summary(instances.data) }] });
  }
  const privateDraft = allowPrivateRehearsal && privateRehearsalSchema.safeParse(draft.privateRehearsal);
  if (privateDraft && privateDraft.success && JSON.stringify(privateDraft.data) !== JSON.stringify(current.privateRehearsal)) {
    result.push({ key: 'privateRehearsal', label: 'بروفة الجرافيك الخاصة', value: privateDraft.data,
      runs: [{ kind: 'add', text: 'مراجعة ' + privateDraft.data.revision + ' · على هذا الجهاز فقط' }] });
  }
  const digital = digitalCopyOf(current.digitalDraft as ReturnType<typeof digitalCopyOf>);
  if (draft.digitalDraft && typeof draft.digitalDraft === 'object') {
    for (const { key, label } of DIGITAL_FIELDS) {
      add('digitalDraft.' + key, label, digital[key], (draft.digitalDraft as Record<string, unknown>)[key]);
    }
  }
  return result;
}

/** Only explicitly reviewed values may cross into the editor, including individual digital channels. */
export function selectedDraftFields<T extends Record<string, unknown>>(current: T, differences: DraftDifference[], keys: string[]): Partial<T> {
  const fields: Record<string, unknown> = {};
  for (const { key, value } of differences) {
    if (!keys.includes(key)) continue;
    if (key.startsWith('digitalDraft.')) {
      fields.digitalDraft = { ...((fields.digitalDraft ?? current.digitalDraft) as object), [key.slice('digitalDraft.'.length)]: value };
    } else fields[key] = value;
  }
  return fields as Partial<T>;
}
