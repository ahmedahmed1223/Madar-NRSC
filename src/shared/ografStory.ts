import person from '../../scripts/graphics-lab/templates/person.ograf.json';
import place from '../../scripts/graphics-lab/templates/place.ograf.json';
import intro from '../../scripts/graphics-lab/templates/intro.ograf.json';
import notice from '../../scripts/graphics-lab/templates/notice.ograf.json';

export const storyOgrafTemplates = [person, place, intro, notice] as const;

export interface StoryOgrafCue {
  templateId: string;
  title: string;
  subtitle: string;
  inMs: number;
  outMs: number;
}

const cueKeys = new Set(['templateId', 'title', 'subtitle', 'inMs', 'outMs']);

export function ografCueError(cue: unknown, duration?: number, hasClip?: boolean): string | null {
  if (cue == null) return null;
  if (typeof cue !== 'object' || Array.isArray(cue) || Object.keys(cue).some(key => !cueKeys.has(key))) {
    return 'بيانات قالب OGraf غير صالحة';
  }
  const { templateId, title, subtitle, inMs, outMs } = cue as Partial<StoryOgrafCue>;
  const template = storyOgrafTemplates.find(item => item.id === templateId);
  if (!template) return 'اختر قالب OGraf افتراضيًا معتمدًا';
  if (!hasClip || !Number.isFinite(duration) || duration! <= 0) return 'حدّد فيديو ومدته قبل حفظ جرافيك القصة';
  if (!Number.isSafeInteger(inMs) || !Number.isSafeInteger(outMs) || inMs! < 0 || outMs! <= inMs! || outMs! > duration! * 1000) {
    return 'حدّد بداية ونهاية الجرافيك داخل مدة الفيديو';
  }
  const text = (value: unknown, max: number) =>
    typeof value === 'string' && value === value.trim() && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
  if (!text(title, template.schema.properties.title.maxLength) || !text(subtitle, template.schema.properties.subtitle.maxLength)) {
    return 'املأ حقلي القالب ضمن حدود الأحرف ومن دون أسطر إضافية';
  }
  return null;
}

type CueSource = { ografCue?: StoryOgrafCue | null; clipMediaId?: string; clipUrl?: string; clipSeconds?: number };
export function ografRevisionChanged(before: CueSource | null | undefined, after: CueSource) {
  if (!before || (!before.ografCue && !after.ografCue)) return false;
  const a = before.ografCue;
  const b = after.ografCue;
  return Boolean(a) !== Boolean(b) || (!!a && !!b && (
    a.templateId !== b.templateId || a.title !== b.title || a.subtitle !== b.subtitle ||
    a.inMs !== b.inMs || a.outMs !== b.outMs
  )) || before.clipMediaId !== after.clipMediaId || before.clipUrl !== after.clipUrl || before.clipSeconds !== after.clipSeconds;
}

export function approvedOgrafRevisionChanged(
  before: (CueSource & { status?: string; approvals?: unknown[] }) | null | undefined,
  after: CueSource,
) {
  return !!before && (before.status === 'APPROVED' || Boolean(before.approvals?.length)) && ografRevisionChanged(before, after);
}
