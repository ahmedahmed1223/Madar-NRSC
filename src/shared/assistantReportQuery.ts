import { normalizeSearchText } from './arabicSearch';

const topics = {
  'انجازاتي': 'personal',
  'انجازات': 'workLog',
  'تقرير المهام والتكليفات': 'tasks',
  'تقرير الانتاج الاعلامي': 'production',
  'تقرير الدوام': 'roster',
  'تقرير نشاط المستخدمين': 'usage',
  'تقرير استخدام الوحدات': 'usage',
  'تقرير استخدام وحدات مدار': 'usage',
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
  const command = normalized.replace(/^(?:ما هي|ماذا|ما|كم عدد|عدد|كم|اعرض لي|اعرض|لخص) /, '')
    .replace(/^انجزت /, 'انجازاتي ');
  const catalog = /^(?:كم عدد|عدد|ملخص) (.+)$/.exec(normalized)?.[1];
  if (catalog && Object.hasOwn(inventories, catalog)) {
    return { topic: 'inventory' as const, collection: inventories[catalog as keyof typeof inventories] };
  }
  if (/^توفر الموظفين(?: الان)?$/.test(command)) return { topic: 'availability' as const };
  const match = /^(.*) (اليوم|امس|هذا الاسبوع|الاسبوع الحالي|الاسبوع الماضي|هذا الشهر|الشهر الحالي|الشهر الماضي)( في (?:محطه|قسم) .+)?$/.exec(command);
  if (!match) return;
  const [, prefix, period, suffix = ''] = match;
  const subject = prefix.replace(/ (?:خلال|في)$/, '') + suffix;
  const [inventoryName, station, ...extra] = subject.split(' في محطه ');
  if (!extra.length && Object.hasOwn(inventories, inventoryName)) {
    const collection = inventories[inventoryName as keyof typeof inventories];
    if (collection !== 'projects') return { topic: 'inventory' as const, collection, window: period, station };
  }
  if (/^(?:طلبات )?اجازاتي$/.test(subject)) return { topic: 'myLeaves' as const, window: period };
  if (/^(?:مناوباتي|وردياتي|جدول دوامي)$/.test(subject)) return { topic: 'myShifts' as const, window: period };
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

// A report with an unsupported qualification must not silently become a model or web request.
export function localReportRequest(text: string) {
  if (assistantReportQuery(text)) return true;
  const normalized = normalizeSearchText(text.slice(0, 320));
  const subject = normalized.replace(/^(?:ما هي|ماذا|ما|كم عدد|عدد|كم|اعرض لي|اعرض|لخص|ملخص) /, '');
  return /^(?:انجزت|انجازاتي|انجازات (?:الفريق|فريقي|قسم|محطه)|(?:طلبات )?اجازاتي|مناوباتي|وردياتي|جدول دوامي|توفر الموظفين)(?: |$)/.test(subject) ||
    Object.keys(topics).some(key => key.startsWith('تقرير ') && (subject === key || subject.startsWith(key + ' '))) ||
    normalized !== subject && Object.keys(inventories).some(key => subject === key || subject.startsWith(key + ' '));
}
