import { normalizeSearchText } from './arabicSearch';

const topics = {
  'انجازاتي': 'personal',
  'انجازات': 'workLog',
  'تقرير المهام والتكليفات': 'tasks',
  'تقرير الانتاج الاعلامي': 'production',
  'تقرير الدوام': 'roster',
  'تقرير تشغيل العاجل والجرافيك': 'graphics',
} as const;
export const personalReportQuestion = 'ما إنجازاتي هذا الأسبوع؟';
export const teamReportQuestion = 'ما إنجازات الفريق هذا الأسبوع؟';
const inventories = {
  'مشاريعي': 'projects', 'طلبات الاقسام': 'requests', 'البرامج': 'programs',
  'الحلقات': 'episodes', 'النشرات': 'bulletins', 'ملفات المكتبه': 'media',
} as const;

/** Same finite read grammar in the composer and on the server. Never infer a wider scope from an unmatched phrase. */
export function assistantReportQuery(text: unknown) {
  if (typeof text !== 'string' || text.length > 160) return;
  const normalized = normalizeSearchText(text);
  const command = normalized.replace(/^(?:ما هي|ما|كم عدد|كم|اعرض لي|اعرض|لخص) /, '');
  const catalog = /^(?:كم عدد|عدد|ملخص) (.+)$/.exec(normalized)?.[1];
  if (catalog && Object.hasOwn(inventories, catalog)) {
    return { topic: 'inventory' as const, collection: inventories[catalog as keyof typeof inventories] };
  }
  if (/^توفر الموظفين(?: الان)?$/.test(command)) return { topic: 'availability' as const };
  const match = /^(.*) (اليوم|امس|هذا الاسبوع|الاسبوع الحالي|الاسبوع الماضي|هذا الشهر|الشهر الحالي|الشهر الماضي)( في (?:محطه|قسم) .+)?$/.exec(command);
  if (!match) return;
  const [, prefix, period, suffix = ''] = match;
  const subject = prefix + suffix;
  for (const [key, topic] of Object.entries(topics)) {
    if (subject !== key && !subject.startsWith(key + ' ')) continue;
    const restriction = subject.slice(key.length).trim();
    if (topic === 'personal' && restriction || topic === 'workLog' && !restriction) return;
    const scope = restriction.replace(/^(?:الفريق|فريقي)(?: |$)/, '').replace(/^في /, '');
    const names = /^(?:قسم (.+?) في محطه (.+)|محطه (.+?) في قسم (.+)|محطه (.+)|قسم (.+))$/.exec(scope);
    if (scope && !names) return;
    return { topic, period, station: names?.[2] || names?.[3] || names?.[5], department: names?.[1] || names?.[4] || names?.[6] };
  }
}
export type AssistantReportQuery = NonNullable<ReturnType<typeof assistantReportQuery>>;
