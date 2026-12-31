import type { NewsItem } from '../types';

export const DIGITAL_FIELDS = [
  { key: 'x', label: 'نص X', limit: 280 },
  { key: 'telegram', label: 'نص Telegram', limit: 500 },
  { key: 'youtubeTitle', label: 'عنوان YouTube', limit: 100 },
  { key: 'youtubeDescription', label: 'وصف YouTube', limit: 5000 },
  { key: 'youtubeChapters', label: 'فصول YouTube', limit: 2000 },
  { key: 'instagram', label: 'نص Instagram', limit: 2200 },
  { key: 'reels', label: 'نص Reels', limit: 1200 },
] as const;

export type DigitalCopyField = typeof DIGITAL_FIELDS[number]['key'];
export type DigitalCopy = Record<DigitalCopyField, string>;
/** YouTube's title, description and chapters are one independently approved output. */
export const DIGITAL_OUTPUT_FIELDS = { x: ['x'], telegram: ['telegram'], youtube: ['youtubeTitle', 'youtubeDescription', 'youtubeChapters'],
  instagram: ['instagram'], reels: ['reels'] } as const satisfies Record<string, readonly DigitalCopyField[]>;
export type DigitalOutput = keyof typeof DIGITAL_OUTPUT_FIELDS;
export type DigitalOutputApproval = { by: string; at: string; version: number };
export const digitalOutputFor = (field: DigitalCopyField): DigitalOutput => field.startsWith('youtube') ? 'youtube' : field as DigitalOutput;
export function digitalOutputVersion(pkg: DigitalPublishingPackage | undefined, output: DigitalOutput) {
  const version = pkg?.outputVersions?.[output];
  return Number.isSafeInteger(version) && version! > 0 ? version! : (pkg && DIGITAL_OUTPUT_FIELDS[output].some(key => typeof pkg[key] === 'string' && pkg[key].trim()) ? 1 : undefined);
}

type CopyOrigin = { at: string; terms: string[]; numbers?: string[] };
export type DigitalPublishingPackage = DigitalCopy & {
  origins?: Partial<Record<DigitalCopyField, CopyOrigin>>;
  approval?: { by: string; at: string };
  outputVersions?: Partial<Record<DigitalOutput, number>>;
  outputApprovals?: Partial<Record<DigitalOutput, DigitalOutputApproval>>;
  requestOutputApproval?: { output: DigitalOutput; expectedVersion: number };
  /** Transient request stripped by the server before writing. */
  requestApproval?: true;
};

export const emptyDigitalPackage = (): DigitalCopy => ({
  x: '', telegram: '', youtubeTitle: '', youtubeDescription: '', youtubeChapters: '', instagram: '', reels: '',
});

export const digitalLength = (value: string) => Array.from(value).length;
export const digitalCopyOf = (value?: Partial<DigitalCopy>): DigitalCopy => {
  const fields = emptyDigitalPackage();
  for (const { key } of DIGITAL_FIELDS) fields[key] = typeof value?.[key] === 'string' ? value[key] : '';
  return fields;
};
export const hasDigitalCopy = (value: DigitalCopy) => DIGITAL_FIELDS.some(({ key }) => value[key].trim());
export const digitalApprovalStatus = (status?: string) => status === 'APPROVED' || status === 'PUBLISHED' || status === 'SCHEDULED';

function chaptersError(value: string) {
  let previous = -1;
  for (const line of value.split(/\r?\n/).map(line => line.trim()).filter(Boolean)) {
    const parts = /^(?:(\d{1,3}):)?(\d{1,2}):([0-5]\d)\s+\S/.exec(line);
    if (!parts || (parts[1] && Number(parts[2]) >= 60)) return 'اكتب وقتاً وعنواناً لكل فصل، مثل 00:00 المقدمة';
    const seconds = Number(parts[1] || 0) * 3600 + Number(parts[2]) * 60 + Number(parts[3]);
    if (previous < 0 ? seconds !== 0 : seconds <= previous) return 'ابدأ الفصول من 00:00 ورتّبها زمنياً';
    previous = seconds;
  }
  return null;
}

export function digitalPackageError(value: unknown): string | null {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'حزمة النشر غير صالحة';
  const record = value as Record<string, unknown>;
  for (const { key, limit, label } of DIGITAL_FIELDS) {
    const text = record[key];
    if (text !== undefined && (typeof text !== 'string' || digitalLength(text) > limit)) return `${label} يصل إلى ${limit} حرفاً`;
  }
  if (record.requestApproval !== undefined && record.requestApproval !== true) return 'طلب اعتماد حزمة النشر غير صالح';
  if (record.requestOutputApproval !== undefined) {
    const request = record.requestOutputApproval as { output?: unknown; expectedVersion?: unknown } | null;
    if (!request || typeof request !== 'object' || typeof request.output !== 'string' || !Object.hasOwn(DIGITAL_OUTPUT_FIELDS, request.output) ||
      !Number.isSafeInteger(request.expectedVersion) || Number(request.expectedVersion) <= 0 || record.requestApproval)
      return 'طلب اعتماد المخرج غير صالح';
  }

  return typeof record.youtubeChapters === 'string' ? chaptersError(record.youtubeChapters) : null;
}

const sourceFields = ['title', 'shortTitle', 'summary', 'content', 'categoryId', 'sourceId', 'keywords', 'embargoUntil'] as const;
const foldDigits = (text: string) => text.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) & 15)).replace(/٫/g, '.');
const tokens = (text: string) => foldDigits(text.replace(/<[^>]*>/g, ' ').toLowerCase()).match(/[\p{L}\p{M}]+|\p{N}+(?:\.\p{N}+)*/gu) || [];
export function digitalTerms(text: string) {
  return new Set(tokens(text));
}
export function digitalSource(text: string) {
  const words = tokens(text);
  return { terms: new Set(words), numbers: words.filter(word => /^\d/.test(word)).slice(0, 256) };
}
export function copyChanges(origin: CopyOrigin | undefined, value: string, source: ReturnType<typeof digitalSource>) {
  if (!origin) return [];
  const copy = digitalTerms(value);
  const changed = new Set(origin.terms.filter(term => copy.has(term) && !source.terms.has(term)));
  const old = origin.numbers;
  if (!old || old.length !== source.numbers.length) return [...changed];
  const differences = old.map((term, i) => ({ term, next: source.numbers[i] })).filter(pair => pair.term !== pair.next);
  if (differences.length === 1 && copy.has(differences[0].term) && origin.terms.includes(differences[0].term)) {
    const { term, next } = differences[0];
    changed.delete(term);
    changed.add(term + ' ← ' + next);
  }
  return [...changed];
}

/** Only the server can stamp approval. Later changes to the copy or underlying news invalidate it. */
export function prepareDigitalPackage(
  before: Partial<NewsItem> | null,
  after: Partial<NewsItem>,
  actor: { id: string; canApprove: boolean; now: string },
): { error?: string; value?: DigitalPublishingPackage } {
  const previous = before?.digitalPackage;
  const error = digitalPackageError(after.digitalPackage);
  if (error) return { error };
  const incoming = after.digitalPackage ?? previous;
  if (incoming === undefined) return {};
  const value: DigitalPublishingPackage = digitalCopyOf(incoming);
  const outputRequest = incoming.requestOutputApproval;
  const source = digitalSource([after.title, after.shortTitle, after.summary, after.content].join(' '));
  const legacy = previous && !previous.origins && before
    ? digitalSource([before.title, before.shortTitle, before.summary, before.content].join(' ')) : undefined;
  for (const { key } of DIGITAL_FIELDS) {
    if (!value[key]) continue;
    const original = previous?.origins?.[key];
    const confirming = incoming.requestApproval || outputRequest?.output === digitalOutputFor(key);
    const retain = !confirming && previous?.[key] === value[key] && original;
    value.origins ??= {};
    const previousCopy = legacy && !confirming && previous?.[key] === value[key];
    const base = previousCopy ? legacy : source;
    value.origins[key] = retain || { at: (previousCopy ? before?.updatedAt : after.updatedAt) || actor.now,
      terms: [...digitalTerms(value[key])].filter(term => base.terms.has(term)), numbers: base.numbers };
  }
  const sourceChanged = !before || sourceFields.some(key => JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null));
  const copyChanged = DIGITAL_FIELDS.some(({ key }) => value[key] !== (previous?.[key] || ''));
  for (const output of Object.keys(DIGITAL_OUTPUT_FIELDS) as DigitalOutput[]) {
    const fields: readonly DigitalCopyField[] = DIGITAL_OUTPUT_FIELDS[output];
    const old = digitalOutputVersion(previous, output);
    const nonempty = fields.some(key => value[key].trim());
    if (old === undefined && !nonempty) continue;
    const changed = sourceChanged || fields.some(key => value[key] !== (previous?.[key] || ''));
    const version = old === undefined ? 1 : changed ? old + 1 : old;
    value.outputVersions ??= {};
    value.outputVersions[output] = version;
    const saved = previous?.outputApprovals?.[output];
    if (saved && saved.version === version && !changed && nonempty && !after.deletedAt && digitalApprovalStatus(after.status)) {
      value.outputApprovals ??= {};
      value.outputApprovals[output] = saved;
    }
  }
  if (outputRequest) {
    const { output, expectedVersion } = outputRequest;
    if (!actor.canApprove) return { error: 'اعتماد المخرج لمن يملك صلاحية اعتماد الأخبار' };
    if (sourceChanged || copyChanged || !digitalApprovalStatus(before?.status) || !digitalApprovalStatus(after.status) || after.deletedAt)
      return { error: 'احفظ نسخة الخبر والحزمة أولاً قبل اعتماد المخرج' };
    const version = value.outputVersions?.[output];
    if (!version || expectedVersion !== version || !DIGITAL_OUTPUT_FIELDS[output].some(key => value[key].trim()))
      return { error: 'تغيّرت نسخة المخرج أو أصبح فارغاً؛ أعد فتح الحزمة' };
    value.outputApprovals ??= {};
    // Only this output is stamped. It is a copy approval, not a delivery receipt.
    value.outputApprovals[output] = value.outputApprovals[output] ?? { by: actor.id, at: actor.now, version };
  }
  if (incoming.requestApproval) {
    if (!actor.canApprove) return { error: 'اعتماد حزمة النشر لمن يملك صلاحية اعتماد الأخبار' };
    if (sourceChanged || !digitalApprovalStatus(before?.status) || !digitalApprovalStatus(after.status) || after.deletedAt) {
      return { error: 'احفظ نسخة الخبر واعتمدها تحريرياً قبل اعتماد حزمة النشر' };
    }
    if (!hasDigitalCopy(value)) return { error: 'أضف نصاً للحزمة قبل اعتمادها' };
    return { value: { ...value, approval: { at: actor.now, by: actor.id } } };
  }
  if (previous?.approval && digitalApprovalStatus(after.status) && !sourceChanged &&
    DIGITAL_FIELDS.every(({ key }) => value[key] === (previous[key] || ''))) {
    return { value: { ...value, approval: previous.approval } };
  }
  return { value };
}
