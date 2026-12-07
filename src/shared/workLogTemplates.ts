import type { WorkLogFocusDates } from './workLogFocus';
import { photographyWorkLogTemplate } from './workLogPhotography';

export type WorkLogFieldKind = 'text' | 'longText' | 'number' | 'date' | 'choice' | 'multiChoice' | 'checkbox' | 'attachment' | 'tags' | 'reference' | 'referenceList' | 'time' | 'dateTime' | 'duration';

export const WORK_LOG_REFERENCE_KINDS = [
  'task', 'news', 'episode', 'bulletin', 'bulletinStory', 'media', 'productionCard', 'departmentRequest', 'program', 'guest', 'employee', 'resource', 'department', 'station', 'workFocus',
] as const;
export const WORK_LOG_NO_REFERENCE = '@none';
export const WORK_LOG_NO_REFERENCE_LABEL = 'بدون';
export type WorkLogReferenceKind = (typeof WORK_LOG_REFERENCE_KINDS)[number];
export const WORK_LOG_REFERENCE_LABELS: Record<WorkLogReferenceKind, string> = {
  task: 'مهمة', news: 'خبر', episode: 'حلقة', bulletin: 'نشرة', bulletinStory: 'قصة نشرة', media: 'مادة وسائط',
  productionCard: 'بطاقة إنتاج', departmentRequest: 'طلب قسم', program: 'برنامج', guest: 'ضيف', employee: 'موظف', resource: 'مورد أو معدّة', department: 'قسم', station: 'محطة أو نقطة', workFocus: 'محدد',
};

export interface WorkLogField {
  id: string;
  label: string;
  kind: WorkLogFieldKind;
  required?: boolean;
  options?: string[];
  referenceKind?: WorkLogReferenceKind;
  allowNoReference?: boolean;
  referenceScope?: 'sameStation' | 'visibleStations';
  referenceDepartmentIds?: string[];
  referenceEmployeeIds?: string[];
  referenceDepartmentField?: string;
  section?: string;
  visibleWhen?: { fieldId: string; values: string[] };
  managerOnly?: boolean;
  durationFrom?: string;
  durationTo?: string;
  min?: number;
  whole?: boolean;
}

export function isWorkLogTitleField(field: WorkLogField | undefined): field is WorkLogField {
  return !!field && !field.managerOnly && ['text', 'choice', 'reference'].includes(field.kind);
}

export interface OfflineWorkLogReferenceRow {
  id: string;
  label: string;
  trail?: string;
  departmentId?: string;
  focusDates?: WorkLogFocusDates;
  focusCategory?: { id: string; name: string };
}

export interface OfflineWorkLogReferences {
  fields: Record<string, Record<string, number>>;
  lists: OfflineWorkLogReferenceRow[][];
}
export const WORK_LOG_OFFLINE_REFERENCE_LIMIT = 300;

export interface WorkLogTemplate {
  id: string;
  title: string;
  reviewRequired: boolean;
  titleFieldId?: string;
  profile?: 'photography';
  fields: WorkLogField[];
}

export interface WorkLogConfig {
  departmentId: string;
  graceDays: number;
  requireApproval?: boolean;
  templates: WorkLogTemplate[];
  fieldPresets?: WorkLogField[];
}

const starters = {
  newsroom: ['تحرير مادة', 'عنوان المادة', 'عدد المواد'],
  production: ['إعداد حلقة أو فقرة', 'البرنامج أو الحلقة', 'عدد الفقرات'],
  montage: ['مونتاج مادة', 'اسم المادة', 'مدة المادة بالدقائق'],
  graphics: ['إنتاج عنصر بصري', 'اسم التصميم', 'عدد العناصر'],
  direction: ['إخراج بث أو تسجيل', 'اسم البث أو التسجيل', 'المدة بالدقائق'],
  control: ['تشغيل غرفة التحكم', 'جلسة التشغيل', 'مدة التشغيل بالدقائق'],
  studio: ['تجهيز الاستديو', 'الاستديو أو الجلسة', 'عدد الجلسات'],
  presenters: ['تقديم نشرة أو برنامج', 'النشرة أو البرنامج', 'مدة التقديم بالدقائق'],
  field: ['تغطية ميدانية', 'الموقع أو الحدث', 'عدد المواد المسلّمة'],
  audio: ['تجهيز أو معالجة الصوت', 'المادة أو الجلسة', 'عدد المسارات'],
  lighting: ['تجهيز الإضاءة', 'الاستديو أو الموقع', 'عدد الجلسات'],
  archive: ['أرشفة مواد', 'المجموعة أو المرجع', 'عدد المواد المؤرشفة'],
  monitoring: ['رصد ومتابعة', 'المصدر أو الموضوع', 'عدد النتائج'],
  quality: ['مراجعة الجودة', 'المادة أو العملية', 'عدد العناصر المراجعة'],
  reports: ['إعداد تقرير', 'موضوع التقرير', 'عدد السجلات المراجعة'],
  administration: ['توثيق عمل إداري', 'موضوع المعاملة', 'عدد المعاملات'],
  general: ['إنجاز عمل', 'موضوع العمل', 'المدة بالدقائق'],
} as const;

export type WorkLogStarterFamily = keyof typeof starters | 'photography';
export const WORK_LOG_STARTER_FAMILIES: readonly WorkLogStarterFamily[] = [
  ...(Object.keys(starters) as (keyof typeof starters)[]), 'photography',
];

const familyFields: Partial<Record<WorkLogStarterFamily, WorkLogField[]>> = {
  newsroom: [{ id: 'newsItem', label: 'الخبر المرتبط', kind: 'reference', referenceKind: 'news' }],
  production: [{ id: 'program', label: 'البرنامج', kind: 'reference', referenceKind: 'program' }, { id: 'episode', label: 'الحلقة', kind: 'reference', referenceKind: 'episode' }],
  montage: [{ id: 'sourceMedia', label: 'المادة الأصلية', kind: 'reference', referenceKind: 'media' }, { id: 'editNotes', label: 'ملاحظات التسليم', kind: 'longText' }],
  graphics: [{ id: 'format', label: 'نوع العنصر', kind: 'choice', options: ['عنوان', 'شريط', 'خريطة', 'قالب', 'أخرى'] }],
  direction: [{ id: 'show', label: 'الحلقة المرتبطة', kind: 'reference', referenceKind: 'episode' }],
  control: [{ id: 'bulletin', label: 'النشرة المرتبطة', kind: 'reference', referenceKind: 'bulletin' }, { id: 'incident', label: 'العوائق الفنية', kind: 'longText' }],
  studio: [{ id: 'studio', label: 'الاستديو أو المورد', kind: 'reference', referenceKind: 'resource' }],
  presenters: [{ id: 'bulletin', label: 'النشرة', kind: 'reference', referenceKind: 'bulletin' }, { id: 'episode', label: 'الحلقة', kind: 'reference', referenceKind: 'episode' }],
  field: [{ id: 'location', label: 'موقع التغطية', kind: 'text' }, { id: 'reporter', label: 'المراسل أو المنسق', kind: 'text' }],
  audio: [{ id: 'audioNotes', label: 'ملاحظات المعالجة والصوت', kind: 'longText' }],
  lighting: [{ id: 'equipmentState', label: 'حالة المعدات', kind: 'choice', options: ['سليمة', 'تحتاج صيانة', 'تعطلت'] }],
  archive: [{ id: 'media', label: 'المادة المؤرشفة', kind: 'reference', referenceKind: 'media' }, { id: 'tags', label: 'وسوم الأرشفة', kind: 'tags' }],
  monitoring: [{ id: 'tags', label: 'وسوم الرصد', kind: 'tags' }, { id: 'newsItem', label: 'الخبر المرتبط', kind: 'reference', referenceKind: 'news' }],
  quality: [{ id: 'outcome', label: 'نتيجة الفحص', kind: 'choice', options: ['مطابق', 'يحتاج تعديلًا', 'تعذر الفحص'] }, { id: 'observations', label: 'ملاحظات الفحص', kind: 'longText' }],
  reports: [{ id: 'observations', label: 'أهم النتائج', kind: 'longText' }],
};

export function workLogStarter(departmentId: string, family?: WorkLogStarterFamily): WorkLogTemplate {
  const candidate = family ?? departmentId;
  if (candidate === 'photography') return photographyWorkLogTemplate();
  const key = Object.hasOwn(starters, candidate) ? candidate as keyof typeof starters : 'general';
  const [title, subjectLabel, quantityLabel] = starters[key];
  return {
    id: `starter-${key}`,
    title,
    reviewRequired: false,
    fields: [
      { id: 'subject', label: subjectLabel, kind: 'text', required: true },
      { id: 'result', label: 'ملخص الإنجاز', kind: 'text', required: true },
      { id: 'quantity', label: quantityLabel, kind: 'number' },
      { id: 'evidence', label: 'مرفق الإنجاز', kind: 'attachment' },
      ...(familyFields[key] ?? []),
      { id: 'linkedDepartment', label: 'القسم المرتبط', kind: 'reference', referenceKind: 'department' },
      { id: 'workStatus', label: 'حالة العمل', kind: 'choice', options: ['مكتمل', 'مكتمل جزئيًا', 'قيد التنفيذ', 'متوقف'] },
      { id: 'started', label: 'وقت البدء', kind: 'time' },
      { id: 'finished', label: 'وقت الانتهاء', kind: 'time' },
      { id: 'duration', label: 'المدة بالدقائق', kind: 'duration', durationFrom: 'started', durationTo: 'finished' },
    ],
  };
}

export function isWorkLogStarterFamily(value: unknown): value is WorkLogStarterFamily {
  return value === 'photography' || (typeof value === 'string' && Object.hasOwn(starters, value));
}

export function departmentWorkLogStarter(department: { id: string; workLogType?: WorkLogStarterFamily }): WorkLogTemplate {
  return workLogStarter(department.id, department.workLogType ?? (department.id === 'photography' ? 'general' : undefined));
}
