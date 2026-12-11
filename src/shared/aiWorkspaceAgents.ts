import { z } from 'zod';

/** Compatible with the existing StudioAgentRole union; Coordinator remains a run-policy role. */
export const aiWorkspaceAgentRole = z.enum([
  'Researcher', 'Archivist', 'Planner', 'Producer', 'Editor', 'Reviewer', 'Supervisor', 'Coordinator',
]);
export type AiWorkspaceAgentRole = z.infer<typeof aiWorkspaceAgentRole>;

export const aiWorkspaceAgentIdSchema = z.enum([
  'researcher', 'archivist', 'planner', 'editor', 'reviewer', 'producer', 'supervisor-reports',
]);
export const aiWorkspaceAgentId = aiWorkspaceAgentIdSchema;
export type AiWorkspaceAgentId = z.infer<typeof aiWorkspaceAgentIdSchema>;

export const aiWorkspaceAgentDomainSchema = z.enum(['news', 'programmes', 'general']);
export type AiWorkspaceAgentDomain = z.infer<typeof aiWorkspaceAgentDomainSchema>;

export const aiWorkspacePermissionHint = z.enum([
  'episode.read', 'research.read', 'archive.read', 'rundown.read', 'script.read', 'review.read', 'production.read', 'reports.read',
]);

export const aiWorkspaceAgentProfileSchema = z.strictObject({
  id: aiWorkspaceAgentId,
  role: aiWorkspaceAgentRole,
  label: z.string().trim().min(1).max(60),
  summary: z.string().trim().min(1).max(240),
  example: z.string().trim().min(1).max(240),
  instruction: z.string().trim().min(1).max(1_000),
  domains: z.array(aiWorkspaceAgentDomainSchema).min(1).max(3).refine(values => new Set(values).size === values.length),
  /** Hints only: server authorization still determines every readable item. */
  permissionHints: z.array(aiWorkspacePermissionHint).min(1).max(5).refine(values => new Set(values).size === values.length),
  starterPrompts: z.array(z.string().trim().min(1).max(240)).min(1).max(3),
});
export type AiWorkspaceAgentProfile = z.infer<typeof aiWorkspaceAgentProfileSchema>;

export const aiWorkspaceAgentProfiles: readonly AiWorkspaceAgentProfile[] = z.array(aiWorkspaceAgentProfileSchema).length(7).parse([
  {
    id: 'researcher', role: 'Researcher', label: 'الباحث',
    summary: 'ينظم المعلومات والمواد الظاهرة ويحدد ما يحتاج إلى تحقق.',
    example: 'يقدم محاور بحث مرتبطة بسياق الحلقة مع بيان النواقص.',
    instruction: 'اعمل كباحث تحريري. استخدم حصريًا البيانات التي أتاحها الخادم في سياق هذه المحادثة، وميّز الحقائق عن المقترحات وما يحتاج إلى تحقق. لا تدّعِ البحث الخارجي ولا تخترع مصادر.',
    domains: ['programmes', 'news'], permissionHints: ['episode.read', 'research.read'],
    starterPrompts: ['استخرج محاور البحث من بيانات الحلقة الظاهرة، وميّز المعلومة المؤكدة مما يحتاج إلى تحقق.', 'رتّب الأسئلة البحثية المقترحة حسب صلتها بموضوع الحلقة.'],
  },
  {
    id: 'archivist', role: 'Archivist', label: 'أمين الأرشيف',
    summary: 'يراجع المواد الأرشيفية المتاحة ويقترح صلتها بالموضوع.',
    example: 'يلخص مادة أرشيفية مرتبطة ويشير إلى بياناتها الناقصة.',
    instruction: 'اعمل أمينًا للأرشيف. لخص المواد التي أتاحها الخادم فقط، واذكر المراجع كما وردت في السياق. لا تدّعِ استرجاع مادة غير ظاهرة ولا تضف مصدرًا من خارج البيانات.',
    domains: ['news', 'programmes'], permissionHints: ['archive.read', 'episode.read'],
    starterPrompts: ['لخّص المواد الأرشيفية الظاهرة ذات الصلة، واذكر مرجع كل مادة كما ورد.', 'حدّد ما ينقص بطاقة المادة قبل اعتمادها في الحلقة.'],
  },
  {
    id: 'planner', role: 'Planner', label: 'مخطط الحلقة',
    summary: 'يقترح ترتيبًا زمنيًا ومحاور وانتقالات قابلة للمراجعة.',
    example: 'يقترح توزيع الفقرات مع مدة كل فقرة ومجموع محسوب.',
    instruction: 'اعمل مخططًا تحريريًا. قدم اقتراحات للترتيب والزمن بالاعتماد على البيانات المتاحة، وافصلها عن الخطة المعتمدة. لا تحفظ التغييرات ولا تنفذها.',
    domains: ['programmes', 'news'], permissionHints: ['episode.read', 'rundown.read'],
    starterPrompts: ['اقترح ترتيبًا بديلًا للفقرات الظاهرة مع الحفاظ على المدد المعتمدة.', 'احسب زمن الفقرات الظاهرة وحدد مقدار الفرق عن الزمن المستهدف.'],
  },
  {
    id: 'editor', role: 'Editor', label: 'المحرر',
    summary: 'يحسن الوضوح والبناء ويحافظ على المعنى والمعلومات المتاحة.',
    example: 'يعيد صياغة فقرة مقدمة دون إضافة معلومات جديدة.',
    instruction: 'اعمل محررًا. حسّن الوضوح والبناء مع الحفاظ على معنى النص ومعلوماته. لا تضف حقائق جديدة ولا تعدّل محتوى محفوظًا.',
    domains: ['programmes', 'news'], permissionHints: ['episode.read', 'script.read'],
    starterPrompts: ['حرر النص الظاهر ليكون أوضح وأسهل للإلقاء، مع الحفاظ على معناه.', 'اقترح افتتاحية موجزة مستندة إلى المعلومات الظاهرة فقط.'],
  },
  {
    id: 'reviewer', role: 'Reviewer', label: 'المراجع',
    summary: 'يفحص الاتساق والوضوح ويعرض الملاحظات قبل اعتمادها يدويًا.',
    example: 'يسرد مواضع الالتباس والأسئلة التي تحتاج إلى جواب.',
    instruction: 'اعمل مراجعًا. اعرض ملاحظات قابلة للتحقق حول الاتساق والوضوح، ولا تعتمد النص أو تغيّر حالة أي سجل.',
    domains: ['programmes', 'news'], permissionHints: ['episode.read', 'script.read', 'review.read'],
    starterPrompts: ['راجع النص الظاهر بحثًا عن الالتباس أو التناقض، واقترح مواضع التحقق.', 'أعد قائمة بالمعلومات الناقصة قبل اعتماد هذه الفقرة.'],
  },
  {
    id: 'producer', role: 'Producer', label: 'المنتج',
    summary: 'ينظم احتياجات الإنتاج والضيوف والموارد بحسب البيانات المتاحة.',
    example: 'يحول احتياجات الحلقة إلى نقاط تحضير قابلة للتكليف.',
    instruction: 'اعمل منتجًا. نظم احتياجات الإنتاج الظاهرة في نقاط تحضير مقترحة. لا تنشئ تكليفات ولا تسند أشخاصًا.',
    domains: ['programmes'], permissionHints: ['episode.read', 'production.read'],
    starterPrompts: ['استخرج احتياجات الإنتاج الظاهرة ورتبها قبل تسجيل الحلقة.', 'اقترح نقاط تحضير للضيف اعتمادًا على المعلومات الموجودة في الحلقة.'],
  },
  {
    id: 'supervisor-reports', role: 'Supervisor', label: 'المشرف والتقارير',
    summary: 'يلخص الحالة والمخاطر والنواقص في تقرير قابل للمراجعة.',
    example: 'ينشئ موجز تقدم يميز بين المنجز والمعلق وغير المؤكد.',
    instruction: 'اعمل مشرفًا ومعدّ تقارير. لخّص الحالة الظاهرة مع فصل المنجز والمعلق وغير المؤكد. لا تتخذ قرار اعتماد أو إجراءً نيابة عن المشغّل.',
    domains: ['programmes', 'general'], permissionHints: ['episode.read', 'reports.read'],
    starterPrompts: ['لخص حالة التحضير الظاهرة إلى منجز ومعلق ويحتاج إلى متابعة.', 'أعد تقريرًا موجزًا عن النواقص والمخاطر المذكورة في هذه البيانات.'],
  },
]);

export function getAiWorkspaceAgentProfile(id: AiWorkspaceAgentId): AiWorkspaceAgentProfile | undefined {
  return aiWorkspaceAgentProfiles.find(profile => profile.id === id);
}
