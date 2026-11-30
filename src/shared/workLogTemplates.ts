export type WorkLogFieldKind = 'text' | 'longText' | 'number' | 'date' | 'choice' | 'multiChoice' | 'checkbox' | 'attachment' | 'tags' | 'reference';

export const WORK_LOG_REFERENCE_KINDS = [
  'task', 'news', 'episode', 'bulletin', 'media', 'productionCard', 'departmentRequest', 'program', 'guest',
] as const;
export type WorkLogReferenceKind = (typeof WORK_LOG_REFERENCE_KINDS)[number];
export const WORK_LOG_REFERENCE_LABELS: Record<WorkLogReferenceKind, string> = {
  task: 'مهمة', news: 'خبر', episode: 'حلقة', bulletin: 'نشرة', media: 'مادة وسائط',
  productionCard: 'بطاقة إنتاج', departmentRequest: 'طلب قسم', program: 'برنامج', guest: 'ضيف',
};

export interface WorkLogField {
  id: string;
  label: string;
  kind: WorkLogFieldKind;
  required?: boolean;
  options?: string[];
  referenceKind?: WorkLogReferenceKind;
}

export interface WorkLogTemplate {
  id: string;
  title: string;
  reviewRequired: boolean;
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
  general: ['إنجاز عمل', 'موضوع العمل', 'المدة بالدقائق'],
} as const;

export type WorkLogStarterFamily = keyof typeof starters;

export function workLogStarter(departmentId: string, family?: WorkLogStarterFamily): WorkLogTemplate {
  const candidate = family ?? departmentId;
  const key = Object.hasOwn(starters, candidate) ? candidate as WorkLogStarterFamily : 'general';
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
    ],
  };
}

export function isWorkLogStarterFamily(value: unknown): value is WorkLogStarterFamily {
  return typeof value === 'string' && Object.hasOwn(starters, value);
}

export function departmentWorkLogStarter(department: { id: string; workLogType?: WorkLogStarterFamily }): WorkLogTemplate {
  return workLogStarter(department.id, department.workLogType);
}
