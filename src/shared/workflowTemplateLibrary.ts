import type { CardKind } from './productionCards';
import type { TemplateScope } from './workflowPublication';
import type { TemplateStep, WorkflowTemplate } from './workflowTemplates';

function step(id: string, type: string, title: string, estimateMinutes: number, checklist: string[],
  after: string[] = []): TemplateStep {
  return { id, type, title, estimateMinutes, checklist, rule: { kind: 'ASK' }, complexity: 2,
    ...(after.length && { dependencies: after.map(stepId => ({ stepId, threshold: 'DONE' as const })) }) };
}

function starter(id: string, track: TemplateScope, kind: CardKind, name: string, description: string,
  steps: TemplateStep[], priority: WorkflowTemplate['priority'] = 'NORMAL'): WorkflowTemplate {
  return { id: 'wft-' + id, track, kind, name, description, steps, priority, builtIn: true };
}

export const ADDITIONAL_WORKFLOW_TEMPLATES = [
  starter('news-summary', 'news', 'BRIEF', 'إعداد موجز إخباري', 'تحرير الموجز وتدقيقه وتسليمه إلى الكنترول.', [
    step('edit', 'edit', 'صياغة الموجز', 30, ['تثبيت ترتيب العناوين', 'مطابقة الأسماء والمصادر']),
    step('review', 'approve', 'اعتماد الموجز', 10, ['تأكيد النسخة المعتمدة'], ['edit']),
    step('air', 'publish', 'تسليم الموجز للكنترول', 10, ['مطابقة النسخة في جسر الجرافيك'], ['review']),
  ]),
  starter('field-live', 'news', 'REPORT', 'تغطية ميدانية مباشرة', 'تجهيز التغطية والبث وتسليم المواد الأصلية للمتابعة.', [
    step('prep', 'prep', 'تنسيق الموقع والتصاريح', 30, ['تأكيد نقطة البث والمراسل']),
    { ...step('shoot', 'gather', 'تصوير التغطية الميدانية', 90, ['اختبار مسار الاتصال والبديل', 'توثيق وقت البث'], ['prep']), receiptMinutes: 20 },
    step('deliver', 'quality', 'استلام المواد والتحقق منها', 20, ['فتح الملفات وتوثيق مسار التخزين'], ['shoot']),
    step('review', 'approve', 'اعتماد إنجاز التغطية', 10, ['مراجعة بيانات الإنجاز والتسليم'], ['deliver']),
  ], 'URGENT'),
  starter('studio-recording', 'programmes', 'PROGRAM', 'تصوير برنامج في الاستديو', 'تنظيم الإعداد الفني والتصوير ثم تسليم التسجيل ومراجعته.', [
    step('camera', 'prep', 'تجهيز الكاميرات وخطة اللقطات', 25, ['تأكيد الزوايا وتوازن اللون']),
    step('audio', 'quality', 'فحص الصوت والإضاءة', 20, ['مراجعة المستويات وتسجيل عينة']),
    step('record', 'gather', 'تصوير الحلقة', 60, ['مطابقة اللقطات مع خطة الإخراج'], ['camera', 'audio']),
    step('deliver', 'montage', 'استلام التسجيل وتجهيز نسخة المراجعة', 40, ['توثيق مسار المواد والنسخ'], ['record']),
    step('review', 'approve', 'اعتماد نسخة الحلقة', 20, ['تسجيل قرار الاعتماد'], ['deliver']),
  ]),
  starter('digital-package', 'news', 'OTHER', 'حزمة النشر الرقمي', 'اشتقاق النص والوسائط للمنصات الرقمية ضمن دورة اعتماد واحدة.', [
    step('copy', 'edit', 'تجهيز النصوص للمنصات', 30, ['مراجعة الوصف والعناوين']),
    step('media', 'graphics', 'تجهيز الوسائط والمقاسات', 45, ['التحقق من الحقوق والمقاسات']),
    step('review', 'approve', 'اعتماد الحزمة', 15, ['اعتماد النص والوسائط معًا'], ['copy', 'media']),
    step('publish', 'publish', 'تسليم الحزمة للنشر', 15, ['توثيق المنصات والنسخة المسلّمة'], ['review']),
  ]),
  starter('post-production', 'programmes', 'PROGRAM', 'المونتاج ومراجعة النسخة النهائية', 'ضبط المادة المسجلة وإخراج نسخة مستوفية المواصفات.', [
    step('source', 'prep', 'استلام الخام وفحص الملفات', 20, ['مطابقة الأصل وبيانات الحقوق']),
    step('edit', 'montage', 'المونتاج وضبط اللون والصوت', 90, ['تصدير نسخة المراجعة'], ['source']),
    step('quality', 'quality', 'فحص الجودة والمواصفات', 25, ['مطابقة المدة والصوت والتسميات'], ['edit']),
    step('review', 'approve', 'اعتماد النسخة النهائية', 10, ['توثيق موقع الملف النهائي'], ['quality']),
  ]),
  starter('studio-readiness', 'operations', 'OPERATIONS', 'الجاهزية الفنية قبل البث', 'فحص مستقل لمسارات الكنترول والاستديو ثم اعتماد الجاهزية.', [
    step('network', 'prep', 'فحص الاتصال والتسجيل الاحتياطي', 20, ['توثيق اختبار الاتصال']),
    step('studio', 'quality', 'اختبار الاستديو والملقن والصوت', 25, ['تشغيل تجربة قصيرة']),
    step('approve', 'approve', 'اعتماد الجاهزية أو تصعيد العطل', 10, ['تسجيل نتيجة الفحص'], ['network', 'studio']),
  ]),
  starter('archive', 'operations', 'OPERATIONS', 'تسليم مادة للأرشيف', 'التحقق من النسخ والحقوق ثم فحص إمكانية الاسترجاع.', [
    step('intake', 'prep', 'استلام المادة والأذونات', 20, ['تأكيد المصدر والترخيص']),
    step('catalog', 'edit', 'توصيف المادة وتحديد مسار الأرشيف', 30, ['إضافة الكلمات المفتاحية وبيانات النسخة'], ['intake']),
    step('verify', 'quality', 'التحقق من سلامة الاسترجاع', 15, ['فتح النسخة المؤرشفة وتسجيل النتيجة'], ['catalog']),
  ]),
  starter('shift-handover', 'operations', 'OPERATIONS', 'تسليم المناوبة التشغيلية', 'إحاطة الفريق التالي بالحالة التشغيلية وما بقي قيد المتابعة.', [
    step('report', 'monitor', 'توثيق الحالة والعوائق', 20, ['حصر الأعطال والأعمال العالقة']),
    { ...step('receive', 'quality', 'مراجعة التسليم من المناوبة التالية', 15, ['تأكيد الاستلام وتوزيع المتابعات'], ['report']), receiptMinutes: 30 },
  ]),
];
