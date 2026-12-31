import { User, UserRole } from '../types/index';
import { findDepartmentId, type Department } from './departments';
import { AI_USAGE_EXPORT_PERMISSION, AI_USAGE_REPORT_PERMISSION } from './aiAdminUsageReport';

export type PermissionCategory =
  | 'NEWS'
  | 'PROGRAMS'
  | 'RUNDOWN'
  | 'GUESTS'
  | 'MEDIA'
  | 'TASKS'
  | 'ADMINISTRATION'
  | 'AUDIT'
  | 'USERS'
  | 'SYSTEM';

export interface PermissionDefinition {
  code: string;
  nameAr: string;
  nameEn: string;
  description: string;
  category: PermissionCategory;
  categoryNameAr: string;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
}

export interface RoleDefinition {
  id: string;
  roleCode: UserRole | string;
  nameAr: string;
  nameEn: string;
  description: string;
  color: string;
  badgeBg: string;
  badgeText: string;
  isSystemRole: boolean;
  permissions: string[];
  /** Screens the role opens (see shared/screens); absent = every screen its permissions allow. */
  screens?: string[];
}

export const PERMISSION_CATEGORIES: { key: PermissionCategory; labelAr: string; descriptionAr: string; icon: string }[] = [
  {
    key: 'NEWS',
    labelAr: 'غرفة الأخبار والتحرير الصحفي',
    descriptionAr: 'صياغة، مراجعة، تدقيق، اعتماد ونشر التقارير الإخبارية',
    icon: 'Newspaper',
  },
  {
    key: 'RUNDOWN',
    labelAr: 'الرانداون والبث الحي (On-Air)',
    descriptionAr: 'ترتيب فقرات النشرات، توقيتات البث المباشر، وتجاوز أقفال الهواء',
    icon: 'Radio',
  },
  {
    key: 'PROGRAMS',
    labelAr: 'البرامج التلفزيونية والحلقات',
    descriptionAr: 'تخطيط مواسم البرامج، إعداد الحلقات، والتقييم المهني',
    icon: 'Tv',
  },
  {
    key: 'GUESTS',
    labelAr: 'بنك الضيوف والاتصالات',
    descriptionAr: 'إدارة سجل الشخصيات، بيانات الاتصال السرية، وتنسيق المداخلات',
    icon: 'Users',
  },
  {
    key: 'MEDIA',
    labelAr: 'المكتبة والوسائط الرقمية',
    descriptionAr: 'رفع المواد المرئية، إدارة الأرشيف، وتحميل المواد الخام',
    icon: 'Image',
  },
  {
    key: 'TASKS',
    labelAr: 'المهام التحريرية والتواصل',
    descriptionAr: 'تكليف الصحفيين والمراسلين، متابعة الإنجاز، وإرسال نداءات الديسك',
    icon: 'CheckSquare',
  },
  { key: 'ADMINISTRATION', labelAr: 'الإدارة والتعاميم', descriptionAr: 'نشر التعاميم ومتابعة تأكيد الاطلاع', icon: 'Megaphone' },
  {
    key: 'AUDIT',
    labelAr: 'التقارير وسجل التدقيق والأمان',
    descriptionAr: 'الاطلاع على تقارير الأداء، سجل العمليات الحساسة، والاستعلامات',
    icon: 'ShieldCheck',
  },
  {
    key: 'USERS',
    labelAr: 'إدارة المستخدمين والأدوار',
    descriptionAr: 'إضافة وتعديل حسابات الطاقم، تعيين الصلاحيات، وإدارة الهيكل الوظيفي',
    icon: 'UserCog',
  },
  {
    key: 'SYSTEM',
    labelAr: 'إعدادات المحطة والتعافي الذاتي',
    descriptionAr: 'تهيئة البث، النسخ الاحتياطي، قاعدة بيانات SQLite، والتعافي 24/7',
    icon: 'Settings',
  },
];

// Action switches only. The work-log API separately evaluates the recorded
// department, station, delegated oversight and prohibition on self-review.
const workLogActions: PermissionDefinition[] = [
  { code: 'workLog.view', nameAr: 'عرض سجلات العمل ضمن الإشراف', nameEn: 'View supervised work logs',
    description: 'متابعة إنجازات الموظفين داخل نطاق الإشراف الحالي. يبقى السجل الشخصي متاحًا عند المنع.',
    category: 'TASKS', categoryNameAr: 'سجل العمل', riskLevel: 'MEDIUM' },
  { code: 'workLog.approve', nameAr: 'اعتماد الإنجازات', nameEn: 'Approve work logs',
    description: 'اعتماد إنجازات الآخرين المعلّقة داخل نطاق المتابعة.',
    category: 'TASKS', categoryNameAr: 'سجل العمل', riskLevel: 'HIGH' },
  { code: 'workLog.return', nameAr: 'إرجاع الإنجازات للتعديل', nameEn: 'Return work logs for changes',
    description: 'إعادة الإنجاز إلى الموظف مع توضيح سبب الإرجاع.',
    category: 'TASKS', categoryNameAr: 'سجل العمل', riskLevel: 'HIGH' },
  { code: 'workLog.correct', nameAr: 'تصحيح الإنجازات', nameEn: 'Correct work logs',
    description: 'تصحيح الإنجازات ونقلها بين الأقسام المسموح بها ضمن المحطة المسجّلة.',
    category: 'TASKS', categoryNameAr: 'سجل العمل', riskLevel: 'HIGH' },
  { code: 'workLog.export', nameAr: 'تصدير تقارير سجل العمل', nameEn: 'Export work log reports',
    description: 'تصدير إنجازات الموظفين في نطاق المتابعة فقط.',
    category: 'TASKS', categoryNameAr: 'سجل العمل', riskLevel: 'HIGH' },
];
const hrActions: PermissionDefinition[] = [
  { code: 'hr.view', nameAr: 'عرض مساحة الموارد البشرية', nameEn: 'View HR workspace', description: 'عرض معلومات الموارد البشرية ضمن المحطات المعيّنة فقط؛ لا يتيح اعتمادًا أو تعديلًا.', category: 'ADMINISTRATION', categoryNameAr: 'الموارد البشرية', riskLevel: 'MEDIUM' },
  { code: 'hr.policy_manage', nameAr: 'تهيئة سياسات الإجازات', nameEn: 'Manage HR leave policies', description: 'تحديد الأنواع والفترات والوحدات ومسار الاعتماد ضمن النطاق.', category: 'ADMINISTRATION', categoryNameAr: 'الموارد البشرية', riskLevel: 'HIGH' },
  { code: 'hr.attachments_view', nameAr: 'عرض مرفقات الموارد البشرية المحمية', nameEn: 'View protected HR attachments', description: 'تنزيل مرفق خاص لطلب إجازة ضمن النطاق؛ لا يتيح تصديرًا جماعيًا أو تعديل الملفات.', category: 'ADMINISTRATION', categoryNameAr: 'الموارد البشرية', riskLevel: 'HIGH' },
  { code: 'hr.balance_view', nameAr: 'عرض أرصدة الإجازات', nameEn: 'View leave balances', description: 'عرض سجل الرصيد ضمن نطاق الموارد البشرية؛ لا يسمح بالتعديل.', category: 'ADMINISTRATION', categoryNameAr: 'الموارد البشرية', riskLevel: 'HIGH' },
  { code: 'hr.balance_manage', nameAr: 'تعديل أرصدة الإجازات', nameEn: 'Manage leave balances', description: 'إضافة قيود افتتاحية وتسويات موثقة ضمن النطاق.', category: 'ADMINISTRATION', categoryNameAr: 'الموارد البشرية', riskLevel: 'HIGH' },
  { code: 'hr.approve', nameAr: 'اعتماد الموارد البشرية', nameEn: 'Approve HR requests', description: 'اتخاذ مرحلة اعتماد الموارد البشرية ضمن السياسة، وليس اعتماد المدير أو تعديل الجدول.', category: 'ADMINISTRATION', categoryNameAr: 'الموارد البشرية', riskLevel: 'HIGH' },
  { code: 'hr.profile_manage', nameAr: 'إدارة ملفات الموظفين', nameEn: 'Manage HR profiles', description: 'إدارة المعلومات المهنية المعتمدة ضمن نطاق الموارد البشرية؛ لا يغيّر الحساب أو الصلاحيات.', category: 'ADMINISTRATION', categoryNameAr: 'الموارد البشرية', riskLevel: 'HIGH' },
  { code: 'hr.reports_view', nameAr: 'عرض تقارير الموارد البشرية', nameEn: 'View HR reports', description: 'عرض مؤشرات الدوام والإجازات ضمن النطاق دون البيانات الخاصة.', category: 'ADMINISTRATION', categoryNameAr: 'الموارد البشرية', riskLevel: 'MEDIUM' },
  { code: 'hr.reports_export', nameAr: 'تصدير تقارير الموارد البشرية', nameEn: 'Export HR reports', description: 'تصدير المؤشرات المصرح بها دون أسباب الإجازات أو التفاصيل الخاصة.', category: 'ADMINISTRATION', categoryNameAr: 'الموارد البشرية', riskLevel: 'HIGH' },
];
const workLogActionCodes = new Set(workLogActions.map(p => p.code));
export const isWorkLogAccountAction = (code: string) => workLogActionCodes.has(code);

export const ALL_PERMISSIONS: PermissionDefinition[] = [
  ...hrActions,
  { code: 'announcements.publish', nameAr: 'نشر التعاميم والإعلانات', nameEn: 'Publish Announcements', description: 'نشر تعميم رسمي ومتابعة تأكيد الاطلاع على التعاميم المنشورة بواسطتك', category: 'ADMINISTRATION', categoryNameAr: 'الإدارة والتعاميم', riskLevel: 'HIGH' },
  { code: 'handover.view', nameAr: 'قراءة تسليم الوردية', nameEn: 'View Shift Handover', description: 'قراءة التسليم للقسم أو الوردية المعيّنة والاستلام الصريح', category: 'TASKS', categoryNameAr: 'المهام والتنسيق', riskLevel: 'LOW' },
  { code: 'handover.publish', nameAr: 'نشر تسليم الوردية', nameEn: 'Publish Shift Handover', description: 'كتابة ونشر تسليم الوردية ضمن القسم المسموح', category: 'TASKS', categoryNameAr: 'المهام والتنسيق', riskLevel: 'MEDIUM' },
  { code: 'handover.manage', nameAr: 'إدارة تسليم الورديات', nameEn: 'Manage Shift Handovers', description: 'الاطلاع عبر الأقسام وإنشاء التصحيحات والتذكير دون انتحال الاستلام', category: 'TASKS', categoryNameAr: 'المهام والتنسيق', riskLevel: 'HIGH' },
  // --- NEWS ---
  {
    code: 'news.monitor_manage',
    nameAr: 'إدارة مصادر غرفة المراقبة',
    nameEn: 'Manage Monitoring Room Sources',
    description: 'تعديل القنوات والخلاصات الافتراضية للمحطات المعيّنة للحساب',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'news.view',
    nameAr: 'عرض الأخبار والتقارير',
    nameEn: 'View News',
    description: 'إمكانية قراءة مسودات وتقارير غرفة الأخبار',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'LOW',
  },
  {
    code: 'news.create',
    nameAr: 'صياغة خبر أو تقرير جديد',
    nameEn: 'Create News',
    description: 'إنشاء مسودات إخبارية وتقارير ميدانية',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'LOW',
  },
  {
    code: 'news.edit_own',
    nameAr: 'تعديل الأخبار الخاصة',
    nameEn: 'Edit Own News',
    description: 'تعديل المسودات التي أنشأها المحرر نفسه',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'LOW',
  },
  {
    code: 'news.edit_any',
    nameAr: 'تعديل أي خبر في الغرفة',
    nameEn: 'Edit Any News',
    description: 'تعديل الأخبار والتقارير المنشأة من أي محرر بالديسك',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'news.review',
    nameAr: 'مراجعة وتدقيق لغوي',
    nameEn: 'Review & Copyedit',
    description: 'مراجعة المواد وإحالتها للتعديل أو المراجعة القانونية والتحريرية',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'news.approve',
    nameAr: 'اعتماد الأخبار للبث',
    nameEn: 'Approve News for Broadcast',
    description: 'الموافقة الرسمية على الخبر وتأهيله للنشر والبث',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'HIGH',
  },
  {
    code: 'news.publish',
    nameAr: 'نشر فوري للبث الرقمي والفضائي',
    nameEn: 'Publish News',
    description: 'نشر الأخبار على الهواء مباشرة والمنصات الرقمية',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'HIGH',
  },
  {
    code: 'cg.view',
    nameAr: 'عرض جسر الجرافيك',
    nameEn: 'View CG Bridge',
    description: 'قراءة العواجل والموجز والشريط',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'LOW',
  },
  {
    code: 'cg.edit',
    nameAr: 'تحرير محتوى الجرافيك',
    nameEn: 'Edit CG Content',
    description: 'تحرير محتوى العواجل والموجز والشريط ومراجعته',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'HIGH',
  },
  {
    code: 'cg.capture',
    nameAr: 'التقاط صورة من خرج البث',
    nameEn: 'Capture Broadcast Output',
    description: 'التقاط صورة من خرج بث المحطة عبر حساب مشغّل مرتبط ومخوّل في الجسر',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'cg.air',
    nameAr: 'تشغيل الجرافيك على الهواء',
    nameEn: 'Control CG Playout',
    description: 'إصدار أوامر العرض والنشر والجدولة عبر الجسر',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'CRITICAL',
  },
  {
    code: 'news.breaking_push',
    nameAr: 'إطلاق شريط الأخبار العاجلة',
    nameEn: 'Push Breaking News',
    description: 'بث خبر عاجل أحمر فوري على الشاشة والشريط السفلي',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'CRITICAL',
  },
  {
    code: 'news.breaking_request',
    nameAr: 'إرسال خبر عاجل للمراجعة',
    nameEn: 'Send Breaking for Review',
    description: 'إرسال تنبيه عاجل من الميدان أو الرصد إلى الديسك؛ قرار بثه يبقى لمن يملك إطلاق العاجل',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'LOW',
  },
  {
    code: 'news.delete',
    nameAr: 'حذف وأرشفة المواد الإخبارية',
    nameEn: 'Delete News',
    description: 'نقل المواد لسلة المهملات أو الحذف النهائي',
    category: 'NEWS',
    categoryNameAr: 'غرفة الأخبار',
    riskLevel: 'HIGH',
  },

  // --- RUNDOWN ---
  {
    code: 'rundown.view',
    nameAr: 'عرض الرانداون وجدول النشرة',
    nameEn: 'View Rundown',
    description: 'الاطلاع على فقرات النشرة والتسلسل الزمني',
    category: 'RUNDOWN',
    categoryNameAr: 'الرانداون والبث الحي',
    riskLevel: 'LOW',
  },
  {
    code: 'rundown.edit',
    nameAr: 'تعديل فقرات الرانداون',
    nameEn: 'Edit Rundown Segments',
    description: 'تعديل نصوص الفقرات والمواد المرتبطة بها',
    category: 'RUNDOWN',
    categoryNameAr: 'الرانداون والبث الحي',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'rundown.reorder',
    nameAr: 'إعادة ترتيب وتوقيت الفقرات',
    nameEn: 'Reorder & Retime Rundown',
    description: 'سحب وإفلات الفقرات وإعادة حساب التوقيت التراكمي',
    category: 'RUNDOWN',
    categoryNameAr: 'الرانداون والبث الحي',
    riskLevel: 'HIGH',
  },
  {
    code: 'rundown.lock_override',
    nameAr: 'تجاوز قفل البث الحي',
    nameEn: 'Override On-Air Lock',
    description: 'إجراء تعديلات طارئة على الرانداون أثناء البث المباشر المقفول',
    category: 'RUNDOWN',
    categoryNameAr: 'الرانداون والبث الحي',
    riskLevel: 'CRITICAL',
  },
  {
    code: 'rundown.presenter_teleprompter',
    nameAr: 'شاشة التلقين والمذيع',
    nameEn: 'Presenter Teleprompter Access',
    description: 'تشغيل شاشة القراءة الحية للمذيعين في الاستوديو',
    category: 'RUNDOWN',
    categoryNameAr: 'الرانداون والبث الحي',
    riskLevel: 'LOW',
  },

  // --- PROGRAMS ---
  {
    code: 'programs.view',
    nameAr: 'استعراض البرامج والحلقات',
    nameEn: 'View Programs & Episodes',
    description: 'الاطلاع على شاشات البرامج وجداول الإنتاج',
    category: 'PROGRAMS',
    categoryNameAr: 'البرامج التلفزيونية',
    riskLevel: 'LOW',
  },
  {
    code: 'programs.manage',
    nameAr: 'إنشاء وتعديل بطاقات البرامج',
    nameEn: 'Manage Programs',
    description: 'إضافة برامج جديدة، تحديد أوقات البث والاستوديو وفريق العمل',
    category: 'PROGRAMS',
    categoryNameAr: 'البرامج التلفزيونية',
    riskLevel: 'HIGH',
  },
  {
    code: 'episodes.create',
    nameAr: 'إنشاء حلقات جديدة',
    nameEn: 'Create Episodes',
    description: 'جدولة حلقات جديدة وتحديد مواضيعها وضيوفها',
    category: 'PROGRAMS',
    categoryNameAr: 'البرامج التلفزيونية',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'episodes.view',
    nameAr: 'عرض الحلقات والرانداون',
    nameEn: 'View Episodes',
    description: 'قراءة تفاصيل الحلقات وفقراتها ضمن الوحدات والمحطات المتاحة.',
    category: 'PROGRAMS',
    categoryNameAr: 'البرامج التلفزيونية والحلقات',
    riskLevel: 'LOW',
  },
  {
    code: 'episodes.edit',
    nameAr: 'تعديل ملف ومحتوى الحلقة',
    nameEn: 'Edit Episode Workspace',
    description: 'تحرير سيناريو الحلقة، الأسئلة، والفقرات الحوارية',
    category: 'PROGRAMS',
    categoryNameAr: 'البرامج التلفزيونية',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'episodes.delete',
    nameAr: 'حذف الحلقات',
    nameEn: 'Delete Episodes',
    description: 'نقل الحلقات إلى سلة المحذوفات واستعادتها (للمنتج ومدير البرامج، لا للمعد ولا للمخرج)',
    category: 'PROGRAMS',
    categoryNameAr: 'البرامج التلفزيونية',
    riskLevel: 'HIGH',
  },


  // --- GUESTS ---
  {
    code: 'guests.view',
    nameAr: 'عرض دليل الضيوف العام',
    nameEn: 'View Guests Directory',
    description: 'استعراض أسماء الضيوف وتخصصاتهم وسجل مشاركاتهم',
    category: 'GUESTS',
    categoryNameAr: 'بنك الضيوف',
    riskLevel: 'LOW',
  },
  {
    code: 'guests.manage',
    nameAr: 'إضافة وتعديل بيانات الضيوف',
    nameEn: 'Manage Guests',
    description: 'تسجيل ضيف جديد وتحديث صفته وتصنيفه المهني',
    category: 'GUESTS',
    categoryNameAr: 'بنك الضيوف',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'guests.confidential_contacts',
    nameAr: 'الاطلاع على أرقام الاتصال السرية',
    nameEn: 'View Confidential Contacts',
    description: 'إظهار أرقام الهواتف الخاصة ومراسلات الشخصيات الهامة',
    category: 'GUESTS',
    categoryNameAr: 'بنك الضيوف',
    riskLevel: 'HIGH',
  },

  // --- MEDIA ---
  {
    code: 'media.view',
    nameAr: 'استعراض مكتبة الوسائط',
    nameEn: 'View Media Assets',
    description: 'تصفح ملفات الفيديو والصور والمواد الأرشيفية',
    category: 'MEDIA',
    categoryNameAr: 'المكتبة والوسائط',
    riskLevel: 'LOW',
  },
  {
    code: 'media.upload',
    nameAr: 'رفع وإدراج وسائط جديدة',
    nameEn: 'Upload Media',
    description: 'إيداع مقاطع الفيديو والصور والتسجيلات في الخادم',
    category: 'MEDIA',
    categoryNameAr: 'المكتبة والوسائط',
    riskLevel: 'LOW',
  },
  {
    code: 'media.graphics_design',
    nameAr: 'تصميم قوالب الجرافيك',
    nameEn: 'Design Graphics Templates',
    description: 'إنشاء مسودات OGraf Studio وتحريرها ونسخ القوالب المعتمدة القابلة للتحرير ضمن النطاق المتاح. يتطلب استعراض الوسائط، ولا يمنح الاعتماد أو البث.',
    category: 'MEDIA',
    categoryNameAr: 'المكتبة والوسائط',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'media.graphics_approve',
    nameAr: 'اعتماد قوالب الجرافيك',
    nameEn: 'Approve Graphics Templates',
    description: 'اعتماد مراجعة مصدّقة لزميل ضمن نفس المحطة والقسم',
    category: 'MEDIA',
    categoryNameAr: 'المكتبة والوسائط',
    riskLevel: 'HIGH',
  },
  {
    code: 'media.delete',
    nameAr: 'حذف مواد من الأرشيف',
    nameEn: 'Delete Media',
    description: 'إزالة الملفات من السيرفر والمكتبة المركزية',
    category: 'MEDIA',
    categoryNameAr: 'المكتبة والوسائط',
    riskLevel: 'HIGH',
  },

  // --- TASKS ---
  {
    code: 'work.assigned_only',
    nameAr: 'عرض العمل المسند شخصيًا فقط',
    nameEn: 'Assigned Work Only',
    description: 'تقييد حساب الخدمات المساندة إلى المهام والتكليفات المسندة إليه بالاسم',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'LOW',
  },
  {
    code: 'tasks.view',
    nameAr: 'عرض المهام والتكليفات',
    nameEn: 'View Tasks',
    description: 'الاطلاع على لوحة المهام وجدول الإنجاز',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'LOW',
  },
  {
    code: 'workLog.manage',
    nameAr: 'إدارة سجل عمل القسم',
    nameEn: 'Manage Department Work Log',
    description: 'مراجعة وإنجازات القسم وإدارة نماذجه ضمن نطاق المحطة',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'MEDIUM',
  },
  ...workLogActions,
  { code:'projects.view',nameAr:'عرض مشاريع العمل',nameEn:'View work projects',description:'عرض مشاريع العضوية والإشراف فقط.',category:'TASKS',categoryNameAr:'مشاريع العمل',riskLevel:'LOW' },
  { code:'projects.manage',nameAr:'إدارة مشاريع العمل',nameEn:'Manage work projects',description:'إنشاء وتعديل وأرشفة المشاريع؛ لا يمنح صلاحيات للمصادر.',category:'TASKS',categoryNameAr:'مشاريع العمل',riskLevel:'MEDIUM' },
  // Unlike legacy account overrides, deletion requires an explicit role or account grant.
  { code: 'workLog.delete_duplicate', nameAr: 'حذف الإنجازات المكررة', nameEn: 'Delete duplicate work logs',
    description: 'حذف إنجاز مكرّر غير معتمد ضمن نطاق الإشراف بعد تحديد الأصل وتوثيق السبب في سجل التدقيق.',
    category: 'TASKS', categoryNameAr: 'سجل العمل', riskLevel: 'HIGH' },
  { code: 'workLog.view_trash', nameAr: 'عرض سلة إنجازات العمل', nameEn: 'View work log trash',
    description: 'عرض حذف الإنجازات العادي والمكرر ضمن النطاق الحالي؛ لا يمنح الحذف.', category: 'TASKS', categoryNameAr: 'سجل العمل', riskLevel: 'HIGH' },
  { code: 'workLog.restore_trash', nameAr: 'استعادة إنجازات العمل', nameEn: 'Restore work logs',
    description: 'استعادة سجل مثبت غير معتمد مع تحقق النطاق والنسخة ومنع الازدواج.', category: 'TASKS', categoryNameAr: 'سجل العمل', riskLevel: 'HIGH' },
  { code: 'workLog.view_duplicate_trash', nameAr: 'عرض سلة الإنجازات المكررة', nameEn: 'View duplicate work log trash',
    description: 'عرض المحذوفات المثبتة في نطاق إشرافك الحالي فقط.', category: 'TASKS', categoryNameAr: 'سجل العمل', riskLevel: 'HIGH' },
  { code: 'workLog.restore_duplicate', nameAr: 'استعادة الإنجازات المكررة', nameEn: 'Restore duplicate work logs',
    description: 'استعادة الإنجاز المحذوف مع التحقق من النسخة والتعارض وتوثيق السبب.', category: 'TASKS', categoryNameAr: 'سجل العمل', riskLevel: 'HIGH' },
  {
    code: 'workLog.view_child_approved',
    nameAr: 'عرض إنجازات الأقسام الفرعية المباشرة',
    nameEn: 'View Direct Child Department Achievements',
    description: 'رئيس القسم المباشر يعرض الإنجازات المعتمدة للأقسام التابعة في محطته فقط',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'workLog.approve_child',
    nameAr: 'اعتماد إنجازات الأقسام الفرعية المباشرة',
    nameEn: 'Approve Direct Child Department Achievements',
    description: 'يتيح الاعتماد المعلل لرئيس القسم المباشر عند منحه صلاحية العرض أيضا؛ لا يتيح الإرجاع أو التعديل',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'HIGH',
  },
  {
    code: 'workLog.edit_child',
    nameAr: 'تعديل إنجازات الأقسام الفرعية المباشرة',
    nameEn: 'Edit Direct Child Department Achievements',
    description: 'تعديل حقول النص المسموح بها بسبب موثّق ضمن نطاق القسم والمحطة، دون اعتماد أو نقل',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'HIGH',
  },
  {
    code: 'workLog.return_child',
    nameAr: 'إرجاع إنجازات الأقسام الفرعية المباشرة',
    nameEn: 'Return Direct Child Department Achievements',
    description: 'إرجاع الإنجاز المعلّق إلى صاحبه بسبب موثّق دون تعديل الحقول أو اعتمادها',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'HIGH',
  },
  {
    code: 'tasks.manage_automation',
    nameAr: 'إدارة أتمتة المهام',
    nameEn: 'Manage Task Automation',
    description: 'اعتماد إصدار من قاعدة تنبيهات المهام ومتابعة تنفيذها ضمن نطاق المحطة أو القسم',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'HIGH',
  },
  {
    code: 'tasks.create_assign',
    nameAr: 'إنشاء وتعيين مهام للآخرين',
    nameEn: 'Create & Assign Tasks',
    description: 'تكليف الصحفيين والمراسلين وتحديد المواعيد النهائية',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'requests.create',
    nameAr: 'إرسال طلبات للأقسام',
    nameEn: 'Send Department Requests',
    description: 'طلب مونتاج أو جرافيك أو تجهيز استديو أو غيرها من الأقسام الأخرى',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'LOW',
  },
  {
    code: 'requests.view',
    nameAr: 'عرض طلبات الأقسام',
    nameEn: 'View Department Requests',
    description: 'عرض الطلبات التي تتيحها عضوية القسم والمحطة أو علاقة الحساب بالطلب.',
    category: 'TASKS',
    categoryNameAr: 'المهام والتواصل',
    riskLevel: 'LOW',
  },
  {
    code: 'requests.manage',
    nameAr: 'إدارة طلبات كل الأقسام',
    nameEn: 'Manage All Department Requests',
    description: 'متابعة وإسناد وإغلاق طلبات أي قسم',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'onair.control',
    nameAr: 'تشغيل وضع الهواء وإرسال تنبيهات البث',
    nameEn: 'Run On-Air Mode',
    description: 'بدء البث ونقل الفقرات وإنهاؤه وإرسال التنبيهات للأقسام (للمخرج والكنترول تلقائياً)',
    category: 'RUNDOWN',
    categoryNameAr: 'الرانداون والبث الحي',
    riskLevel: 'HIGH',
  },
  {
    code: 'onair.delete_records',
    nameAr: 'حذف سجلات الهواء والتنبيهات',
    nameEn: 'Delete On-Air Records and Cues',
    description: 'حذف سجلات جلسات الهواء وتنبيهاتها. حذف جلسة الهواء يتطلب أيضًا صلاحية التحكم بوضع الهواء.',
    category: 'RUNDOWN',
    categoryNameAr: 'الرانداون والبث الحي',
    riskLevel: 'HIGH',
  },
  {
    code: 'bulletins.view',
    nameAr: 'عرض النشرات وقصصها',
    nameEn: 'View Bulletins',
    description: 'قراءة النشرات والقصص دون صلاحيات التحرير والاعتماد.',
    category: 'RUNDOWN',
    categoryNameAr: 'الرانداون والبث الحي',
    riskLevel: 'LOW',
  },
  {
    code: 'bulletins.edit',
    nameAr: 'كتابة قصص النشرات',
    nameEn: 'Write Bulletin Stories',
    description: 'إضافة قصص للنشرات الإخبارية وكتابة نصوص المذيع وإرفاق اللقطات والشارات',
    category: 'RUNDOWN',
    categoryNameAr: 'الرانداون والبث الحي',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'bulletins.approve',
    nameAr: 'اعتماد قصص كل النشرات',
    nameEn: 'Approve Bulletin Stories',
    description: 'اعتماد قصص أي نشرة للهواء (محرر النشرة المسؤول يعتمد قصص نشرته تلقائياً)',
    category: 'RUNDOWN',
    categoryNameAr: 'الرانداون والبث الحي',
    riskLevel: 'HIGH',
  },
  {
    code: 'bulletins.import_excel',
    nameAr: 'استيراد إعداد نشرة من Excel',
    nameEn: 'Import a Bulletin from Excel',
    description: 'استيراد ملف إكسل وإنشاء نشرة بفقرات مسودة. توثيق التكليفات أثناء الاستيراد يتطلب صلاحية الإسناد.',
    category: 'RUNDOWN',
    categoryNameAr: 'الرانداون والبث الحي',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'bulletins.manage',
    nameAr: 'إنشاء النشرات وقوالبها وجدولتها',
    nameEn: 'Manage Bulletins',
    description: 'إنشاء النشرات وحذفها، وتعيين محرر النشرة والمذيعين، وإدارة القوالب والجدولة',
    category: 'RUNDOWN',
    categoryNameAr: 'الرانداون والبث الحي',
    riskLevel: 'HIGH',
  },
  {
    code: 'diary.manage',
    nameAr: 'إدارة أجندة التغطية',
    nameEn: 'Manage Planning Diary',
    description: 'إضافة أحداث الأجندة وتحديد قرار التغطية وتكليف المحررين والمراسلين بها',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'resources.book',
    nameAr: 'حجز الاستوديوهات والمعدات والطواقم',
    nameEn: 'Book Resources',
    description: 'حجز استوديو أو كاميرا أو وحدة بث أو غرفة مونتاج أو طاقم لموعد محدد (يمنع النظام الحجز المتعارض)',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'LOW',
  },
  {
    code: 'resources.manage',
    nameAr: 'إدارة الموارد وكل الحجوزات',
    nameEn: 'Manage Resources',
    description: 'إضافة الموارد القابلة للحجز وتعطيلها، وتعديل أو إلغاء حجوزات الزملاء',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'roster.manage',
    nameAr: 'إدارة جدول المناوبات',
    nameEn: 'Manage Duty Roster',
    description: 'تحديد المناوبين في كل قسم وكل وردية',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'tasks.intercom_broadcast',
    nameAr: 'إرسال نداء إنتركوم لغرفة الأخبار',
    nameEn: 'Broadcast Intercom Message',
    description: 'إرسال إشعار فوري عالي الأولوية لجميع شاشات الطاقم',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'MEDIUM',
  },

  {
    code: 'cards.view',
    nameAr: 'عرض التكليفات',
    nameEn: 'View Production Cards',
    description: 'الاطلاع على التكليفات المشتركة بين المحطات ومن يعمل على كل مادة',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'LOW',
  },
  {
    code: 'cards.work',
    nameAr: 'تنفيذ مهام البطاقات وتوثيق العمل',
    nameEn: 'Work on Production Cards',
    description: 'استلام المهام المسندة، تحديث حالتها، كتابة ملاحظة التسليم وتوثيق الإنجاز',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'LOW',
  },
  {
    code: 'cards.manage_shared_templates',
    nameAr: 'إدارة ونشر قوالب التكليف المشتركة',
    nameEn: 'Manage Shared Assignment Templates',
    description: 'إنشاء قوالب التكليف المشتركة بين المسارات وتحريرها ونشرها. الوصول إلى شاشة التكليفات يتطلب صلاحية عرضها.',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'HIGH',
  },
  {
    code: 'cards.manage',
    nameAr: 'إنشاء التكليفات وتوزيع خطواتها',
    nameEn: 'Manage Production Cards',
    description: 'إنشاء البطاقات، تكليف الأفراد والمحطات، تحديد المواعيد، اعتماد النص وإغلاق البطاقة',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'workload.view',
    nameAr: 'متابعة الأعباء والأداء',
    nameEn: 'View Workload & Performance',
    description: 'عرض توزيع الأعباء وإنتاج الأفراد وملفات الإنجاز في محطته والمحطات المرتبطة بها',
    category: 'AUDIT',
    categoryNameAr: 'سجل التدقيق والأمان',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'workload.view_department',
    nameAr: 'متابعة أعباء القسم',
    nameEn: 'View Department Workload',
    description: 'عرض أعباء العمل والمهام والتكليفات ضمن القسم والمحطة المرتبطة به',
    category: 'AUDIT',
    categoryNameAr: 'سجل التدقيق والأمان',
    riskLevel: 'LOW',
  },
  {
    code: 'workload.view_all',
    nameAr: 'متابعة أعباء وأداء كل المحطات',
    nameEn: 'View All Stations Workload',
    description: 'عرض الأعباء والإنتاج وملفات الإنجاز لكل المحطات دون التقيد بارتباطات محطته',
    category: 'AUDIT',
    categoryNameAr: 'سجل التدقيق والأمان',
    riskLevel: 'HIGH',
  },

  {
    code: 'messages.groups',
    nameAr: 'إنشاء مجموعات محادثة',
    nameEn: 'Create Chat Groups',
    description: 'إنشاء مجموعة محادثة وإضافة الزملاء إليها (المراسلة المباشرة متاحة لكل الحسابات)',
    category: 'TASKS',
    categoryNameAr: 'المهام التحريرية',
    riskLevel: 'LOW',
  },

  // --- AUDIT ---
  {
    code: 'audit.view',
    nameAr: 'عرض سجل نشاطي',
    nameEn: 'View Own Audit Activity',
    description: 'يفتح سجل التدقيق ويعرض نشاط صاحب الحساب. عرض سجلات المحطة أو المؤسسة يتطلب صلاحية النطاق المقابلة.',
    category: 'AUDIT',
    categoryNameAr: 'سجل التدقيق والأمان',
    riskLevel: 'MEDIUM',
  },
  {
    code: 'audit.view_station',
    nameAr: 'عرض النشاط التشغيلي لمحطاتي',
    nameEn: 'View Station Activity',
    description: 'يتطلب صلاحية عرض سجل نشاطي. يعرض النشاط التشغيلي لمحطات الحساب ويحجب هوية الموظف وعنوان الشبكة.',
    category: 'AUDIT',
    categoryNameAr: 'سجل التدقيق والأمان',
    riskLevel: 'HIGH',
  },
  {
    code: 'audit.view_all',
    nameAr: 'عرض سجل التدقيق والأمان للمؤسسة',
    nameEn: 'View Organization Audit and Security Logs',
    description: 'يتطلب صلاحية عرض سجل نشاطي. يشمل سجل المؤسسة الكامل، بما فيه سجلات الأمان وتفاصيل المنفذين.',
    category: 'AUDIT',
    categoryNameAr: 'سجل التدقيق والأمان',
    riskLevel: 'CRITICAL',
  },
  {
    code: AI_USAGE_REPORT_PERMISSION,
    nameAr: 'قراءة تقرير استخدام المساعد',
    nameEn: 'Read AI Usage Report',
    description: 'يعرض إجماليات استخدام المساعد والتكلفة المسجّلة ضمن محطة الحساب وقسمه.',
    category: 'AUDIT',
    categoryNameAr: 'سجل التدقيق والأمان',
    riskLevel: 'HIGH',
  },
  {
    code: AI_USAGE_EXPORT_PERMISSION,
    nameAr: 'تصدير تقرير استخدام المساعد',
    nameEn: 'Export AI Usage Report',
    description: 'تنزيل CSV لتقرير استخدام المساعد ضمن نطاق الحساب، مع اشتراط صلاحية قراءته.',
    category: 'AUDIT',
    categoryNameAr: 'سجل التدقيق والأمان',
    riskLevel: 'HIGH',
  },
  {
    code: 'reports.view_admin',
    nameAr: 'قراءة تقارير الإدارة',
    nameEn: 'Read management reports',
    description: 'عرض مؤشرات الإدارة داخل نطاق المصادر المسموح بها دون تصدير',
    category: 'AUDIT', categoryNameAr: 'سجل التدقيق والأمان', riskLevel: 'MEDIUM',
  },
  {
    code: 'reports.templates',
    nameAr: 'إدارة قوالب التقارير المشتركة',
    nameEn: 'Manage shared report templates',
    description: 'نشر قوالب التقرير وتحديثها دون منح حق الاطلاع على النتائج',
    category: 'AUDIT', categoryNameAr: 'سجل التدقيق والأمان', riskLevel: 'MEDIUM',
  },
  {
    code: 'reports.export',
    nameAr: 'تصدير التقارير والإحصائيات',
    nameEn: 'Export Reports & Metrics',
    description: 'استخراج تقارير الأداء بصيغ PDF و Excel و JSON',
    category: 'AUDIT',
    categoryNameAr: 'سجل التدقيق والأمان',
    riskLevel: 'LOW',
  },

  // --- USERS ---
  {
    code: 'users.change_own_station',
    nameAr: 'تغيير محطة حسابي',
    nameEn: 'Change Own Home Station',
    description: 'يسمح بتحديث محطة الحساب مع صلاحية تعديل البيانات. يتحقق مدار من بقاء نطاق الوصول والقسم كما تسمح به السياسة الحالية.',
    category: 'USERS',
    categoryNameAr: 'المستخدمون والصلاحيات',
    riskLevel: 'HIGH',
  },
  {
    code: 'users.view',
    nameAr: 'استعراض قائمة المستخدمين',
    nameEn: 'View Users List',
    description: 'الاطلاع على أسماء الموظفين وأدوارهم وأقسامهم',
    category: 'USERS',
    categoryNameAr: 'إدارة المستخدمين',
    riskLevel: 'LOW',
  },
  {
    code: 'users.create',
    nameAr: 'إضافة حسابات مستخدمين جديدة',
    nameEn: 'Create New Users',
    description: 'تسجيل أعضاء جدد وتعيين الأقسام والبريد الإلكتروني',
    category: 'USERS',
    categoryNameAr: 'إدارة المستخدمين',
    riskLevel: 'HIGH',
  },
  {
    code: 'users.edit_profile',
    nameAr: 'تعديل بيانات وحسابات الموظفين',
    nameEn: 'Edit User Accounts',
    description: 'تعديل البيانات الوظيفية، التصنيف الأمني، والمناوبات',
    category: 'USERS',
    categoryNameAr: 'إدارة المستخدمين',
    riskLevel: 'HIGH',
  },
  {
    code: 'users.manage_roles_permissions',
    nameAr: 'إدارة وتعديل مصفوفة الصلاحيات والأدوار',
    nameEn: 'Manage Roles & RBAC Matrix',
    description: 'تعديل الصلاحيات الممنوحة لكل دور أو إنشاء أدوار مخصصة',
    category: 'USERS',
    categoryNameAr: 'إدارة المستخدمين',
    riskLevel: 'CRITICAL',
  },
  {
    code: 'users.suspend_delete',
    nameAr: 'تجميد وحذف الحسابات',
    nameEn: 'Suspend & Delete Users',
    description: 'إلغاء تنشيط أو مسح مستخدم من النظام',
    category: 'USERS',
    categoryNameAr: 'إدارة المستخدمين',
    riskLevel: 'CRITICAL',
  },

  // --- SYSTEM ---
  {
    code: 'system.settings',
    nameAr: 'تعديل إعدادات المحطة والبث',
    nameEn: 'Station Configuration',
    description: 'تغيير اسم القناة والتوقيت والتصنيفات والمصادر. لتهيئة حسابات التخزين أو ربط الأرشيف امنح صلاحية الإعداد المتخصصة.',
    category: 'SYSTEM',
    categoryNameAr: 'إعدادات النظام',
    riskLevel: 'HIGH',
  },
  {
    code: 'system.storage_destinations_manage',
    nameAr: 'إدارة حسابات التخزين ووجهاته',
    nameEn: 'Manage Storage Accounts and Destinations',
    description: 'إعداد حسابات Drive وDropbox ووجهات الوسائط ضمن نطاق المحطات المسموح. يتطلب صلاحية تعديل إعدادات النظام.',
    category: 'SYSTEM',
    categoryNameAr: 'إعدادات النظام',
    riskLevel: 'CRITICAL',
  },
  {
    code: 'system.archive_manage',
    nameAr: 'إدارة ربط الأرشيف',
    nameEn: 'Manage Media Archive Connection',
    description: 'تعيين عنوان الأرشيف ومفتاح التوقيع وفحص الاتصال. يتطلب صلاحية تعديل إعدادات النظام.',
    category: 'SYSTEM',
    categoryNameAr: 'إعدادات النظام',
    riskLevel: 'CRITICAL',
  },
  {
    code: 'system.aq_tasks_manage',
    nameAr: 'إدارة مسودة ربط AQ Tasks',
    nameEn: 'Manage AQ Tasks Integration Draft',
    description: 'عرض وحفظ مسودة نطاق AQ Tasks ضمن المحطات المسموح بها، دون تفعيل الاستقبال. يتطلب صلاحية تعديل إعدادات النظام.',
    category: 'SYSTEM',
    categoryNameAr: 'إعدادات النظام',
    riskLevel: 'HIGH',
  },
  {
    code: 'system.database_manage',
    nameAr: 'إدارة قاعدة بيانات SQLite والنسخ الاحتياطي',
    nameEn: 'SQLite Database & Backup Admin',
    description: 'تنفيذ استعلامات SQL، تصدير واسترجاع النسخ الاحتياطية',
    category: 'SYSTEM',
    categoryNameAr: 'إعدادات النظام',
    riskLevel: 'CRITICAL',
  },
  {
    code: 'system.self_healing',
    nameAr: 'تشغيل التعافي الذاتي وإجراءات الطوارئ',
    nameEn: 'Trigger Self-Healing & Emergency Reset',
    description: 'إجراء فحص وإصلاح هيكلي فوري وتفريغ الذاكرة',
    category: 'SYSTEM',
    categoryNameAr: 'إعدادات النظام',
    riskLevel: 'HIGH',
  },
];

export const ROLE_PERMISSIONS = ALL_PERMISSIONS.filter(p => !isWorkLogAccountAction(p.code));

export const DEFAULT_ROLE_DEFINITIONS: RoleDefinition[] = [
  {
    id: 'role-super-admin',
    roleCode: 'SUPER_ADMIN',
    nameAr: 'مدير النظام العام',
    nameEn: 'Super Administrator',
    description: 'كامل الصلاحيات دون أي قيود على مستوى كافة أقسام المنظومة وقواعد البيانات والبث',
    color: '#dc2626',
    badgeBg: 'bg-red-50 text-red-700 border-red-200',
    badgeText: 'مدير النظام العام',
    isSystemRole: true,
    permissions: ROLE_PERMISSIONS.map((p) => p.code),
  },
  {
    id: 'role-support-services',
    roleCode: 'SUPPORT_SERVICES',
    nameAr: 'الخدمات المساندة',
    nameEn: 'Support Services',
    description: 'استلام وإنجاز المهام والتكليفات المسندة بالاسم، مثل النقل وخدمات الميدان',
    color: '#0f766e',
    badgeBg: 'bg-teal-50 text-teal-800 border-teal-200',
    badgeText: 'خدمات مساندة',
    isSystemRole: true,
    screens: ['tasks', 'cards'],
    permissions: ['work.assigned_only', 'tasks.view', 'cards.view', 'cards.work'],
  },
  {
    id: 'role-admin',
    roleCode: 'ADMIN',
    nameAr: 'مدير قطاع الأخبار والبرامج',
    nameEn: 'News & Broadcast Director',
    description: 'إدارة العمليات التحريرية، إقرار السياسات، النشر المباشر، وتعيين الطواقم وإدارتها',
    color: '#7c3aed',
    badgeBg: 'bg-purple-50 text-purple-700 border-purple-200',
    badgeText: 'مدير الأخبار',
    isSystemRole: true,
    permissions: ROLE_PERMISSIONS.filter((p) => !p.code.startsWith('hr.') && !['system.database_manage', AI_USAGE_REPORT_PERMISSION, AI_USAGE_EXPORT_PERMISSION, 'media.graphics_approve', 'cards.manage_shared_templates', 'workLog.view_child_approved', 'workLog.approve_child', 'workLog.edit_child', 'workLog.return_child','workLog.view_trash','workLog.restore_trash'].includes(p.code)).map((p) => p.code),
  },
  {
    id: 'role-editor',
    roleCode: 'EDITOR',
    nameAr: 'رئيس تحرير أول',
    nameEn: 'Senior Editor & Desk Chief',
    description: 'اعتماد المواد، تدقيق المسودات، التحكم بالرانداون، وإطلاق الأخبار العاجلة',
    color: '#2563eb',
    badgeBg: 'bg-blue-50 text-blue-700 border-blue-200',
    badgeText: 'رئيس تحرير',
    isSystemRole: true,
    permissions: [
      'handover.view', 'handover.publish', 'handover.manage',
      'messages.groups',
      'diary.manage',
      'resources.book',
      'resources.manage',
      'bulletins.edit',
      'bulletins.approve',
      'bulletins.manage',
      'news.view',
      'news.create',
      'news.edit_own',
      'news.edit_any',
      'news.review',
      'news.approve',
      'news.publish',
      'news.breaking_push',
      'news.delete',
      'rundown.view',
      'rundown.edit',
      'rundown.reorder',
      'rundown.lock_override',
      'programs.view',
      'episodes.create',
      'episodes.edit',
      'episodes.delete',
      'roster.manage',
      'guests.view',
      'guests.manage',
      'guests.confidential_contacts',
      'media.view',
      'media.upload',
      'media.graphics_design',
      'tasks.view',
      'cards.view',
      'cards.work',
      'cards.manage',
      'workload.view',
      'tasks.create_assign',
      'tasks.intercom_broadcast',
      'audit.view',
      'reports.export',
      'users.view',
      'system.self_healing',
    ],
  },
  {
    id: 'role-journalist',
    roleCode: 'JOURNALIST',
    nameAr: 'محرر صحفي',
    nameEn: 'Journalist / Copywriter',
    description: 'صياغة الأخبار، كتابة التقارير، إرفاق الوسائط، وتلقي المهام التحريرية',
    color: '#059669',
    badgeBg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    badgeText: 'محرر صحفي',
    isSystemRole: true,
    screens: ['wires', 'news', 'breaking', 'bulletins', 'stories', 'diary', 'calendar', 'guests', 'media', 'messages', 'cards', 'requests', 'tasks', 'bookings', 'roster', 'workload', 'reports'],
    permissions: [
      'handover.view', 'handover.publish',
      'messages.groups',
      'resources.book',
      'bulletins.edit',
      'news.view',
      'news.create',
      'news.edit_own',
      'news.breaking_request',
      'rundown.view',
      'programs.view',
      'guests.view',
      'media.view',
      'media.upload',
      'media.graphics_design',
      'tasks.view',
      'cards.view',
      'cards.work',
      'reports.export',
    ],
  },
  {
    id: 'role-producer',
    roleCode: 'PRODUCER',
    nameAr: 'منتج برامج',
    nameEn: 'Executive Producer',
    description: 'إعداد الحلقات، التنسيق مع الضيوف، إعداد محاور النقاش والأسئلة، وتجهيز الرانداون',
    color: '#d97706',
    badgeBg: 'bg-amber-50 text-amber-700 border-amber-200',
    badgeText: 'منتج برامج',
    isSystemRole: true,
    screens: ['news', 'bulletins', 'stories', 'diary', 'programs', 'episodes', 'calendar', 'guests', 'on-air', 'studio-screen', 'media', 'messages', 'cards', 'requests', 'tasks', 'bookings', 'roster', 'workload', 'reports'],
    permissions: [
      'handover.view', 'handover.publish', 'handover.manage',
      'messages.groups',
      'diary.manage',
      'resources.book',
      'resources.manage',
      'bulletins.edit',
      'bulletins.manage',
      'news.view',
      'news.create',
      'news.edit_own',
      'rundown.view',
      'rundown.edit',
      'rundown.reorder',
      'onair.control',
      'onair.delete_records',
      'programs.view',
      'programs.manage',
      'episodes.create',
      'episodes.edit',
      'episodes.delete',
      'roster.manage',
      'guests.view',
      'guests.manage',
      'guests.confidential_contacts',
      'media.view',
      'media.upload',
      'media.graphics_design',
      'tasks.view',
      'cards.view',
      'cards.work',
      'cards.manage',
      'workload.view',
      'tasks.create_assign',
      'tasks.intercom_broadcast',
      'reports.export',
    ],
  },
  {
    id: 'role-presenter',
    roleCode: 'PRESENTER',
    nameAr: 'مذيع ومقدم برامج',
    nameEn: 'News Anchor / Presenter',
    description: 'الاطلاع على الرانداون الحي، قراءة شاشة التلقين (Teleprompter)، ومتابعة أسئلة الضيوف',
    color: '#0891b2',
    badgeBg: 'bg-cyan-50 text-cyan-700 border-cyan-200',
    badgeText: 'مذيع ومقدم',
    isSystemRole: true,
    screens: ['news', 'bulletins', 'programs', 'episodes', 'calendar', 'guests', 'on-air', 'studio-screen', 'messages', 'cards', 'requests', 'tasks', 'roster', 'workload'],
    permissions: [
      'handover.view',
      'messages.groups',
      'news.view',
      'rundown.view',
      'rundown.presenter_teleprompter',
      'programs.view',
      'guests.view',
      'media.view',
      'tasks.view',
      'cards.view',
      'cards.work',
    ],
  },
  {
    id: 'role-reporter',
    roleCode: 'REPORTER',
    nameAr: 'مراسل ميداني',
    nameEn: 'Field Reporter / Correspondent',
    description: 'إرسال التقارير الميدانية العاجلة، رفع المواد المصورة، واستقبال التكليفات الخارجية',
    color: '#ea580c',
    badgeBg: 'bg-orange-50 text-orange-700 border-orange-200',
    badgeText: 'مراسل ميداني',
    isSystemRole: true,
    screens: ['wires', 'news', 'breaking', 'bulletins', 'stories', 'diary', 'guests', 'media', 'messages', 'cards', 'requests', 'tasks', 'bookings', 'roster', 'workload'],
    permissions: [
      'handover.view', 'handover.publish',
      'messages.groups',
      'resources.book',
      'bulletins.edit',
      'news.view',
      'news.create',
      'news.edit_own',
      'news.breaking_request',
      'guests.view',
      'media.view',
      'media.upload',
      'media.graphics_design',
      'tasks.view',
      'cards.view',
      'cards.work',
    ],
  },
  {
    id: 'role-media',
    roleCode: 'MEDIA',
    nameAr: 'فني وسائط وأرشيف',
    nameEn: 'Media & Video Specialist',
    description: 'معالجة الفيديو والصور، تصنيف المواد الأرشيفية، وضبط الجودة الفنية',
    color: '#4f46e5',
    badgeBg: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    badgeText: 'فني وسائط',
    isSystemRole: true,
    screens: ['news', 'bulletins', 'episodes', 'media', 'messages', 'cards', 'requests', 'tasks', 'bookings', 'roster', 'workload'],
    permissions: [
      'messages.groups',
      'resources.book',
      'news.view',
      'rundown.view',
      'media.view',
      'media.upload',
      'media.graphics_design',
      'media.delete',
      'tasks.view',
      'cards.view',
      'cards.work',
    ],
  },
  {
    id: 'role-crew',
    roleCode: 'CREW',
    nameAr: 'طاقم فني وتشغيل',
    nameEn: 'Technical & Operations Crew',
    description: 'أقسام الاستديو والصوت والإضاءة والكنترول والجرافيكس: استقبال طلبات القسم وتنفيذها ومتابعة الرانداون',
    color: '#0d9488',
    badgeBg: 'bg-teal-50 text-teal-700 border-teal-200',
    badgeText: 'طاقم فني',
    isSystemRole: true,
    screens: ['bulletins', 'programs', 'episodes', 'calendar', 'on-air', 'studio-screen', 'media', 'messages', 'cards', 'requests', 'tasks', 'bookings', 'roster', 'workload'],
    permissions: [
      'handover.view', 'handover.publish',
      'messages.groups',
      'resources.book',
      'news.view',
      'rundown.view',
      'programs.view',
      'guests.view',
      'media.view',
      'media.upload',
      'media.graphics_design',
      'tasks.view',
      'cards.view',
      'cards.work',
      'requests.create',
    ],
  },
  {
    id: 'role-viewer',
    roleCode: 'VIEWER',
    nameAr: 'مطلع / متدرب',
    nameEn: 'Viewer / Trainee',
    description: 'صلاحيات قراءة واطلاع فقط دون إمكانية التعديل أو النشر أو الحذف',
    color: '#64748b',
    badgeBg: 'bg-slate-100 text-slate-700 border-slate-200',
    badgeText: 'مطلع / متدرب',
    isSystemRole: true,
    screens: ['news', 'bulletins', 'programs', 'episodes', 'calendar', 'guests', 'media', 'cards', 'tasks'],
    permissions: [
      'news.view',
      'rundown.view',
      'programs.view',
      'guests.view',
      'media.view',
      'tasks.view',
      'cards.view',
    ],
  },
  {
    id: 'role-main-station-manager',
    roleCode: 'MAIN_STATION_MANAGER',
    nameAr: 'مدير المحطة الرئيسية',
    nameEn: 'Main Station Manager',
    description: 'يتابع كل المحطات: التكليف، الأعباء والإنتاج، المناوبات، واعتماد المواد',
    color: '#4f46e5',
    badgeBg: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    badgeText: 'مدير المحطة الرئيسية',
    isSystemRole: true,
    permissions: [
      'messages.groups',
      'diary.manage', 'resources.book', 'resources.manage', 'bulletins.edit', 'bulletins.approve', 'bulletins.manage',
      'news.view', 'news.create', 'news.edit_own', 'news.edit_any', 'news.review', 'news.approve', 'news.publish', 'news.breaking_push',
      'rundown.view', 'rundown.edit', 'rundown.reorder', 'programs.view', 'episodes.create', 'episodes.edit', 'episodes.delete', 'roster.manage',
      'guests.view', 'guests.manage', 'media.view', 'media.upload', 'media.graphics_design', 'tasks.view', 'tasks.create_assign', 'tasks.intercom_broadcast',
      'requests.create', 'requests.manage', 'cards.view', 'cards.work', 'cards.manage', 'workload.view', 'workload.view_all',
      'audit.view', 'audit.view_station', 'reports.export', 'users.view',
    ],
  },
  {
    id: 'role-general-manager',
    roleCode: 'GENERAL_MANAGER',
    nameAr: 'مدير عام',
    nameEn: 'General Manager',
    description: 'يتابع مجموعة من المحطات أو منطقة (تُحدَّد له في بطاقة المستخدم): التكليف، الأعباء والإنتاج، المناوبات، واعتماد المواد فيها',
    color: '#7c3aed',
    badgeBg: 'bg-purple-50 text-purple-700 border-purple-200',
    badgeText: 'مدير عام',
    isSystemRole: true,
    // workload.view_all is left out on purpose: it would show every station, past the stations this manager is given.
    permissions: [
      'messages.groups',
      'diary.manage', 'resources.book', 'resources.manage', 'bulletins.edit', 'bulletins.approve', 'bulletins.manage',
      'news.view', 'news.create', 'news.edit_own', 'news.edit_any', 'news.review', 'news.approve', 'news.publish', 'news.breaking_push',
      'rundown.view', 'rundown.edit', 'rundown.reorder', 'programs.view', 'episodes.create', 'episodes.edit', 'roster.manage',
      'guests.view', 'guests.manage', 'media.view', 'media.upload', 'media.graphics_design', 'tasks.view', 'tasks.create_assign', 'tasks.intercom_broadcast',
      'requests.create', 'requests.manage', 'cards.view', 'cards.work', 'cards.manage', 'cards.manage_shared_templates', 'workload.view',
      'audit.view', 'audit.view_station', 'reports.export', 'users.view',
    ],
  },
  {
    id: 'role-station-manager',
    roleCode: 'STATION_MANAGER',
    nameAr: 'مدير محطة',
    nameEn: 'Station Manager',
    description: 'يدير محطته: توزيع المهام، متابعة البطاقات، المناوبات، وأعباء فريقه والمحطات المرتبطة به',
    color: '#0891b2',
    badgeBg: 'bg-cyan-50 text-cyan-700 border-cyan-200',
    badgeText: 'مدير محطة',
    isSystemRole: true,
    screens: ['news', 'breaking', 'bulletins', 'stories', 'diary', 'programs', 'episodes', 'calendar', 'on-air', 'media', 'messages', 'cards', 'requests', 'tasks', 'bookings', 'roster', 'workload', 'reports', 'users'],
    permissions: [
      'messages.groups',
      'diary.manage', 'resources.book', 'resources.manage', 'bulletins.edit', 'news.view', 'news.create', 'news.edit_own', 'news.review',
      'rundown.view', 'programs.view', 'roster.manage', 'guests.view', 'media.view', 'media.upload', 'media.graphics_design',
      'tasks.view', 'tasks.create_assign', 'requests.create', 'requests.manage', 'cards.view', 'cards.work', 'cards.manage', 'workload.view',
      'reports.export', 'users.view',
    ],
  },
  {
    id: 'role-director',
    roleCode: 'DIRECTOR',
    nameAr: 'مخرج',
    nameEn: 'Director',
    description: 'يقود الهواء: الرانداون، وضع الهواء، تنبيهات الأقسام، وجاهزية الفقرات',
    color: '#dc2626',
    badgeBg: 'bg-red-50 text-red-700 border-red-200',
    badgeText: 'مخرج',
    isSystemRole: true,
    screens: ['bulletins', 'programs', 'episodes', 'calendar', 'on-air', 'studio-screen', 'media', 'messages', 'cards', 'requests', 'tasks', 'bookings', 'roster', 'workload'],
    permissions: [
      'messages.groups',
      'resources.book', 'news.view', 'rundown.view', 'rundown.edit', 'rundown.reorder', 'programs.view', 'episodes.edit', 'guests.view',
      'media.view', 'onair.control', 'onair.delete_records', 'tasks.view', 'tasks.intercom_broadcast', 'requests.create', 'cards.view', 'cards.work',
    ],
  },
  {
    id: 'role-preparer',
    roleCode: 'PREPARER',
    nameAr: 'معد برامج',
    nameEn: 'Programme Researcher',
    description: 'يحضّر الحلقات: المحاور، الضيوف والحجز، الأسئلة، والتقارير المطلوبة',
    color: '#d97706',
    badgeBg: 'bg-amber-50 text-amber-700 border-amber-200',
    badgeText: 'معد',
    isSystemRole: true,
    screens: ['news', 'bulletins', 'diary', 'programs', 'episodes', 'calendar', 'guests', 'media', 'messages', 'cards', 'requests', 'tasks', 'bookings', 'roster', 'workload'],
    permissions: [
      'messages.groups',
      'resources.book', 'news.view', 'rundown.view', 'rundown.edit', 'programs.view', 'episodes.create', 'episodes.edit',
      'guests.view', 'guests.manage', 'media.view', 'media.upload', 'media.graphics_design', 'tasks.view', 'requests.create', 'cards.view', 'cards.work',
    ],
  },
  {
    id: 'role-montage',
    roleCode: 'MONTAGE',
    nameAr: 'موظف مونتاج',
    nameEn: 'Video Editor',
    description: 'ينفذ طلبات المونتاج ومهام البطاقات ويسلّم المواد الجاهزة إلى المكتبة',
    color: '#7c3aed',
    badgeBg: 'bg-purple-50 text-purple-700 border-purple-200',
    badgeText: 'مونتاج',
    isSystemRole: true,
    screens: ['news', 'bulletins', 'episodes', 'media', 'messages', 'cards', 'requests', 'tasks', 'bookings', 'roster', 'workload'],
    permissions: ['messages.groups', 'resources.book', 'news.view', 'rundown.view', 'programs.view', 'media.view', 'media.upload', 'media.graphics_design', 'tasks.view', 'requests.create', 'cards.view', 'cards.work'],
  },
  {
    id: 'role-quality',
    roleCode: 'QUALITY',
    nameAr: 'مراقب جودة',
    nameEn: 'Quality Reviewer',
    description: 'يراجع المواد قبل البث لغةً وصورةً وصوتاً، ويعيدها بملاحظات مكتوبة',
    color: '#059669',
    badgeBg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    badgeText: 'جودة',
    isSystemRole: true,
    screens: ['news', 'bulletins', 'episodes', 'media', 'messages', 'cards', 'requests', 'tasks', 'roster', 'workload', 'reports'],
    permissions: ['messages.groups', 'news.view', 'news.review', 'rundown.view', 'programs.view', 'media.view', 'tasks.view', 'requests.create', 'cards.view', 'cards.work', 'reports.export'],
  },
  {
    id: 'role-monitor',
    roleCode: 'MONITOR',
    nameAr: 'موظف رصد ومراقبة',
    nameEn: 'Monitoring Officer',
    description: 'يرصد الوكالات والقنوات والمنصات ويحوّل ما يستحق إلى أخبار وتنبيهات',
    color: '#ea580c',
    badgeBg: 'bg-orange-50 text-orange-700 border-orange-200',
    badgeText: 'رصد',
    isSystemRole: true,
    screens: ['wires', 'news', 'breaking', 'stories', 'diary', 'media', 'messages', 'cards', 'requests', 'tasks', 'roster', 'workload'],
    permissions: ['messages.groups', 'news.view', 'news.create', 'news.edit_own', 'news.breaking_request', 'media.view', 'media.upload', 'media.graphics_design', 'tasks.view', 'requests.create', 'cards.view', 'cards.work'],
  },
  {
    id: 'role-reports-editor',
    roleCode: 'REPORTS_EDITOR',
    nameAr: 'محرر تقارير',
    nameEn: 'Reports Editor',
    description: 'يعدّ التقارير المصورة: النص، طلب المونتاج والجرافيك، وتسليمها للنشرات والبرامج',
    color: '#2563eb',
    badgeBg: 'bg-blue-50 text-blue-700 border-blue-200',
    badgeText: 'تقارير',
    isSystemRole: true,
    screens: ['news', 'bulletins', 'stories', 'diary', 'guests', 'media', 'messages', 'cards', 'requests', 'tasks', 'bookings', 'roster', 'workload'],
    permissions: ['messages.groups', 'resources.book', 'bulletins.edit', 'news.view', 'news.create', 'news.edit_own', 'news.breaking_request', 'rundown.view', 'guests.view', 'media.view', 'media.upload', 'media.graphics_design', 'tasks.view', 'requests.create', 'cards.view', 'cards.work'],
  },
];

export interface RolePreset {
  id: 'WORK_EXECUTOR' | 'WORK_COORDINATOR';
  roleCode: string;
  nameAr: string;
  nameEn: string;
  description: string;
  color: string;
  badgeBg: string;
  permissions: string[];
  screens: string[];
}

export const WORK_ONLY_ROLE_PRESETS: readonly RolePreset[] = [
  {
    id: 'WORK_EXECUTOR',
    roleCode: 'WORK_EXECUTOR',
    nameAr: 'منفّذ مهام وتكليفات — مقيّد بعمله',
    nameEn: 'Work Executor',
    description: 'استلام وإنجاز المهام والتكليفات المسندة إليه مباشرة مع تسليم المخرجات وطلبات القسم دون الحاجة لصلاحيات البث أو الأخبار',
    color: '#059669',
    badgeBg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    permissions: ['work.assigned_only', 'tasks.view', 'cards.view', 'cards.work', 'requests.create', 'handover.view'],
    screens: ['cards', 'requests', 'tasks'],
  },
  {
    id: 'WORK_COORDINATOR',
    roleCode: 'WORK_COORDINATOR',
    nameAr: 'منسق مهام وتكليفات تشغيلي',
    nameEn: 'Operational Work Coordinator',
    description: 'توزيع المهام والتكليفات التشغيلية ومتابعة طلبات وأعباء القسم وموجز تسليم المناوبة دون صلاحيات التحرير الإخباري أو البرامجي',
    color: '#2563eb',
    badgeBg: 'bg-blue-50 text-blue-700 border-blue-200',
    permissions: ['tasks.view', 'tasks.create_assign', 'cards.view', 'cards.work', 'cards.manage', 'requests.create', 'requests.manage', 'workload.view_department', 'handover.view', 'handover.publish'],
    screens: ['messages', 'cards', 'requests', 'tasks', 'roster', 'workload'],
  },
];

/**
 * Pure permission evaluation shared by the browser and the server.
 * SUPER_ADMIN bypasses everything; explicit user overrides win over the role;
 * a `!code` override is an explicit deny.
 */
export type PermissionSubject = Pick<User, 'role' | 'isActive' | 'customPermissions' | 'customRoleId'> &
  Partial<Pick<User, 'departmentId' | 'department' | 'stationId'>>;
export interface PermissionDecision {
  allowed: boolean;
  source: 'inactive' | 'unknown' | 'super-admin' | 'user-deny' | 'department-deny' | 'user-grant' | 'department-grant' | 'role' | 'none' | 'invalid-hierarchy';
  label: string;
  departmentId?: string;
}

export const departmentGrantAllowed = (code: string) =>
  !isWorkLogAccountAction(code) && !['workLog.delete_duplicate','workLog.view_duplicate_trash','workLog.restore_duplicate','workLog.view_trash','workLog.restore_trash'].includes(code) && !code.startsWith('users.') && !code.startsWith('system.') &&
  !code.startsWith('audit.') && !code.startsWith('hr.') && code !== 'cards.manage_shared_templates';

/**
 * Flags that restrict scope instead of granting an action. Their absence means "unrestricted",
 * so denying one would widen access rather than remove a capability. They are therefore never
 * treated as ordinary grants or denials, and they are not listed in the permission catalogue.
 */
const RESTRICTION_PERMISSIONS = new Set<string>(['work.assigned_only']);
export const isRestrictionPermission = (code: string) => RESTRICTION_PERMISSIONS.has(code);

/** Nearest department first. Deliberately includes archived departments. */
export function permissionDepartments(user: Pick<PermissionSubject, 'departmentId' | 'department' | 'stationId'>, departments: readonly Department[]): { chain: Department[]; valid: boolean } {
  const chain: Department[] = [];
  const membership = findDepartmentId(user, departments);
  let current = departments.find(d => d.id === membership);
  const seen = new Set<string>();
  while (current) {
    if (seen.has(current.id)) return { chain, valid: false };
    seen.add(current.id);
    chain.push(current);
    if (!current.parentId) break;
    current = departments.find(d => d.id === current!.parentId);
    if (!current) return { chain, valid: false };
  }
  return { chain, valid: true };
}

export function resolvePermission(user: PermissionSubject | undefined | null, permissionCode: string, roles: RoleDefinition[], departments: readonly Department[] = []): PermissionDecision {
  if (!user?.isActive) return { allowed: false, source: 'inactive', label: 'الحساب غير نشط' };
  if (!ALL_PERMISSIONS.some(p => p.code === permissionCode)) return { allowed: false, source: 'unknown', label: 'صلاحية غير معروفة' };
  if (user.role === 'SUPER_ADMIN') return { allowed: true, source: 'super-admin', label: 'مدير النظام العام — محمي' };
  const restriction = isRestrictionPermission(permissionCode);
  // A denial of a scope restriction cannot widen scope, so it never removes a restriction an
  // individual inherits from a department. Only grants decide whether the restriction applies.
  if (!restriction && user.customPermissions?.includes(`!${permissionCode}`)) return { allowed: false, source: 'user-deny', label: 'منع خاص بالمستخدم' };
  const { chain, valid } = permissionDepartments(user, departments);
  if (!valid) return { allowed: false, source: 'invalid-hierarchy', label: 'تعذر التحقق من تسلسل الأقسام' };
  if (restriction) {
    const inherited = chain.find(d => d.permissionOverrides?.includes(permissionCode));
    if (inherited) return { allowed: true, source: 'department-grant', label: `قيد نطاق موروث من قسم ${inherited.name}`, departmentId: inherited.id };
    if (user.customPermissions?.includes(permissionCode)) return { allowed: true, source: 'user-grant', label: 'قيد نطاق خاص بالمستخدم' };
    const role = findUserRole(user, roles);
    const active = !!role?.permissions?.includes(permissionCode);
    return { allowed: active, source: active ? 'role' : 'none', label: active ? `قيد نطاق من الدور: ${role!.nameAr}` : 'لا يوجد قيد نطاق' };
  }
  const denied = chain.find(d => d.permissionOverrides?.includes(`!${permissionCode}`));
  if (denied) return { allowed: false, source: 'department-deny', label: `منع من قسم ${denied.name}`, departmentId: denied.id };
  // Existing roles predate the five switches. An unset switch preserves the
  // previous operation within the very same scope, including for inherited heads.
  const workLogAction = isWorkLogAccountAction(permissionCode);
  if (workLogAction || ['workLog.delete_duplicate','workLog.view_duplicate_trash','workLog.restore_duplicate','workLog.view_trash','workLog.restore_trash'].includes(permissionCode)) {
    const prerequisite = permissionCode === 'workLog.view' ? 'tasks.view' : permissionCode === 'workLog.restore_duplicate' ? 'workLog.view_duplicate_trash' : permissionCode==='workLog.restore_trash'?'workLog.view_trash':'workLog.view';
    const visibility = resolvePermission(user, prerequisite, roles, departments);
    if (!visibility.allowed) return visibility;
  }
  if (user.customPermissions?.includes(permissionCode)) return { allowed: true, source: 'user-grant', label: 'منح خاص بالمستخدم' };
  const granted = departmentGrantAllowed(permissionCode) && chain.find(d => d.permissionOverrides?.includes(permissionCode));
  if (granted) return { allowed: true, source: 'department-grant', label: `منح من قسم ${granted.name}`, departmentId: granted.id };
  const role = findUserRole(user, roles);
  const allowed = !!role?.permissions?.includes(permissionCode);
  if (workLogAction && !allowed) return { allowed: true, source: 'role', label: 'موروث ضمن نطاق الإشراف الحالي فقط' };
  return { allowed, source: allowed ? 'role' : 'none', label: allowed ? `من الدور: ${role!.nameAr}` : 'غير ممنوحة في الإعداد الأساسي' };
}

export function evaluatePermission(user: PermissionSubject | undefined | null, permissionCode: string, roles: RoleDefinition[], departments: readonly Department[] = []): boolean {
  return resolvePermission(user, permissionCode, roles, departments).allowed;
}

export function findUserRole(
  user: Pick<User, 'role' | 'customRoleId'>,
  roles: RoleDefinition[]
): RoleDefinition | undefined {
  const list = Array.isArray(roles) && roles.length > 0 ? roles : DEFAULT_ROLE_DEFINITIONS;
  return (
    (user.customRoleId ? list.find((r) => r.id === user.customRoleId) : undefined) ||
    list.find((r) => r.roleCode === user.role)
  );
}

export function computeEffectivePermissions(
  user: PermissionSubject | undefined | null,
  roles: RoleDefinition[],
  departments: readonly Department[] = []
): string[] {
  return ALL_PERMISSIONS.filter(p => evaluatePermission(user, p.code, roles, departments)).map(p => p.code);
}
