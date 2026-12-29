import { ografCueError, ografRevisionChanged, type StoryOgrafCue, type ApprovedOgrafReference } from './ografStory';
import { sameMediaTimeline, storyTimelineError, type NewsMediaCue } from './newsMediaTimeline';
import { arabicDate } from './dates';
import { storyFlagError, storyFlagsOf, type StoryFlag } from './storyFlags';
import { bulletinFieldDefinitionsError, bulletinFieldValuesError, type StoryFieldCatalog, type StoryFieldValues } from './bulletinStoryFields';
import { normalizeArabic } from './search';
import { anchorScriptWords, narration } from './presenterTiming';
import type { BulletinMediaReview } from './bulletinMediaReview';
import type { AiReviewFields } from './aiHumanReview';

/**
 * News bulletins, modelled on how newsroom systems (Octopus, iNEWS) run a newscast:
 * a rundown of stories with professional story types, read time from the anchor script
 * and clip cues, front/back timing against a hard out, float/kill, and editor approval.
 * Shared by the client and the server so both apply the same rules.
 */

// ---------------------------------------------------------------------------
// Story types
// ---------------------------------------------------------------------------

export const STORY_TYPES = [
  { id: 'READER', name: 'قراءة', code: 'RDR', hint: 'المذيع يقرأ الخبر', read: true, clip: false, manual: false },
  { id: 'VO', name: 'صورة بصوت المذيع', code: 'VO', hint: 'المذيع يقرأ فوق الصورة', read: true, clip: true, manual: false },
  { id: 'SOT', name: 'تصريح', code: 'SOT', hint: 'مقدمة من المذيع ثم التصريح', read: true, clip: true, manual: false },
  { id: 'VOSOT', name: 'صورة وتصريح', code: 'VO/SOT', hint: 'قراءة فوق الصورة ثم تصريح', read: true, clip: true, manual: false },
  { id: 'PKG', name: 'تقرير', code: 'PKG', hint: 'مقدمة المذيع ثم التقرير كاملاً', read: true, clip: true, manual: false },
  { id: 'LIVE', name: 'رسالة مباشرة', code: 'LIVE', hint: 'مقدمة ثم المراسل على الهواء', read: true, clip: false, manual: true },
  { id: 'PHONE', name: 'اتصال هاتفي', code: 'PHO', hint: 'مقدمة ثم مداخلة هاتفية', read: true, clip: false, manual: true },
  { id: 'HEADLINES', name: 'العناوين', code: 'HDL', hint: 'عناوين النشرة', read: true, clip: false, manual: false },
  { id: 'SPORT', name: 'رياضة', code: 'SPT', hint: 'فقرة الرياضة', read: true, clip: true, manual: false },
  { id: 'WEATHER', name: 'طقس', code: 'WX', hint: 'النشرة الجوية', read: true, clip: false, manual: true },
  { id: 'BREAK', name: 'فاصل', code: 'BRK', hint: 'فاصل إعلاني', read: false, clip: false, manual: true },
] as const;
export type StoryType = (typeof STORY_TYPES)[number]['id'];
export function storyTypeOf(id?: string, settings?: BulletinTypeSettings | null) {
  const type = STORY_TYPES.find(item => item.id === id) || STORY_TYPES[0];
  return {
    ...type,
    name: settings?.bulletinStoryLabels?.[type.id] || type.name,
    code: settings?.bulletinStoryCodes?.[type.id] || type.code,
  };
}

export const STORY_STATUSES = [
  { id: 'DRAFT', name: 'مسودة' },
  { id: 'READY', name: 'جاهزة للاعتماد' },
  { id: 'APPROVED', name: 'معتمدة' },
] as const;
export type StoryStatus = (typeof STORY_STATUSES)[number]['id'];
export const storyStatusName = (id?: string) => STORY_STATUSES.find((s) => s.id === id)?.name || 'مسودة';

export const GRAPHIC_KINDS = [
  { id: 'STRAP', name: 'شارة اسم' },
  { id: 'TITLE', name: 'عنوان سفلي' },
  { id: 'FULLSCREEN', name: 'شاشة كاملة' },
  { id: 'MAP', name: 'خريطة' },
] as const;
export type GraphicKind = (typeof GRAPHIC_KINDS)[number]['id'];
export const GRAPHIC_FIELD_TYPES = ['text', 'long', 'number', 'date', 'time', 'url'] as const;
export type GraphicFieldType = (typeof GRAPHIC_FIELD_TYPES)[number];
export interface GraphicKindDefinition {
  id: string;
  name: string;
  base: GraphicKind;
  archived?: boolean;
  fields?: string[];
  fieldTypes?: GraphicFieldType[];
}
export const GRAPHIC_FIELD_MAX = 8;
const factoryGraphics: GraphicKindDefinition[] = [
  { id:'bgk-default-place', name: 'الأماكن', base: 'TITLE', fields: ['المكان', 'المنطقة'] },
  { id:'bgk-default-call', name: 'الاتصال', base: 'STRAP', fields: ['اسم المتصل', 'الصفة', 'مكان الاتصال'] },
  { id:'bgk-default-news', name: 'بتر الخبر', base: 'TITLE', fields: ['العنوان', 'التفاصيل'] },
];

export interface StoryGraphic {
  /** MOS always uses the built-in kind, even when an editor chooses a station label. */
  kind: GraphicKind;
  graphicKindId?: string;
  /** Snapshot of positional labels. Older, free-form graphics have only lines. */
  fields?: string[];
  fieldTypes?: GraphicFieldType[];
  lines: string[];
}

export function graphicForKind(choice: GraphicKindDefinition, lines: string[] = ['']): StoryGraphic {
  const { id, base: kind, fields } = choice;
  const target = { kind, graphicKindId: id === kind ? undefined : id };
  if (!fields?.length) return { ...target, lines: [...lines] };
  return {
    ...target, fields: [...fields],
    ...(choice.fieldTypes && { fieldTypes: [...choice.fieldTypes] }),
    lines: fields.map((_, i) => i === fields.length - 1 ? lines.slice(i).join('\n') : lines[i] ?? ''),
  };
}

/** Match surviving labels before transferring renamed or removed fields. Never drop text. */
export function switchGraphicTemplate(choice: GraphicKindDefinition, previous: StoryGraphic): StoryGraphic {
  if (!choice.fields?.length || !previous.fields?.length) return graphicForKind(choice, previous.lines);
  const indexes = choice.fields.map(label => previous.fields!.indexOf(label));
  const unused = previous.lines.filter((_,i)=>!indexes.includes(i));
  const next = indexes.map(i=>i<0 ? (unused.shift() ?? '') : previous.lines[i] ?? '');
  return graphicForKind(choice,[...next,...unused.filter(Boolean)]);
}

export function prepareStoryGraphics(graphics: StoryGraphic[]): StoryGraphic[] {
  return graphics.map(graphic => {
    const lines = graphic.lines.map(line => line.trim());
    return { ...graphic, lines: graphic.fields ? lines : lines.filter(Boolean) };
  }).filter(graphic => graphic.lines.some(Boolean));
}

/** Validate numeric input without changing the numerals sent to the graphics desk. */
export function normalizeGraphicNumber(value: string): string {
  return value.trim().replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15)).replace(/٫/g, '.');
}

export function graphicFieldValueError(type: GraphicFieldType | undefined, value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  switch (type) {
    case 'number':
      return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalizeGraphicNumber(text)) ? null : 'أدخل رقمًا صحيحًا أو عشريًا';
    case 'date': {
      const day = new Date(text + 'T00:00:00Z');
      return /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === text
        ? null : 'أدخل تاريخًا صالحًا';
    }
    case 'time':
      return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text) ? null : 'أدخل وقتًا صالحًا بالساعات والدقائق';
    case 'url':
      return validClipUrl(text) ? null : 'أدخل رابطًا صالحًا يبدأ بـ https:// أو http:// دون بيانات دخول';
    default:
      return null;
  }
}

/** For operator-facing sheets only. MOS consumes raw lines without labels. */
export function graphicDisplayLines(graphic: StoryGraphic): string[] {
  if (!graphic.fields) return graphic.lines;
  return graphic.lines.map((line, i) => line.trim() ? `${graphic.fields![i]}: ${line}` : '').filter(Boolean);
}

export const BULLETIN_KINDS = [
  { id: 'MAIN', name: 'نشرة رئيسية' },
  { id: 'BRIEF', name: 'موجز' },
  { id: 'HOURLY', name: 'نشرة الساعة' },
  { id: 'SPECIAL', name: 'تغطية خاصة' },
] as const;
export type BulletinKind = string;
export interface BulletinKindDefinition { id: BulletinKind; name: string }
export interface BulletinTypeSettings {
  bulletinStoryFlags?: StoryFlag[];
  bulletinStoryFields?: StoryFieldCatalog;
  bulletinKinds?: BulletinKindDefinition[];
  bulletinStoryKinds?: { id: string; name: string; base: StoryType; code?: string }[];
  bulletinStoryLabels?: Partial<Record<StoryType, string>>;
  bulletinStoryCodes?: Partial<Record<StoryType, string>>;
  bulletinGraphicLabels?: Partial<Record<GraphicKind, string>>;
  bulletinGraphicFields?: Partial<Record<GraphicKind, string[]>>;
  bulletinGraphicFieldTypes?: Partial<Record<GraphicKind, GraphicFieldType[]>>;
  bulletinGraphicOrder?: string[];
  bulletinGraphicDeleted?: string[];
  bulletinGraphicArchivedBases?: GraphicKind[];
  bulletinGraphicKinds?: GraphicKindDefinition[];
}
type BulletinCatalog = BulletinTypeSettings | null | undefined;
export const BULLETIN_KIND_ID = /^(?:MAIN|BRIEF|HOURLY|SPECIAL|bkind-[A-Za-z0-9_-]{1,64})$/;

export function bulletinKindsOf(settings?: BulletinCatalog): BulletinKindDefinition[] {
  const kinds = new Map<BulletinKind, BulletinKindDefinition>(BULLETIN_KINDS.map(kind => [kind.id, kind]));
  for (const kind of settings?.bulletinKinds || []) kinds.set(kind.id, kind);
  return [...kinds.values()];
}

export const bulletinKindName = (id?: string, settings?: BulletinCatalog) => bulletinKindsOf(settings).find(kind => kind.id === id)?.name || 'نشرة';
export const bulletinStoryTypesOf = (settings?: BulletinCatalog) => STORY_TYPES.map(item => storyTypeOf(item.id, settings));
export const BULLETIN_STORY_KIND_ID = /^bsk-[A-Za-z0-9_-]{1,64}$/;
export function bulletinStoryChoices(settings?: BulletinCatalog) {
  const bases = bulletinStoryTypesOf(settings);
  const custom = (settings?.bulletinStoryKinds || []).map(kind => ({
    ...storyTypeOf(kind.base, settings), id: kind.id, name: kind.name, base: kind.base, code: kind.code || '',
  }));
  return [...bases.map(item => ({ ...item, id: String(item.id), base: item.id })), ...custom];
}
export function bulletinStoryChoice(id: string, settings?: BulletinCatalog) {
  const choice = bulletinStoryChoices(settings).find(item => item.id === id);
  return choice ? { type: choice.base, storyKindId: choice.id === choice.base ? undefined : choice.id } : null;
}
export const bulletinStoryOptionLabel = ({ code, name }: { code: string; name: string }) => code ? `${code} · ${name}` : name;

export function bulletinStoryImportChoice(format: string | undefined, catalog = bulletinStoryChoices()): { type: StoryType; storyKindId?: string } {
  const tag = normalizeBulletinStoryCode(format ?? '');
  if (!tag) return { type: 'READER' };
  const name = normalizeArabic(format ?? '').trim();
  const configured = catalog.find(item => item.code === tag || normalizeArabic(item.name).trim() === name);
  if (configured) return { type: configured.base, storyKindId: configured.id === configured.base ? undefined : configured.id };
  if (tag === 'OOV') return { type: 'VO' };
  if (tag === 'VT' || tag === 'VC') return { type: 'PKG' };
  return { type: STORY_TYPES.find(item => item.id === tag || item.code === tag)?.id ?? 'READER' };
}
export function bulletinStoryName(story: { type: StoryType; storyKindId?: string }, settings?: BulletinCatalog) {
  return bulletinStoryPresentation(story, settings).name;
}
export function bulletinStoryPresentation(story: { type: StoryType; storyKindId?: string }, settings?: BulletinCatalog) {
  const base = storyTypeOf(story.type, settings);
  const kind = story.storyKindId ? settings?.bulletinStoryKinds?.find(item => item.id === story.storyKindId && item.base === story.type) : undefined;
  return kind ? { ...base, name: kind.name, code: kind.code || '' } : base;
}
/** Seed missing templates for older stations without replacing renamed, archived or similarly named entries. */
export function editableGraphicTemplates(settings?: BulletinCatalog): GraphicKindDefinition[] {
  const saved = settings?.bulletinGraphicKinds ?? [];
  const names = [...saved.map(k=>k.name), ...Object.values(settings?.bulletinGraphicLabels ?? {})]
    .map(name=>normalizeArabic(name ?? '').trim());
  const missing = factoryGraphics.filter(g=>!saved.some(k=>k.id===g.id) && !names.includes(normalizeArabic(g.name).trim()));
  const deleted = new Set(settings?.bulletinGraphicDeleted);
  const room = Math.max(0, 40 - saved.filter(kind => !deleted.has(kind.id)).length);
  return [...saved, ...missing.slice(0, room).map(g => ({ ...g, fields: g.fields?.slice() }))];
}

export function bulletinGraphicKindsOf(settings?: BulletinCatalog): GraphicKindDefinition[] {
  const definitions = [
    ...GRAPHIC_KINDS.map(item => ({
      id: item.id, base: item.id, name: settings?.bulletinGraphicLabels?.[item.id] || item.name,
      fields: settings?.bulletinGraphicFields?.[item.id],
      fieldTypes: settings?.bulletinGraphicFieldTypes?.[item.id],
      archived: settings?.bulletinGraphicArchivedBases?.includes(item.id) || undefined,
    })),
    ...editableGraphicTemplates(settings),
  ];
  if (!settings?.bulletinGraphicOrder?.length) return definitions;
  const rank = new Map(settings.bulletinGraphicOrder.map((id, i) => [id, i]));
  return definitions.sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
}

function validGraphicTypes({ fields, fieldTypes }: Pick<StoryGraphic, 'fields' | 'fieldTypes'>): boolean {
  return fieldTypes === undefined || (Array.isArray(fieldTypes) && fieldTypes.length === fields?.length &&
    fieldTypes.every(type => GRAPHIC_FIELD_TYPES.includes(type)));
}

function graphicLayout({ fields, fieldTypes }: Pick<StoryGraphic, 'fields' | 'fieldTypes'>): string {
  return JSON.stringify([fields, fieldTypes]);
}

const validTypeName = (value: unknown): value is string => typeof value === 'string' && !!normalizeArabic(value).trim() && value.length <= 80;
function validGraphicFields(fields: unknown): fields is string[] {
  return Array.isArray(fields) && fields.length > 0 && fields.length <= GRAPHIC_FIELD_MAX &&
    fields.every(field => validTypeName(field) && !/[\r\n]/.test(field)) &&
    new Set(fields.map(field => normalizeArabic(field).trim())).size === fields.length;
}
export const BULLETIN_STORY_CODE_MAX = 20;
export const MONTAGE_GRAPHIC_TEXT_MAX = 4000;
export const PRESENTER_NOTE_MAX = 300;
export const normalizeBulletinStoryCode = (value: string) => value.trim().toUpperCase();
export function isOovGraphic({ code, name }: { code: string; name: string }) {
  return [code, name].some(value => normalizeBulletinStoryCode(value).replace(/[\s/._-]+/g, '') === 'OOVGRAPH');
}
const validStoryCode = (value: unknown): value is string => typeof value === 'string' && value.length <= BULLETIN_STORY_CODE_MAX &&
  /^[A-Z0-9]+(?:[ /._-][A-Z0-9]+)*$/.test(value);

function typeLabelsError(value: unknown, fixed: readonly { id: string; name: string }[], deleted?: Set<string>) {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.entries(value).some(([key, name]) => !fixed.some(item => item.id === key) || !validTypeName(name))) {
    return 'أسماء أنواع الفقرات أو الشارات غير صالحة';
  }
  const overrides = value as Record<string, string>;
  const names = fixed.filter(item => !deleted?.has(item.id)).map(item => normalizeArabic(overrides[item.id] || item.name).trim());
  return new Set(names).size === names.length ? null : 'يوجد اسم عرض مكرر في هذه القائمة';
}

export function bulletinTypeSettingsError(settings: BulletinTypeSettings, previous?: BulletinTypeSettings) {
  const flags = settings.bulletinStoryFlags === undefined ? [] : settings.bulletinStoryFlags;
  if (!Array.isArray(flags) || flags.length > 40 || flags.some(flag =>
    !flag || typeof flag.id !== 'string' || !/^bflag-[A-Za-z0-9_-]{1,64}$/.test(flag.id) || !validTypeName(flag.name) ||
    (flag.archived !== undefined && typeof flag.archived !== 'boolean')) ||
    new Set(flags.map(flag => flag.id)).size !== flags.length) return 'حالات التحرير غير صالحة أو تتجاوز الحد المسموح';
  const knownFlags = storyFlagsOf(settings);
  if (knownFlags.some(flag => flag.replacementId !== undefined && (!flag.archived ||
    !knownFlags.some(candidate => !candidate.archived && candidate.id === flag.replacementId)))) return 'اختر بديلاً نشطًا للحالة المؤرشفة';
  if (knownFlags.length > 40) return 'يمكن تعريف حتى 40 حالة تحريرية';
  const flagNames = [...knownFlags, ...STORY_STATUSES].map(item => normalizeArabic(item.name).trim());
  if (new Set(flagNames).size !== flagNames.length) return 'اسم الحالة مستخدم بالفعل في التحرير أو الاعتماد';
  if (previous?.bulletinStoryFlags?.some(old => !flags.some(item => item.id === old.id))) {
    return 'يمكن أرشفة الحالة التحريرية مع الحفاظ على ارتباطها بالمواد السابقة';
  }
  const kinds = settings.bulletinKinds;
  if (kinds !== undefined && (!Array.isArray(kinds) || kinds.length > 40 ||
      kinds.some(item => !item || typeof item.id !== 'string' || !BULLETIN_KIND_ID.test(item.id) || !validTypeName(item.name)) ||
      new Set(kinds.map(item => item.id)).size !== kinds.length)) return 'أنواع النشرات غير صالحة أو تتجاوز الحد المسموح';
  const known = bulletinKindsOf(settings);
  const names = known.map(item => normalizeArabic(item.name).trim());
  if (new Set(names).size !== names.length) return 'اسم نوع النشرة موجود بالفعل';
  if (bulletinKindsOf(previous).some(item => !known.some(kind => kind.id === item.id))) return 'يمكن تعديل أسماء الأنواع مع الحفاظ على ارتباط النشرات والقوالب بها';
  for (const ids of [settings.bulletinGraphicOrder, settings.bulletinGraphicDeleted]) {
    if (ids !== undefined && (!Array.isArray(ids) || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length)) {
      return 'قائمة ترتيب الشارات أو حذفها غير صالحة';
    }
  }
  const deleted = new Set(settings.bulletinGraphicDeleted);
  const invalidLabels = typeLabelsError(settings.bulletinStoryLabels, STORY_TYPES) || typeLabelsError(settings.bulletinGraphicLabels, GRAPHIC_KINDS, deleted);
  if (invalidLabels) return invalidLabels;
  const graphics = settings.bulletinGraphicKinds === undefined ? [] : settings.bulletinGraphicKinds;
  if (!Array.isArray(graphics) || graphics.some(item =>
    !item || typeof item.id !== 'string' || !/^bgk-[A-Za-z0-9_-]{1,64}$/.test(item.id) || !validTypeName(item.name) ||
    !GRAPHIC_KINDS.some(base => base.id === item.base) || (item.archived !== undefined && typeof item.archived !== 'boolean')) ||
    graphics.filter(item => !deleted.has(item.id)).length > 40 ||
    new Set(graphics.map(item => item.id)).size !== graphics.length) return 'أنواع الشارات غير صالحة أو تتجاوز الحد المسموح';
  const archived = settings.bulletinGraphicArchivedBases;
  if (archived !== undefined && (!Array.isArray(archived) || archived.length > GRAPHIC_KINDS.length ||
    archived.some(id=>!GRAPHIC_KINDS.some(k=>k.id===id)) || new Set(archived).size !== archived.length))
    return 'قائمة الشارات المؤرشفة غير صالحة';
  for (const fieldMap of [settings.bulletinGraphicFields, settings.bulletinGraphicFieldTypes]) {
    if (fieldMap !== undefined && (!fieldMap || typeof fieldMap !== 'object' || Array.isArray(fieldMap) ||
      Object.keys(fieldMap).some(id => !GRAPHIC_KINDS.some(kind => kind.id === id)))) return 'نوع الشارة المرتبط بالحقول غير صالح';
  }
  const definitions = bulletinGraphicKindsOf(settings);
  if (definitions.some(kind => kind.fields !== undefined && !validGraphicFields(kind.fields))) {
    return `اختر من حقل واحد إلى ${GRAPHIC_FIELD_MAX} حقول للشارة بأسماء مختلفة لا تتجاوز 80 حرفًا`;
  }
  if (definitions.some(kind => !validGraphicTypes(kind))) return 'اختر نوعًا صالحًا لكل حقل في قالب الشارة';
  const byId = new Map(definitions.map(kind => [kind.id, kind]));
  if (settings.bulletinGraphicOrder?.some(id => !byId.has(id))) return 'يتضمن الترتيب شارة غير معروفة';
  if ([...deleted].some(id => !byId.get(id)?.archived)) return 'يجب أرشفة الشارة عند حذفها';
  if (previous) {
    const original = bulletinGraphicKindsOf(previous);
    const savedIds = new Set(graphics.map(item => item.id));
    // A removed, customized factory template must not silently reappear as its default.
    if (previous.bulletinGraphicKinds?.some(old => !savedIds.has(old.id)) ||
      original.some(old => byId.get(old.id)?.base !== old.base)) {
      return 'يمكن أرشفة الشارة مع الحفاظ على نوعها الأساسي وارتباطها بالقصص السابقة';
    }
    if (previous.bulletinGraphicDeleted?.some(id => !deleted.has(id)) || original.some(old => {
      const next = byId.get(old.id)!;
      return deleted.has(old.id) && (next.name !== old.name || graphicLayout(old) !== graphicLayout(next));
    })) return 'احتفظ بتعريف الشارة المحذوفة لحماية القصص السابقة';
  }
  const graphicNames = definitions.filter(item => !deleted.has(item.id)).map(item => normalizeArabic(item.name).trim());
  if (new Set(graphicNames).size !== graphicNames.length) return 'اسم الشارة موجود بالفعل';
  const codes = settings.bulletinStoryCodes;
  if (codes !== undefined && (!codes || typeof codes !== 'object' || Array.isArray(codes) ||
    Object.entries(codes).some(([id, code]) => !STORY_TYPES.some(type => type.id === id) || !validStoryCode(code)))) {
    return 'اختصار نوع القصة غير صالح';
  }
  const variants = settings.bulletinStoryKinds ?? [];
  if (!Array.isArray(variants) || variants.length > 40 || variants.some(item =>
    !item || typeof item.id !== 'string' || !BULLETIN_STORY_KIND_ID.test(item.id) || !validTypeName(item.name) ||
    !STORY_TYPES.some(base => base.id === item.base)) || new Set(variants.map(item => item.id)).size !== variants.length) {
    return 'أنواع القصص المخصصة غير صالحة أو تتجاوز الحد المسموح';
  }
  if (variants.some(item => item.code !== undefined && !validStoryCode(item.code))) return 'اختصار نوع القصة غير صالح';
  const displayCodes = bulletinStoryChoices(settings).map(item => item.code).filter(Boolean);
  if (new Set(displayCodes).size !== displayCodes.length) return 'اختصار نوع القصة مكرر';
  const storyNames = bulletinStoryChoices(settings).map(item => normalizeArabic(item.name).trim());
  if (new Set(storyNames).size !== storyNames.length) return 'اسم نوع القصة موجود بالفعل';
  if (previous?.bulletinStoryKinds?.some(old => !variants.some(item => item.id === old.id && item.base === old.base))) {
    return 'يمكن تعديل مصطلح نوع القصة مع الاحتفاظ بأساسه التشغيلي وارتباطه بالقصص السابقة';
  }
  return bulletinFieldDefinitionsError(settings.bulletinStoryFields, previous?.bulletinStoryFields, bulletinStoryChoices(settings).map(item => item.id));
}

export const BULLETIN_STATUSES = [
  { id: 'PLANNING', name: 'قيد الإعداد' },
  { id: 'ON_AIR', name: 'على الهواء' },
  { id: 'DONE', name: 'أُذيعت' },
] as const;
export type BulletinStatus = (typeof BULLETIN_STATUSES)[number]['id'];

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

export interface Bulletin {
  id: string;
  stationId?: string;
  ownerStationId?: string;
  title: string;
  kind: BulletinKind;
  /** Local air date (YYYY-MM-DD) and time (HH:MM). */
  date: string;
  startTime: string;
  /** Planned length; the hard out is start + planned. */
  plannedSeconds: number;
  /** Optional speed for this edition. Otherwise use the presenter's measured pace. */
  readingWpm?: number;
  editorId?: string;
  editorName?: string;
  anchors: string[];
  studioName?: string;
  status: BulletinStatus;
  notes?: string;
  formatId?: string;
  /** Ordered sign-offs a story needs before air; empty = the bulletin editor alone. */
  approvalSteps?: ApprovalStep[];
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface BulletinStory extends AiReviewFields {
  mediaTimeline?: NewsMediaCue[];
  /** Additional editorial classification, independent of the approval workflow. */
  editorialFlagId?: string;
  customFieldValues?: StoryFieldValues;
  id: string;
  bulletinId: string;
  /** Sort key; moving a story only rewrites that story, so colleagues' edits never collide. */
  rank: number;
  slug: string;
  type: StoryType;
  storyKindId?: string;
  anchorName?: string;
  /** What the anchor reads (intro / link / full reader). */
  script: string;
  /** One plain-text cue for the presenter. Never included in spoken copy or reading time. */
  presenterNote?: string;
  /** Plain copy for video editing only, separate from the anchor and live CG. */
  montageGraphicText?: string;
  clipMediaId?: string;
  /** An operator-opened web link, mutually exclusive with a library asset. */
  clipUrl?: string;
  clipSeconds?: number;
  mediaReview?: BulletinMediaReview;
  /** Duration for live links, phone-ins, weather and breaks. */
  manualSeconds?: number;
  graphics?: StoryGraphic[];
  knowledgeRefs?: import('./editorialKnowledge').KnowledgeLink[];
  /** One video-relative, first-party OGraf template; never sent to the live CG bridge. */
  ografCue?: StoryOgrafCue;
  approvedOgraf?: ApprovedOgrafReference | null;
  approvedOgrafUsage?: import('./ografEditorialFields').OgrafEditorialUsage | null;
  ografInstances?: import('./ografInstances').OgrafInstance[];
  directorNotes?: string;
  remoteGuest?: BulletinRemoteGuest;
  newsId?: string;
  /** updatedAt of the newsroom story when its text was taken, to flag later changes. */
  newsUpdatedAt?: string;
  newsSourceSnapshot?: string;
  /** Immediate source when copied from another bulletin. */
  sourceStoryId?: string;
  wireId?: string;
  status: StoryStatus;
  floated?: boolean;
  killed?: boolean;
  writerId?: string;
  writerName?: string;
  approvedById?: string;
  approvedByName?: string;
  approvedAt?: string;
  /** Sign-offs collected so far, in chain order (server-stamped). */
  approvals?: StoryApproval[];
  returnNote?: string;
  returnedById?: string;
  returnedByName?: string;
  returnedAt?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface BulletinRemoteGuest {
  guestId: string;
  confirmed: boolean;
  confirmedAt?: string;
  check?: { status: 'PASSED' | 'FAILED'; at: string; note: string };
}

/** A reusable bulletin layout, optionally on a weekly schedule. */
export interface BulletinFormat {
  id: string;
  name: string;
  kind: BulletinKind;
  startTime: string;
  plannedSeconds: number;
  /** Weekdays it airs (0 = Sunday). Empty = template only, never scheduled. */
  days: number[];
  /** Create the day's bulletin automatically (otherwise the desk creates it from the list). */
  autoCreate: boolean;
  editorId?: string;
  editorName?: string;
  anchors?: string[];
  studioName?: string;
  approvalSteps?: ApprovalStep[];
  stories: { slug: string; type: StoryType; storyKindId?: string; manualSeconds?: number; script?: string }[];
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string | null;
}

// ---------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------

/** Arabic newsreading pace (about 130 words a minute). */
export const WORDS_PER_SECOND = 2.16;

export function plainText(html: string): string {
  return String(html || '')
    .replace(/<\s*(br|\/p|\/div|\/li|\/h\d)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Anchor read time; bracketed directions like [كاميرا 2] are not read aloud. */
export function readSeconds(script: string, wpm?: number): number {
  const speed = typeof wpm === 'number' && Number.isInteger(wpm) && wpm >= 60 && wpm <= 300 ? wpm : undefined;
  const text = plainText(script);
  const words = speed ? anchorScriptWords(text) : (narration(text).match(/\S+/g) || []).length;
  const wordsPerSecond = speed ? speed / 60 : WORDS_PER_SECOND;
  return words ? Math.max(3, Math.ceil(words / wordsPerSecond)) : 0;
}

const durationSeconds = (n?: number) => Number.isFinite(Number(n)) && Number(n) > 0 ? Math.min(86400, Math.round(Number(n))) : 0;

export function storyTiming(s: Pick<BulletinStory, 'type' | 'script' | 'clipSeconds' | 'manualSeconds'>, wpm?: number) {
  const t = storyTypeOf(s.type);
  const read = t.read ? readSeconds(s.script, wpm) : 0;
  const clip = t.clip ? durationSeconds(s.clipSeconds) : 0;
  const manual = t.manual ? durationSeconds(s.manualSeconds) : 0;
  // A VO starts under the presenter's first word. Other clips (including the
  // soundbite in VO/SOT) follow the read. Never truncate a longer narration.
  const clipOffset = t.clip && t.id !== 'VO' ? read : 0;
  return { read, clip, manual, clipOffset, total: Math.max(read, clipOffset + clip) + manual };
}

export const byRank = <T extends { rank: number }>(a: T, b: T) => a.rank - b.rank;

/** Stories that air: ordered, not floated, not killed. */
export const airStories = <T extends BulletinStory>(stories: T[]) => stories.filter((s) => !s.deletedAt && !s.floated && !s.killed).sort(byRank);

export const minutesOfDay = (hhmm?: string) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
};

export const clockOf = (secondsOfDay: number) => {
  const s = ((Math.round(secondsOfDay) % 86400) + 86400) % 86400;
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

export const mmss = (seconds: number) => {
  const sign = seconds < 0 ? '-' : '';
  const s = Math.abs(Math.round(seconds));
  return `${sign}${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * Front time (when each story starts on the clock), back time (when it must start to hit
 * the hard out), and over/under for the whole bulletin.
 */
export function bulletinTiming(bulletin: Pick<Bulletin, 'startTime' | 'plannedSeconds' | 'readingWpm'>, stories: BulletinStory[], paceFor?: (story: BulletinStory) => number | undefined) {
  const start = minutesOfDay(bulletin.startTime) * 60;
  const planned = durationSeconds(bulletin.plannedSeconds);
  const hardOut = start + planned;
  const list = airStories(stories);
  const durations = list.map((s) => storyTiming(s, bulletin.readingWpm ?? paceFor?.(s)).total);
  const total = durations.reduce((a, b) => a + b, 0);
  const rows = new Map<string, { front: number; back: number; duration: number }>();
  let front = start;
  let remaining = total;
  list.forEach((s, i) => {
    rows.set(s.id, { front, back: hardOut - remaining, duration: durations[i] });
    front += durations[i];
    remaining -= durations[i];
  });
  return { start, hardOut, total, planned, overUnder: total - planned, rows };
}

/** Rank between two neighbours (or at an end) for inserting/moving a story. */
export function rankBetween(before?: number, after?: number): number {
  if (before === undefined && after === undefined) return 1000;
  if (before === undefined) return (after as number) - 1000;
  if (after === undefined) return before + 1000;
  return (before + after) / 2;
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

const CONTENT_FIELDS = ['slug', 'type', 'storyKindId', 'script', 'clipMediaId', 'clipUrl', 'clipSeconds', 'manualSeconds', 'graphics', 'knowledgeRefs', 'anchorName'] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
type MontageCopy = Pick<BulletinStory, 'montageGraphicText'>;
export const montageGraphicTextChanged = (before: MontageCopy | null | undefined, after: MontageCopy) =>
  !!before && (before.montageGraphicText ?? '') !== (after.montageGraphicText ?? '');
type PresenterCue = Pick<BulletinStory, 'presenterNote'>;
export const presenterNoteChanged = (before: PresenterCue | null | undefined, after: PresenterCue) =>
  !!before && (before.presenterNote ?? '') !== (after.presenterNote ?? '');
/** A change to either delivery requires a fresh sign-off even when made by an approver. */
export const storyDeliveryTextChanged = (before: (MontageCopy & PresenterCue) | null | undefined, after: MontageCopy & PresenterCue) =>
  montageGraphicTextChanged(before, after) || presenterNoteChanged(before, after);
export const storyContentChanged = (before: any, after: any) =>
  storyDeliveryTextChanged(before, after) ||
  !sameMediaTimeline(before?.mediaTimeline, after?.mediaTimeline) ||
  CONTENT_FIELDS.some((k) => !same(before?.[k], after?.[k])) || ografRevisionChanged(before, after) ||
  !same(before?.customFieldValues ?? {}, after?.customFieldValues ?? {}) ||
  !same([before?.remoteGuest?.guestId, before?.remoteGuest?.confirmed], [after?.remoteGuest?.guestId, after?.remoteGuest?.confirmed]);

export interface BulletinActor {
  id: string;
  /** Holds bulletins.approve (managing / chief editors). */
  canApprove: boolean;
  canEdit: boolean;
  /** Role code (e.g. EDITOR) for role-based approval steps. */
  role?: string;
}

// ---------------------------------------------------------------------------
// Approval chain
// ---------------------------------------------------------------------------

export type ApprovalStepKind = 'BULLETIN_EDITOR' | 'CHIEF' | 'ROLE' | 'USER';

export interface ApprovalStep {
  id: string;
  kind: ApprovalStepKind;
  /** Optional display name, e.g. «مدير التحرير». */
  label?: string;
  roleCode?: string;
  roleName?: string;
  userId?: string;
  userName?: string;
}

export interface StoryApproval {
  stepId: string;
  byId: string;
  byName: string;
  at: string;
}

export const APPROVAL_STEP_KINDS: { id: ApprovalStepKind; name: string; hint: string }[] = [
  { id: 'BULLETIN_EDITOR', name: 'محرر النشرة المسؤول', hint: 'المحرر المعيّن لهذه النشرة' },
  { id: 'CHIEF', name: 'مدير التحرير', hint: 'أي زميل يملك صلاحية «اعتماد قصص كل النشرات»' },
  { id: 'ROLE', name: 'دور محدد', hint: 'أي زميل بهذا الدور' },
  { id: 'USER', name: 'شخص محدد', hint: 'زميل بعينه' },
];

/** Ready-made chains; anything else is built step by step. */
export const APPROVAL_PRESETS: { id: string; name: string; steps: ApprovalStep[] }[] = [
  { id: 'EDITOR', name: 'محرر النشرة فقط', steps: [{ id: 'editor', kind: 'BULLETIN_EDITOR' }] },
  { id: 'EDITOR_CHIEF', name: 'محرر النشرة ثم مدير التحرير', steps: [{ id: 'editor', kind: 'BULLETIN_EDITOR' }, { id: 'chief', kind: 'CHIEF' }] },
  { id: 'CHIEF', name: 'مدير التحرير فقط', steps: [{ id: 'chief', kind: 'CHIEF' }] },
];

export const DEFAULT_APPROVAL_STEPS: ApprovalStep[] = APPROVAL_PRESETS[0].steps;

export const approvalStepsOf = (bulletin: Pick<Bulletin, 'approvalSteps'> | null | undefined): ApprovalStep[] =>
  bulletin?.approvalSteps?.length ? bulletin.approvalSteps : DEFAULT_APPROVAL_STEPS;

export function approvalStepName(step: ApprovalStep, bulletin?: Pick<Bulletin, 'editorName'> | null): string {
  if (step.label) return step.label;
  if (step.kind === 'BULLETIN_EDITOR') return bulletin?.editorName ? `محرر النشرة (${bulletin.editorName})` : 'محرر النشرة';
  if (step.kind === 'CHIEF') return 'مدير التحرير';
  if (step.kind === 'ROLE') return step.roleName || step.roleCode || 'دور';
  return step.userName || 'زميل محدد';
}

/** Can this person give this sign-off? (A chief may stand in for the bulletin editor.) */
export function canActOnStep(step: ApprovalStep, bulletin: Pick<Bulletin, 'editorId'> | null | undefined, actor: BulletinActor): boolean {
  switch (step.kind) {
    case 'BULLETIN_EDITOR':
      return (!!bulletin?.editorId && bulletin.editorId === actor.id) || actor.canApprove;
    case 'CHIEF':
      return actor.canApprove;
    case 'ROLE':
      return !!step.roleCode && actor.role === step.roleCode;
    case 'USER':
      return !!step.userId && step.userId === actor.id;
    default:
      return false;
  }
}

/** The sign-off a story is waiting for (null when fully approved). */
export function nextApprovalStep(bulletin: Pick<Bulletin, 'approvalSteps'> | null | undefined, story: Pick<BulletinStory, 'approvals'> | null | undefined): ApprovalStep | null {
  const done = new Set((story?.approvals || []).map((a) => a.stepId));
  return approvalStepsOf(bulletin).find((s) => !done.has(s.id)) || null;
}

/** May this person approve this story now (its next step), or — without a story — any step? */
export function isApprover(
  bulletin: (Pick<Bulletin, 'editorId'> & Pick<Bulletin, 'approvalSteps'>) | null | undefined,
  actor: BulletinActor,
  story?: Pick<BulletinStory, 'approvals'> | null
): boolean {
  if (story !== undefined) {
    const next = nextApprovalStep(bulletin, story);
    return !!next && canActOnStep(next, bulletin, actor);
  }
  return approvalStepsOf(bulletin).some((s) => canActOnStep(s, bulletin, actor));
}

/** "2/3 — بانتظار: مدير التحرير" */
export function approvalProgress(bulletin: (Pick<Bulletin, 'approvalSteps'> & Pick<Bulletin, 'editorName'>) | null | undefined, story: Pick<BulletinStory, 'approvals' | 'status'>) {
  const steps = approvalStepsOf(bulletin);
  const signed = new Set(story.approvals?.map(a => a.stepId));
  const legacy = story.status === 'APPROVED' && !bulletin?.approvalSteps?.length;
  const done = legacy ? steps.length : steps.filter(s => signed.has(s.id)).length;
  const next = legacy ? null : nextApprovalStep(bulletin, story);
  return { total: steps.length, done, next, nextName: next ? approvalStepName(next, bulletin) : '' };
}

export function approvalStepsError(steps: any): string | null {
  if (steps === undefined || steps === null) return null;
  if (!Array.isArray(steps) || steps.length > 6) return 'مسار الاعتماد من خطوة إلى ست خطوات';
  const ids = new Set<string>();
  for (const s of steps) {
    if (!s || typeof s.id !== 'string' || !s.id || ids.has(s.id)) return 'خطوات الاعتماد غير صالحة';
    ids.add(s.id);
    if (!APPROVAL_STEP_KINDS.some((k) => k.id === s.kind)) return 'نوع خطوة الاعتماد غير معروف';
    if (s.kind === 'ROLE' && !s.roleCode) return 'اختر الدور لخطوة الاعتماد';
    if (s.kind === 'USER' && !s.userId) return 'اختر الزميل لخطوة الاعتماد';
  }
  return null;
}

function validStoryKind(story: { type: StoryType; storyKindId?: string }, settings?: BulletinCatalog) {
  return story.storyKindId === undefined || !!settings?.bulletinStoryKinds?.some(
    item => item.id === story.storyKindId && item.base === story.type,
  );
}

export function validClipUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2000 || !/^https?:\/\/[^/]/i.test(value) || /[\s\\\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}

export function presenterNoteError(note: unknown): string | null {
  if (note === undefined) return null;
  if (typeof note !== 'string' || note.length > PRESENTER_NOTE_MAX ||
      /[<>\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(note)) {
    return 'اكتب ملاحظة المذيع في سطر نصي واحد دون تنسيق، بحد أقصى ٣٠٠ حرف.';
  }
  return null;
}

export function storyError(s: any, settings?: BulletinCatalog, before?: Partial<BulletinStory> | null): string | null {
  if (!s || typeof s.bulletinId !== 'string' || !s.bulletinId) return 'القصة غير مرتبطة بنشرة';
  if (typeof s.slug !== 'string' || !s.slug.trim() || s.slug.length > 200) return 'عنوان القصة (Slug) مطلوب';
  if (!STORY_TYPES.some((t) => t.id === s.type)) return 'نوع القصة غير معروف';
  if (s.clipUrl != null) {
    if (!storyTypeOf(s.type).clip || s.clipMediaId) return 'اختر مصدر فيديو واحدًا لقصة تدعم اللقطات';
    if (!validClipUrl(s.clipUrl)) return 'أدخل رابط فيديو صالحًا يبدأ بـ https:// أو http:// دون بيانات دخول';
  }
  const badCut = storyTimelineError(s.mediaTimeline, s);
  if (badCut) return badCut;
  const badOgraf = ografCueError(s.ografCue, s.clipSeconds, storyTypeOf(s.type).clip && !!(s.clipMediaId || s.clipUrl));
  if (badOgraf) return badOgraf;
  if (!validStoryKind(s, settings)) return 'نوع القصة المخصص غير معروف أو لا يطابق أساسه التشغيلي';
  const invalidFlag = storyFlagError(settings, s.editorialFlagId, before?.editorialFlagId);
  if (invalidFlag) return invalidFlag;
  if (!STORY_STATUSES.some((t) => t.id === s.status)) return 'حالة القصة غير معروفة';
  if (typeof s.rank !== 'number' || !Number.isFinite(s.rank)) return 'ترتيب القصة غير صالح';
  if (typeof s.script !== 'string' || s.script.length > 20000) return 'نص القصة غير صالح';
  const noteIssue = presenterNoteError(s.presenterNote);
  if (noteIssue) return noteIssue;
  if (s.montageGraphicText !== undefined && (typeof s.montageGraphicText !== 'string' ||
      s.montageGraphicText.length > MONTAGE_GRAPHIC_TEXT_MAX || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s.montageGraphicText))) {
    return 'نص الجرافيك للمونتاج غير صالح أو يتجاوز الحد المسموح';
  }
  if (s.remoteGuest && (!['LIVE', 'PHONE'].includes(s.type) || typeof s.remoteGuest.guestId !== 'string' ||
      !/^[\w.:-]{1,128}$/.test(s.remoteGuest.guestId) || typeof s.remoteGuest.confirmed !== 'boolean')) return 'بيانات ضيف النشرة غير صالحة';
  if (s.graphics !== undefined && (!Array.isArray(s.graphics) || s.graphics.length > 20 || s.graphics.some((g: any) => !GRAPHIC_KINDS.some((k) => k.id === g?.kind) || !Array.isArray(g.lines))))
    return 'الشارات غير صالحة';
  // Consume each historical layout once, even if the user reordered the graphics.
  const retained = [...(before?.graphics ?? [])];
  for (const graphic of (s.graphics ?? []) as StoryGraphic[]) {
    if (graphic.lines.some(line => typeof line !== 'string') || !validGraphicTypes(graphic) ||
      (graphic.fields !== undefined && (!validGraphicFields(graphic.fields) || graphic.fields.length !== graphic.lines.length))) {
      return 'قيم الشارة لا تطابق حقول القالب';
    }
    for (const [i, type] of (graphic.fieldTypes ?? []).entries()) {
      const error = graphicFieldValueError(type, graphic.lines[i]);
      if (error) return `حقل «${graphic.fields![i]}» — ${error}`;
    }
    const kind = graphic.graphicKindId === undefined
      ? { fields: settings?.bulletinGraphicFields?.[graphic.kind], fieldTypes: settings?.bulletinGraphicFieldTypes?.[graphic.kind],
          archived: settings?.bulletinGraphicArchivedBases?.includes(graphic.kind) }
      : editableGraphicTemplates(settings).find(item => item.id === graphic.graphicKindId && item.base === graphic.kind);
    if (!kind) return 'نوع الشارة غير معروف أو لا يطابق نوعها الأساسي';
    const layout = graphicLayout(graphic);
    if (kind.archived || layout !== graphicLayout(kind)) {
      const index = retained.findIndex(old => old.kind === graphic.kind && old.graphicKindId === graphic.graphicKindId &&
        graphicLayout(old) === layout);
      if (index < 0) return kind.archived ? 'لا يمكن إضافة شارة مؤرشفة. اختر شارة متاحة' : 'تغيّرت حقول الشارة. أعد اختيار القالب';
      retained.splice(index, 1);
    }
  }
  const checkReview = s.status !== 'DRAFT' && (s.status !== before?.status || storyContentChanged(before, s));
  return bulletinFieldValuesError(s.customFieldValues, settings?.bulletinStoryFields, checkReview ? s.storyKindId || s.type : undefined);
}

/**
 * Status changes: writers mark a story ready (or pull it back to draft); only an approver
 * approves or sends it back. Returns an error, or null when allowed.
 */
export function storyStatusError(before: any, after: any, bulletin: any, actor: BulletinActor): string | null {
  const from = before?.status || 'DRAFT';
  const to = after.status;
  if (from === to) return null;
  if (to === 'APPROVED') {
    const next = nextApprovalStep(bulletin, before);
    if (!next) return null;
    return canActOnStep(next, bulletin, actor) ? null : `القصة بانتظار اعتماد: ${approvalStepName(next, bulletin)}`;
  }
  if (from === 'APPROVED') return isApprover(bulletin, actor) || storyContentChanged(before, after) ? null : 'إلغاء الاعتماد لمن يعتمد قصص النشرة';
  return actor.canEdit ? null : 'صلاحياتك لا تسمح بتعديل قصص النشرة';
}

/** Both selectors show the saved state and only transitions this operator may request. */
export function storyStatusOptions(story: Partial<BulletinStory>, bulletin: Bulletin, actor: BulletinActor, blocked = false) {
  const status = story.status || 'DRAFT';
  const readOnly = blocked || story.killed || (!actor.canEdit && !isApprover(bulletin, actor));
  return STORY_STATUSES.filter(option => option.id === status || (!readOnly &&
    (option.id !== 'APPROVED' || !!nextApprovalStep(bulletin, story)) &&
    !storyStatusError(story, { ...story, status: option.id }, bulletin, actor)));
}

export function bulletinError(b: any, settings?: BulletinCatalog): string | null {
  if (!b || typeof b.title !== 'string' || !b.title.trim()) return 'عنوان النشرة مطلوب';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) return 'تاريخ النشرة غير صالح';
  if (!/^\d{2}:\d{2}$/.test(b.startTime || '')) return 'موعد النشرة غير صالح';
  if (!(Number(b.plannedSeconds) > 0) || b.plannedSeconds > 6 * 3600) return 'مدة النشرة غير صالحة';
  if (b.readingWpm != null && (!Number.isInteger(b.readingWpm) || b.readingWpm < 60 || b.readingWpm > 300)) return 'سرعة المذيع بين 60 و300 كلمة في الدقيقة';
  if (!bulletinKindsOf(settings).some((k) => k.id === b.kind)) return 'نوع النشرة غير معروف';
  if (!BULLETIN_STATUSES.some((k) => k.id === b.status)) return 'حالة النشرة غير معروفة';
  if (!Array.isArray(b.anchors)) return 'المذيعون غير صالحين';
  return approvalStepsError(b.approvalSteps);
}

export function formatError(f: any, settings?: BulletinCatalog): string | null {
  if (!f || typeof f.name !== 'string' || !f.name.trim()) return 'اسم القالب مطلوب';
  if (!bulletinKindsOf(settings).some(kind => kind.id === f.kind)) return 'نوع النشرة في القالب غير معروف';
  if (!/^\d{2}:\d{2}$/.test(f.startTime || '')) return 'موعد القالب غير صالح';
  if (!(Number(f.plannedSeconds) > 0)) return 'مدة القالب غير صالحة';
  if (!Array.isArray(f.days) || f.days.some((d: any) => !Number.isInteger(d) || d < 0 || d > 6)) return 'أيام الجدولة غير صالحة';
  if (!Array.isArray(f.stories) || f.stories.length > 80 || f.stories.some((s: any) => !s?.slug || !STORY_TYPES.some((t) => t.id === s.type) || !validStoryKind(s, settings))) return 'قصص القالب غير صالحة';
  return approvalStepsError(f.approvalSteps);
}

// ---------------------------------------------------------------------------
// Formats & scheduling
// ---------------------------------------------------------------------------

/** Stable id so a scheduled bulletin is created once per day, whoever creates it. */
export const scheduledBulletinId = (formatId: string, date: string) => `bul-${formatId}-${date}`;

export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

export const isScheduledOn = (f: Pick<BulletinFormat, 'days' | 'deletedAt'>, date: string) => !f.deletedAt && f.days.includes(weekdayOf(date));

/** Builds a bulletin and its skeleton stories from a format. */
export function bulletinFromFormat(
  f: BulletinFormat,
  date: string,
  id: string,
  makeId: (prefix: string) => string,
  now = new Date().toISOString()
): { bulletin: Bulletin; stories: BulletinStory[] } {
  const bulletin: Bulletin = {
    id,
    title: `${f.name} — ${arabicDate(date)}`,
    kind: f.kind,
    date,
    startTime: f.startTime,
    plannedSeconds: f.plannedSeconds,
    editorId: f.editorId,
    editorName: f.editorName,
    anchors: f.anchors || [],
    studioName: f.studioName,
    status: 'PLANNING',
    formatId: f.id,
    ...(f.approvalSteps?.length ? { approvalSteps: f.approvalSteps } : {}),
    createdAt: now,
    updatedAt: now,
  };
  const stories = f.stories.map((s, i) => ({
    id: makeId('bst'),
    bulletinId: id,
    rank: (i + 1) * 1000,
    slug: s.slug,
    type: s.type,
    storyKindId: s.storyKindId,
    script: s.script || '',
    manualSeconds: s.manualSeconds,
    status: 'DRAFT' as const,
    createdAt: now,
    updatedAt: now,
  }));
  return { bulletin, stories };
}

/** Headline lines from the top stories: the first sentence of each script, or its slug. */
export function headlinesFrom(stories: BulletinStory[], count = 4): string {
  return airStories(stories)
    .filter((s) => !['HEADLINES', 'BREAK', 'WEATHER'].includes(s.type))
    .slice(0, count)
    .map((s) => {
      const first = s.script.split(/[.!؟?\n]/)[0]?.trim();
      return `• ${first && first.length <= 140 ? first : s.slug}`;
    })
    .join('\n');
}

/** A bulletin as a playable show for on-air mode, the studio screen and the prompter. */
export function bulletinAsShow(b: Bulletin, stories: BulletinStory[], activeStoryId?: string, settings?: BulletinCatalog) {
  const ordered = airStories(stories);
  // The live slot finishes under the director's control, even when removed from future takes.
  const active = activeStoryId && stories.find(story => story.id === activeStoryId && !story.deletedAt && (story.floated || story.killed));
  if (active) {
    ordered.push(active);
    ordered.sort(byRank);
  }
  return {
    id: b.id,
    kind: 'bulletin' as const,
    title: b.title,
    programName: bulletinKindName(b.kind, settings),
    broadcastDate: b.date,
    startTime: b.startTime,
    status: b.status === 'ON_AIR' ? 'ON_AIR' : b.status === 'DONE' ? 'BROADCASTED' : 'READY_FOR_BROADCAST',
    durationMinutes: durationSeconds(b.plannedSeconds) / 60,
    presenterName: b.anchors.join('، '),
    studioName: b.studioName,
    producerId: b.editorId,
    createdAt: b.createdAt,
    guests: ordered.flatMap(story => story.remoteGuest?.confirmed ? [{
      guestId: story.remoteGuest.guestId, bookingStatus: 'CONFIRMED', connectionType: 'ZOOM_SKYPE', bookingChangedAt: story.remoteGuest.confirmedAt,
    }] : []),
    questions: [],
    rundown: ordered.map((s, i) => ({
      id: s.id,
      episodeId: b.id,
      orderIndex: i + 1,
      title: s.aiAssisted && !s.aiReview ? 'قصة بانتظار مراجعة التحرير' : s.slug,
      segmentType: s.type === 'BREAK' ? 'BREAK' : s.type === 'PKG' ? 'REPORT' : 'NEWS_ITEM',
      durationSeconds: storyTiming(s, b.readingWpm).total,
      presenterName: s.anchorName || b.anchors[0] || '',
      // Only approved copy reaches the prompter.
      scriptText: s.status === 'APPROVED' && (!s.aiAssisted || s.aiReview) ? s.script : '⟨القصة بانتظار اعتماد محرر النشرة⟩',
      graphics: s.aiAssisted && (!s.aiReview || s.status !== 'APPROVED') ? [] : s.graphics || [],
      notApproved: s.status !== 'APPROVED' || !!(s.aiAssisted && !s.aiReview),
      notes: s.directorNotes || '',
      storyType: s.type,
      guests: s.remoteGuest?.confirmed ? [{ guestId: s.remoteGuest.guestId, role: 'MAIN' }] : [],
    })),
  };
}

/** The playable show behind an on-air id: a programme episode or a bulletin. */
export function findShow(id: string, list: (collection: 'episodes' | 'bulletins' | 'bulletinStories') => any[]): any | null {
  const episode = list('episodes').find((e) => e.id === id && !e.deletedAt);
  if (episode) return episode;
  const bulletin = list('bulletins').find((b) => b.id === id && !b.deletedAt);
  if (!bulletin) return null;
  return bulletinAsShow(bulletin, list('bulletinStories').filter((s) => s.bulletinId === id && !s.deletedAt));
}
