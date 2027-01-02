import { assistantQuestion } from './assistantSurfaces';
export { personalReportQuestion, teamReportQuestion } from './assistantSurfaces';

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
const inventories = {
  'مشاريعي': 'projects', 'طلبات الاقسام': 'requests', 'البرامج': 'programs',
  'الحلقات': 'episodes', 'النشرات': 'bulletins', 'ملفات المكتبه': 'media',
} as const;

// Keep qualifiers intact. In particular, never replace a date alias inside a station or department name.
function reportSubject(text: string) {
  const normalized = assistantQuestion(text);
  const command = normalized
    .replace(/^(?:ما هي|ماذا|ما|شو هي|شو|ايش|كم عدد|عدد|كم|اعرض لي|اعرض|لخص|ملخص|وريني|توريني|فرجيني|اعطيني) /, '')
    .replace(/^(?:انجزت|انجاز سجلت|انجاز عندي)(?= |$)/, 'انجازاتي')
    .replace(/^انجز (الفريق|فريقي)(?= |$)/, 'انجازات $1')
    .replace(/^(?:مناوبه|ورديه) (?:عندي|الي)(?= |$)/, 'مناوباتي')
    .replace(/^طلب اجازه (?:قدمت|عندي)(?= |$)/, 'طلبات اجازاتي');
  return { normalized, command };
}

const periodAliases: Record<string, string> = {
  'مبارح': 'امس', 'امبارح': 'امس', 'البارحه': 'امس',
  'هالاسبوع': 'هذا الاسبوع', 'هالشهر': 'هذا الشهر',
  'الاسبوع اللي فات': 'الاسبوع الماضي', 'الشهر اللي فات': 'الشهر الماضي',
  'الاسبوع الفايت': 'الاسبوع الماضي', 'الشهر الفايت': 'الشهر الماضي',
};
const dated = new RegExp('^(.*) (اليوم|امس|هذا الاسبوع|الاسبوع الحالي|الاسبوع الماضي|هذا الشهر|الشهر الحالي|الشهر الماضي|' +
  Object.keys(periodAliases).join('|') + ')( في (?:محطه|قسم) .+)?$');

/** Same read grammar in the composer and on the server. Never infer a wider scope from an unmatched phrase. */
export function assistantReportQuery(text: unknown) {
  if (typeof text !== 'string' || text.length > 160) return;
  const { normalized, command } = reportSubject(text);
  const catalog = /^(?:كم عدد|عدد|ملخص) (.+)$/.exec(normalized)?.[1];
  if (catalog && Object.hasOwn(inventories, catalog)) {
    return { topic: 'inventory' as const, collection: inventories[catalog as keyof typeof inventories] };
  }
  if (/^توفر الموظفين(?: الان)?$/.test(command)) return { topic: 'availability' as const };
  const match = dated.exec(command);
  if (!match) return;
  const [, prefix, phrase, suffix = ''] = match;
  const period = periodAliases[phrase] ?? phrase;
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
  const { normalized, command: subject } = reportSubject(text.slice(0, 320));
  return /^(?:انجزت|انجازاتي|انجازات (?:الفريق|فريقي|قسم|محطه)|(?:طلبات )?اجازاتي|مناوباتي|وردياتي|جدول دوامي|توفر الموظفين)(?: |$)/.test(subject) ||
    Object.keys(topics).some(key => key.startsWith('تقرير ') && (subject === key || subject.startsWith(key + ' '))) ||
    normalized !== subject && Object.keys(inventories).some(key => subject === key || subject.startsWith(key + ' '));
}
