import type { WorkflowTrack } from './workflowTracks';
import { WORKFLOW_TRACKS } from './workflowTracks';
import { ADDITIONAL_TASK_TEMPLATES } from './taskTemplateLibrary';
import { TASK_RECURRENCE_LABELS, type TaskRecurrenceFrequency } from './taskScheduling';

export const TASK_CATEGORY_COLORS = ['blue', 'emerald', 'amber', 'violet', 'sky', 'slate'] as const;
export type TaskCategoryColor = (typeof TASK_CATEGORY_COLORS)[number];

export interface TaskCategoryDef {
  id: string;
  name: string;
  color: TaskCategoryColor;
  weight: number;
  departmentId?: string;
  archived?: boolean;
}

export const DEFAULT_TASK_CATEGORIES: TaskCategoryDef[] = [
  { id: 'general', name: 'مهمة عامة / تشغيلية', color: 'slate', weight: 2 },
  { id: 'field', name: 'مهمة ميدانية', color: 'blue', weight: 3 },
  { id: 'montage_graphics', name: 'مونتاج وجرافيك', color: 'violet', weight: 3 },
  { id: 'technical', name: 'دعم فني وهندسي', color: 'sky', weight: 2 },
  { id: 'editorial', name: 'إعداد وتحرير', color: 'emerald', weight: 2 },
  { id: 'admin', name: 'تنسيق وإدارة', color: 'amber', weight: 1 },
];

export const TASK_CUSTOM_FIELD_KINDS = ['text', 'longText', 'number', 'url', 'date', 'time', 'dateTime', 'select', 'multiSelect', 'checkbox'] as const;
export type TaskCustomFieldKind = (typeof TASK_CUSTOM_FIELD_KINDS)[number];

export type TaskCustomFieldValue = string | number | boolean | string[];

export interface TaskCustomFieldDef {
  id: string;
  label: string;
  kind: TaskCustomFieldKind;
  options?: string[];
  requiredOnCreate?: boolean;
  requiredOnComplete?: boolean;
  categoryIds?: string[];
}

export type TaskTemplatePriority = 'URGENT' | 'HIGH' | 'NORMAL' | 'LOW';
const TEMPLATE_PRIORITIES: readonly TaskTemplatePriority[] = ['URGENT', 'HIGH', 'NORMAL', 'LOW'];

export interface TaskTemplateDef {
  id: string;
  name: string;
  title: string;
  description?: string;
  categoryId?: string;
  priority?: TaskTemplatePriority;
  dueHours?: number;
  recurrenceFrequency?: TaskRecurrenceFrequency;
  checklist?: string[];
  departmentId?: string;
}

export const DEFAULT_TASK_TEMPLATES: TaskTemplateDef[] = [
  {
    id: 'tpl-field-report',
    name: 'تقرير ميداني',
    title: 'تصوير وتغطية ميدانية مع المقابلات',
    description: 'تجهيز الفريق الميداني، تصوير اللقطات والمقابلات المطلوبة، وتسليم المادة الأولية.',
    categoryId: 'field',
    priority: 'HIGH',
    dueHours: 6,
    checklist: ['تأكيد الموقع والتصاريح', 'تصوير المقابلات الأساسية', 'رفع المادة الأولية'],
  },
  {
    id: 'tpl-montage-cut',
    name: 'مونتاج وجرافيك',
    title: 'مونتاج مادة مرئية وإضافة العناصر الرسومية',
    description: 'تقطيع المادة، ضبط الصوت، إضافة العناوين السفلية والتأكد من مطابقة المواصفات الفنية.',
    categoryId: 'montage_graphics',
    priority: 'NORMAL',
    dueHours: 4,
    checklist: ['استلام المواد الخام', 'ضبط الصوت والألوان', 'التصدير النهائي والمراجعة'],
  },
  {
    id: 'tpl-tech-check',
    name: 'فحص ودعم فني',
    title: 'فحص التجهيزات الفنية وتأكيد الجاهزية',
    description: 'مراجعة الاتصال والأنظمة الفنية والتأكد من عدم وجود أعطال قبل الموعد المحدد.',
    categoryId: 'technical',
    priority: 'HIGH',
    dueHours: 2,
    checklist: ['فحص الاتصال والشبكة', 'اختبار الصوت والصورة', 'تسجيل ملاحظات الجاهزية'],
  },
  {
    id: 'tpl-editorial-prep',
    name: 'إعداد وتحرير',
    title: 'إعداد ومراجعة المادة التحريرية',
    description: 'صياغة النص، التحقق من المصادر والأسماء، وتجهيز النسخة النهائية.',
    categoryId: 'editorial',
    priority: 'NORMAL',
    dueHours: 4,
    checklist: ['التحقق من المصادر', 'التدقيق اللغوي', 'إرفاق الملخص'],
  },
  {
    id: 'tpl-admin-coord',
    name: 'تنسيق وإدارة',
    title: 'تنسيق المواعيد والمتابعة الإدارية',
    description: 'التواصل مع الجهات المعنية وتأكيد الترتيبات اللوجستية والإدارية.',
    categoryId: 'admin',
    priority: 'NORMAL',
    dueHours: 24,
    checklist: ['تأكيد الموعد مع الأطراف', 'توثيق التفاصيل النهائية'],
  },
  ...ADDITIONAL_TASK_TEMPLATES,
];

export interface TaskChecklistItem {
  id: string;
  text: string;
  done: boolean;
  doneAt?: string;
  doneById?: string;
}

export interface CustomCardKindDef {
  id: string;
  name: string;
  track?: WorkflowTrack;
  archived?: boolean;
}

export const MAX_TASK_CATEGORIES = 40;
export const MAX_TASK_TEMPLATES = 40;
export const MAX_TASK_CUSTOM_FIELDS = 25;
export const MAX_CUSTOM_CARD_KINDS = 30;
export const MAX_TASK_CHECKLIST_ITEMS = 30;

const SAFE_ID = /^[a-zA-Z0-9_-]{1,40}$/;
const ITEM_ID = /^[a-zA-Z0-9_.:-]{1,128}$/;
const HTTP_URL = /^https?:\/\/\S+$/i;

export const CARD_KINDS = [
  { id: 'NEWS', name: 'خبر' },
  { id: 'BRIEF', name: 'موجز' },
  { id: 'REPORT', name: 'تقرير' },
  { id: 'BULLETIN', name: 'نشرة' },
  { id: 'PROGRAM', name: 'برنامج' },
  { id: 'INTERVIEW', name: 'مقابلة' },
  { id: 'OPERATIONS', name: 'عمل تشغيلي / إداري' },
  { id: 'OTHER', name: 'مادة أخرى' },
] as const;

export function taskCategoriesOf(
  settings: { taskCategories?: TaskCategoryDef[] } | null | undefined,
): TaskCategoryDef[] {
  return Array.isArray(settings?.taskCategories) && settings.taskCategories.length > 0
    ? settings.taskCategories
    : DEFAULT_TASK_CATEGORIES;
}

export function taskTemplatesOf(
  settings: { taskTemplates?: TaskTemplateDef[] } | null | undefined,
): TaskTemplateDef[] {
  return Array.isArray(settings?.taskTemplates) ? settings.taskTemplates : DEFAULT_TASK_TEMPLATES;
}

export function taskCustomFieldsOf(
  settings: { taskCustomFields?: TaskCustomFieldDef[] } | null | undefined,
): TaskCustomFieldDef[] {
  return Array.isArray(settings?.taskCustomFields) ? settings.taskCustomFields : [];
}

export function customCardKindsOf(
  settings: { cardKinds?: CustomCardKindDef[] } | null | undefined,
): CustomCardKindDef[] {
  return Array.isArray(settings?.cardKinds) ? settings.cardKinds : [];
}

export function taskCategoryById(
  categories: readonly TaskCategoryDef[],
  id?: string,
): TaskCategoryDef | undefined {
  return id ? categories.find((category) => category.id === id) : undefined;
}

export function taskCategoriesError(value: unknown): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_TASK_CATEGORIES) {
    return `تصنيفات المهام بين 1 و${MAX_TASK_CATEGORIES}`;
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return 'تصنيف المهمة غير صالح';
    const cat = item as Partial<TaskCategoryDef>;
    if (typeof cat.id !== 'string' || !SAFE_ID.test(cat.id)) return 'معرّف تصنيف المهمة غير صالح';
    if (typeof cat.name !== 'string' || !cat.name.trim() || cat.name.length > 60) {
      return 'اسم تصنيف المهمة مطلوب وبحد أقصى 60 حرفاً';
    }
    if (typeof cat.color !== 'string' || !(TASK_CATEGORY_COLORS as readonly string[]).includes(cat.color)) {
      return 'لون تصنيف المهمة غير صالح';
    }
    if (!Number.isInteger(cat.weight) || (cat.weight as number) < 1 || (cat.weight as number) > 10) {
      return 'وزن تصنيف المهمة رقم صحيح بين 1 و10';
    }
    if (cat.departmentId !== undefined && cat.departmentId !== '' && (typeof cat.departmentId !== 'string' || !SAFE_ID.test(cat.departmentId))) {
      return 'معرّف القسم في تصنيف المهمة غير صالح';
    }
    if (cat.archived !== undefined && typeof cat.archived !== 'boolean') {
      return 'حالة أرشفة تصنيف المهمة غير صالحة';
    }
    const normalizedName = cat.name.trim().toLocaleLowerCase();
    if (ids.has(cat.id) || names.has(normalizedName)) return 'اسم تصنيف المهمة أو معرّفه مكرر';
    ids.add(cat.id);
    names.add(normalizedName);
  }
  return null;
}

export function taskTemplatesError(value: unknown): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length > MAX_TASK_TEMPLATES) {
    return `الحد الأقصى لقوالب المهام ${MAX_TASK_TEMPLATES}`;
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return 'قالب المهمة غير صالح';
    const tpl = item as Partial<TaskTemplateDef>;
    if (typeof tpl.id !== 'string' || !SAFE_ID.test(tpl.id)) return 'معرّف قالب المهمة غير صالح';
    if (typeof tpl.name !== 'string' || !tpl.name.trim() || tpl.name.length > 80) {
      return 'اسم قالب المهمة مطلوب وبحد أقصى 80 حرفاً';
    }
    if (typeof tpl.title !== 'string' || !tpl.title.trim() || tpl.title.length > 200) {
      return 'العنوان الافتراضي لقالب المهمة مطلوب وبحد أقصى 200 حرف';
    }
    if (tpl.description !== undefined && (typeof tpl.description !== 'string' || tpl.description.length > 2000)) {
      return 'وصف قالب المهمة بحد أقصى 2000 حرف';
    }
    if (tpl.categoryId !== undefined && tpl.categoryId !== '' && (typeof tpl.categoryId !== 'string' || !SAFE_ID.test(tpl.categoryId))) {
      return 'تصنيف قالب المهمة غير صالح';
    }
    if (tpl.priority !== undefined && !TEMPLATE_PRIORITIES.includes(tpl.priority)) {
      return 'أولوية قالب المهمة غير صالحة';
    }
    if (tpl.dueHours !== undefined && (typeof tpl.dueHours !== 'number' || !Number.isFinite(tpl.dueHours) || tpl.dueHours <= 0 || tpl.dueHours > 8760)) {
      return 'مهلة قالب المهمة بالساعات يجب أن تكون بين 1 و8760';
    }
    if (tpl.recurrenceFrequency !== undefined && (typeof tpl.recurrenceFrequency !== 'string' || !Object.hasOwn(TASK_RECURRENCE_LABELS, tpl.recurrenceFrequency))) {
      return 'تكرار قالب المهمة غير صالح';
    }
    if (tpl.checklist !== undefined) {
      if (!Array.isArray(tpl.checklist) || tpl.checklist.length > MAX_TASK_CHECKLIST_ITEMS) {
        return `الحد الأقصى لبنود قائمة التحقق في القالب ${MAX_TASK_CHECKLIST_ITEMS}`;
      }
      if (tpl.checklist.some((line) => typeof line !== 'string' || !line.trim() || line.length > 200)) {
        return 'كل بند في قائمة تحقق القالب مطلوب وبحد أقصى 200 حرف';
      }
    }
    if (tpl.departmentId !== undefined && tpl.departmentId !== '' && (typeof tpl.departmentId !== 'string' || !SAFE_ID.test(tpl.departmentId))) {
      return 'معرّف القسم في قالب المهمة غير صالح';
    }
    const normalizedName = tpl.name.trim().toLocaleLowerCase();
    if (ids.has(tpl.id) || names.has(normalizedName)) return 'اسم قالب المهمة أو معرّفه مكرر';
    ids.add(tpl.id);
    names.add(normalizedName);
  }
  return null;
}

export function taskCustomFieldsError(value: unknown): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length > MAX_TASK_CUSTOM_FIELDS) {
    return `الحد الأقصى للحقول المخصصة ${MAX_TASK_CUSTOM_FIELDS}`;
  }
  const ids = new Set<string>();
  const labels = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return 'تعريف الحقل المخصص غير صالح';
    const field = item as Partial<TaskCustomFieldDef>;
    if (typeof field.id !== 'string' || !SAFE_ID.test(field.id)) return 'معرّف الحقل المخصص غير صالح';
    if (typeof field.label !== 'string' || !field.label.trim() || field.label.length > 80) {
      return 'اسم الحقل المخصص مطلوب وبحد أقصى 80 حرفاً';
    }
    if (typeof field.kind !== 'string' || !(TASK_CUSTOM_FIELD_KINDS as readonly string[]).includes(field.kind)) {
      return 'نوع الحقل المخصص غير صالح';
    }
    if (field.kind === 'select' || field.kind === 'multiSelect') {
      if (!Array.isArray(field.options) || field.options.length < 1 || field.options.length > 30) {
        return 'حقل القائمة المنسدلة يتطلب خياراً واحداً على الأقل وبحد أقصى 30 خياراً';
      }
      if (new Set(field.options).size !== field.options.length || field.options.some((opt) => typeof opt !== 'string' || !opt.trim() || opt.length > 80)) {
        return 'خيارات القائمة المنسدلة يجب أن تكون نصوصاً غير فارغة حتى 80 حرفاً';
      }
    } else if (field.options !== undefined) {
      if (!Array.isArray(field.options) || field.options.length > 30 || field.options.some((opt) => typeof opt !== 'string' || opt.length > 80)) {
        return 'خيارات الحقل المخصص غير صالحة';
      }
    }
    if (field.requiredOnCreate !== undefined && typeof field.requiredOnCreate !== 'boolean') {
      return 'خيار الإلزام عند الإنشاء غير صالح';
    }
    if (field.requiredOnComplete !== undefined && typeof field.requiredOnComplete !== 'boolean') {
      return 'خيار الإلزام عند الإكمال غير صالح';
    }
    if (field.categoryIds !== undefined) {
      if (!Array.isArray(field.categoryIds) || field.categoryIds.length > MAX_TASK_CATEGORIES ||
          field.categoryIds.some((id) => typeof id !== 'string' || !SAFE_ID.test(id))) {
        return 'تصنيفات الحقل المخصص غير صالحة';
      }
    }
    const normalizedLabel = field.label.trim().toLocaleLowerCase();
    if (ids.has(field.id) || labels.has(normalizedLabel)) return 'اسم الحقل المخصص أو معرّفه مكرر';
    ids.add(field.id);
    labels.add(normalizedLabel);
  }
  return null;
}

export function customCardKindsError(value: unknown): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length > MAX_CUSTOM_CARD_KINDS) {
    return `الحد الأقصى لأنواع المواد المخصصة ${MAX_CUSTOM_CARD_KINDS}`;
  }
  const ids = new Set<string>();
  const names = new Set<string>(CARD_KINDS.map(kind => kind.name));
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return 'نوع المادة المخصص غير صالح';
    const kind = item as Partial<CustomCardKindDef>;
    if (typeof kind.id !== 'string' || !SAFE_ID.test(kind.id) || kind.id === 'ALL' || CARD_KINDS.some(k => k.id === kind.id)) {
      return 'معرّف نوع المادة المخصص غير صالح أو محجوز';
    }
    if (typeof kind.name !== 'string' || !kind.name.trim() || kind.name.length > 60) {
      return 'اسم نوع المادة المخصص مطلوب وبحد أقصى 60 حرفاً';
    }
    if (kind.track !== undefined && !(WORKFLOW_TRACKS as readonly string[]).includes(kind.track)) {
      return 'مسار نوع المادة المخصص غير صالح';
    }
    if (kind.archived !== undefined && typeof kind.archived !== 'boolean') return 'حالة أرشفة نوع المادة غير صالحة';
    const normalizedName = kind.name.trim().toLocaleLowerCase();
    if (ids.has(kind.id) || names.has(normalizedName)) return 'اسم نوع المادة المخصص أو معرّفه مكرر';
    ids.add(kind.id);
    names.add(normalizedName);
  }
  return null;
}

export function taskChecklistError(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length > MAX_TASK_CHECKLIST_ITEMS) {
    return `الحد الأقصى ${MAX_TASK_CHECKLIST_ITEMS} بنداً في قائمة التحقق`;
  }
  const ids = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return 'بند قائمة التحقق غير صالح';
    const entry = item as Partial<TaskChecklistItem>;
    if (typeof entry.id !== 'string' || !ITEM_ID.test(entry.id) || ids.has(entry.id)) {
      return 'معرّف بند قائمة التحقق غير صالح أو مكرر';
    }
    if (typeof entry.text !== 'string' || !entry.text.trim() || entry.text.length > 200) {
      return 'نص بند قائمة التحقق مطلوب وبحد أقصى 200 حرف';
    }
    if (typeof entry.done !== 'boolean') return 'حالة بند قائمة التحقق غير صالحة';
    ids.add(entry.id);
  }
  return null;
}

export function applicableCustomFields(
  defs: readonly TaskCustomFieldDef[],
  categoryId?: string,
): TaskCustomFieldDef[] {
  return defs.filter(
    (def) => !def.categoryIds?.length || (!!categoryId && def.categoryIds.includes(categoryId)),
  );
}

function validTaskFieldDate(kind: 'date' | 'time' | 'dateTime', value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (kind === 'time') return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  const [day, time] = value.split('T');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
    new Date(day).toISOString().slice(0, 10) !== day) return false;
  return kind === 'date' ? value === day : value === day + 'T' + time && validTaskFieldDate('time', time);
}

export function customFieldsValueError(
  defs: readonly TaskCustomFieldDef[],
  values: unknown,
  phase: 'create' | 'complete' | 'update',
  categoryId?: string,
): string | null {
  if (values !== undefined && values !== null && (typeof values !== 'object' || Array.isArray(values))) {
    return 'قيم الحقول المخصصة غير صالحة';
  }
  const record = (values && typeof values === 'object' && !Array.isArray(values)
    ? values
    : {}) as Record<string, unknown>;
  const entries = Object.entries(record);
  if (entries.length > 50) return 'عدد قيم الحقول المخصصة يتجاوز الحد المسموح';
  for (const [, raw] of entries) {
    if (Array.isArray(raw)) {
      if (raw.length > 30 || new Set(raw).size !== raw.length ||
        raw.some(item => typeof item !== 'string' || !item.trim() || item.length > 80)) return 'خيارات الحقل المخصص غير صالحة';
      continue;
    }
    if (raw !== undefined && raw !== null && typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') {
      return 'قيمة أحد الحقول المخصصة غير صالحة';
    }
    if (typeof raw === 'string' && raw.length > 4000) return 'قيمة أحد الحقول المخصصة أطول من المسموح';
    if (typeof raw === 'number' && !Number.isFinite(raw)) return 'القيمة الرقمية للحقل المخصص غير صالحة';
  }

  for (const def of applicableCustomFields(defs, categoryId)) {
    const raw = record[def.id];
    const hasValue =
      raw !== undefined &&
      raw !== null &&
      (typeof raw === 'string' ? raw.trim().length > 0 : !Array.isArray(raw) || raw.length > 0);

    if (hasValue) {
      if (def.kind === 'longText' && typeof raw !== 'string') return `قيمة الحقل «${def.label}» يجب أن تكون نصاً`;
      if (def.kind === 'multiSelect' && (!Array.isArray(raw) || raw.some(item => !def.options?.includes(item)))) {
        return `قيمة الحقل «${def.label}» ليست ضمن الخيارات المتاحة`;
      }
      if ((def.kind === 'date' || def.kind === 'time' || def.kind === 'dateTime') && !validTaskFieldDate(def.kind, raw)) {
        return `أدخل تاريخاً أو وقتاً صالحاً في الحقل «${def.label}»`;
      }
      if (def.kind === 'text' && (typeof raw !== 'string' || raw.length > 1000)) {
        return `قيمة الحقل «${def.label}» يجب أن تكون نصاً بحد أقصى 1000 حرف`;
      }
      if (def.kind === 'number' && (typeof raw !== 'number' || !Number.isFinite(raw))) {
        return `قيمة الحقل «${def.label}» يجب أن تكون رقماً صالحاً`;
      }
      if (def.kind === 'url' && (typeof raw !== 'string' || raw.length > 2000 || !HTTP_URL.test(raw.trim()))) {
        return `قيمة الحقل «${def.label}» يجب أن تكون رابطاً يبدأ بـ http أو https`;
      }
      if (def.kind === 'select' && (typeof raw !== 'string' || !def.options?.includes(raw))) {
        return `قيمة الحقل «${def.label}» ليست ضمن الخيارات المتاحة`;
      }
      if (def.kind === 'checkbox' && typeof raw !== 'boolean') {
        return `قيمة الحقل «${def.label}» غير صالحة`;
      }
    }

    const required = phase === 'create' ? def.requiredOnCreate === true : phase === 'complete' ? def.requiredOnComplete === true : false;
    if (required) {
      const satisfied =
        def.kind === 'checkbox'
          ? raw === true
          : def.kind === 'number'
            ? typeof raw === 'number' && Number.isFinite(raw)
            : def.kind === 'multiSelect' ? Array.isArray(raw) && raw.length > 0 : typeof raw === 'string' && raw.trim().length > 0;
      if (!satisfied) {
        return phase === 'create'
          ? `الحقل «${def.label}» مطلوب عند إنشاء المهمة`
          : `الحقل «${def.label}» مطلوب قبل إكمال المهمة`;
      }
    }
  }
  return null;
}
