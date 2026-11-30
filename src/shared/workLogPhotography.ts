import type { WorkLogField, WorkLogTemplate } from './workLogTemplates';

export const PHOTOGRAPHY_SHIFT_OPTIONS = ['صباحية', 'مسائية', 'ليلية'];
export const PHOTOGRAPHY_TYPES = [
  'تقرير', 'تغطية ميدانية', 'مقابلة', 'مؤتمر', 'بث مباشر', 'تصوير استديو', 'برنامج تلفزيوني',
  'أرشيف', 'لقطات مساندة', 'منصات اجتماعية', 'برومو', 'صور ثابتة', 'فحص معدات', 'أخرى',
];
export const PHOTOGRAPHY_SHOOTING_STATUS = ['مكتمل', 'مكتمل جزئيًا', 'قيد التنفيذ', 'تعذّر الإنجاز'];
export const PHOTOGRAPHY_DELIVERY_STATUS = ['لم تُسلّم', 'سُلّمت جزئيًا', 'سُلّمت'];

export function photographyWorkLogTemplate(): WorkLogTemplate {
  const fields: WorkLogField[] = [
    { id: 'shift', label: 'المناوبة', kind: 'choice', options: PHOTOGRAPHY_SHIFT_OPTIONS, required: true, section: 'بيانات المناوبة' },
    { id: 'crew', label: 'فريق التصوير', kind: 'referenceList', referenceKind: 'employee', section: 'بيانات المناوبة' },
    { id: 'type', label: 'نوع التصوير', kind: 'choice', options: PHOTOGRAPHY_TYPES, required: true, section: 'بيانات المهمة' },
    { id: 'subject', label: 'عنوان المهمة', kind: 'text', required: true, section: 'بيانات المهمة' },
    { id: 'requester', label: 'الجهة الطالبة', kind: 'text', section: 'بيانات المهمة' },
    { id: 'linkedDepartment', label: 'القسم المرتبط', kind: 'reference', referenceKind: 'department', section: 'بيانات المهمة' },
    { id: 'reporterEditor', label: 'المراسل أو المحرر', kind: 'text', section: 'بيانات المهمة' },
    { id: 'location', label: 'موقع التصوير', kind: 'text', section: 'بيانات المهمة' },
    { id: 'description', label: 'وصف المهمة', kind: 'longText', section: 'بيانات المهمة' },
    { id: 'priority', label: 'الأولوية', kind: 'choice', options: ['عادية', 'متوسطة', 'عالية', 'عاجلة'], section: 'بيانات المهمة' },
    { id: 'started', label: 'وقت بدء التصوير', kind: 'time', section: 'التصوير' },
    { id: 'finished', label: 'وقت انتهاء التصوير', kind: 'time', section: 'التصوير' },
    { id: 'duration', label: 'المدة الفعلية بالدقائق', kind: 'duration', durationFrom: 'started', durationTo: 'finished', section: 'التصوير' },
    { id: 'shootingStatus', label: 'حالة التصوير', kind: 'choice', options: PHOTOGRAPHY_SHOOTING_STATUS, required: true, section: 'التصوير' },
    { id: 'incompleteReason', label: 'سبب تعذر الإنجاز', kind: 'longText', required: true, section: 'التصوير',
      visibleWhen: { fieldId: 'shootingStatus', values: ['مكتمل جزئيًا', 'تعذّر الإنجاز'] } },
    { id: 'materialCount', label: 'عدد المواد', kind: 'number', min: 0, whole: true, section: 'المواد والتسليم' },
    { id: 'rawMinutes', label: 'مدة المواد الخام بالدقائق', kind: 'number', min: 0, section: 'المواد والتسليم' },
    { id: 'sizeMb', label: 'حجم المواد بالميغابايت', kind: 'number', min: 0, section: 'المواد والتسليم' },
    { id: 'materialPath', label: 'مسار المواد أو رابطها', kind: 'text', section: 'المواد والتسليم' },
    { id: 'uploadStatus', label: 'حالة رفع المواد', kind: 'choice', options: ['لم يبدأ', 'جارٍ الرفع', 'رُفعت جزئيًا', 'رُفعت', 'تعذر الرفع'], section: 'المواد والتسليم' },
    { id: 'deliveryStatus', label: 'حالة التسليم', kind: 'choice', options: PHOTOGRAPHY_DELIVERY_STATUS, section: 'المواد والتسليم' },
    { id: 'deliveryRecipient', label: 'مستلم المواد', kind: 'text', required: true, section: 'المواد والتسليم',
      visibleWhen: { fieldId: 'deliveryStatus', values: ['سُلّمت جزئيًا', 'سُلّمت'] } },
    { id: 'deliveredAt', label: 'تاريخ التسليم ووقته', kind: 'dateTime', required: true, section: 'المواد والتسليم',
      visibleWhen: { fieldId: 'deliveryStatus', values: ['سُلّمت جزئيًا', 'سُلّمت'] } },
    { id: 'evidence', label: 'مرفق الإنجاز', kind: 'attachment', section: 'المواد والتسليم' },
    { id: 'equipment', label: 'المعدات المستخدمة', kind: 'referenceList', referenceKind: 'resource', section: 'المعدات والملاحظات' },
    { id: 'equipmentState', label: 'حالة المعدات', kind: 'choice', options: ['سليمة', 'تحتاج صيانة', 'تعطلت'], section: 'المعدات والملاحظات' },
    { id: 'equipmentProblems', label: 'مشكلات المعدات', kind: 'longText', section: 'المعدات والملاحظات',
      visibleWhen: { fieldId: 'equipmentState', values: ['تحتاج صيانة', 'تعطلت'] } },
    { id: 'blockers', label: 'العوائق أثناء العمل', kind: 'longText', section: 'المعدات والملاحظات' },
    { id: 'employeeNotes', label: 'ملاحظات الموظف', kind: 'longText', section: 'المعدات والملاحظات' },
    { id: 'quality', label: 'تقييم الجودة', kind: 'choice', options: ['ممتازة', 'جيدة', 'تحتاج مراجعة'], managerOnly: true, section: 'مراجعة المشرف' },
    { id: 'managerNotes', label: 'ملاحظات المشرف', kind: 'longText', managerOnly: true, section: 'مراجعة المشرف' },
  ];
  return { id: 'starter-photography', title: 'سجل التصوير اليومي', profile: 'photography', reviewRequired: true, fields };
}
