import { matchesRecordQuery } from './search';
import { ENTITY_ID_PATTERN } from './collections';

/**
 * Quick-access data for the unified search (Ctrl+K): records the user opened recently, and the
 * screens and actions it can jump to without typing a full search.
 */

export type RecentKind = 'news' | 'program' | 'episode' | 'guest' | 'task' | 'bulletin' | 'card' | 'story';

export interface RecentEntry {
  kind: RecentKind;
  id: string;
}

export const RECENT_LIMIT = 8;
const KINDS: RecentKind[] = ['news', 'program', 'episode', 'guest', 'task', 'bulletin', 'card', 'story'];

/** Moves an entry to the front (replacing an older copy of the same record) and caps the list. */
export function pushRecent(list: RecentEntry[], entry: RecentEntry, limit = RECENT_LIMIT): RecentEntry[] {
  return sanitizeRecent([entry, ...list], limit);
}

/** Accepts only well-formed entries, so a corrupted or older browser value never breaks the dialog. */
export function sanitizeRecent(value: unknown, limit = RECENT_LIMIT): RecentEntry[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: RecentEntry[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const { kind, id } = raw as Record<string, unknown>;
    if (!KINDS.includes(kind as RecentKind) || !recentRecordId(id)) continue;
    const key = `${kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: kind as RecentKind, id });
    if (out.length >= limit) break;
  }
  return out;
}

function recentRecordId(id: unknown): id is string {
  return typeof id === 'string' && ENTITY_ID_PATTERN.test(id) && id !== 'new' && !id.startsWith('assign:') && !id.startsWith('draft-');
}

const RECENT_ROUTE_KINDS: Partial<Record<string, RecentKind>> = {
  'news-editor': 'news', 'program-detail': 'program', 'episode-workspace': 'episode',
  tasks: 'task', bulletins: 'bulletin', cards: 'card', stories: 'story',
};

/** Only settled record screens are tracked. In-app actions and routes with no record are not. */
export function recentRefForScreen(screen: string, id: unknown): RecentEntry | null {
  const kind = Object.hasOwn(RECENT_ROUTE_KINDS, screen) ? RECENT_ROUTE_KINDS[screen] : undefined;
  return kind && recentRecordId(id) ? { kind, id } : null;
}

export function visibleRecent(entries: RecentEntry[], currentTitle: (entry: RecentEntry) => string | null) {
  return entries.flatMap(entry => {
    const title = currentTitle(entry);
    return title === null ? [] : [{ ...entry, title }];
  });
}

export interface QuickScreen {
  nav: string;
  label: string;
  /** Extra words people type for this screen. */
  keywords?: string;
  /** Permission needed to see it (the server enforces this too). */
  permission?: string;
  /** Any of these permissions lets the user open the screen. */
  anyPermission?: readonly string[];
}

/** Screens reachable from the search, in sidebar order. */
export const QUICK_SCREENS: QuickScreen[] = [
  { nav: 'work-projects',label:'المشاريع',keywords:'مشروع فريق كانبان',permission:'projects.view' },
  { nav: 'production-center', label: 'مركز الإنتاج', keywords: 'متابعة المخرجات والمواعيد والمراحل', anyPermission: ['news.view','rundown.view','bulletins.view','bulletins.edit','bulletins.manage','bulletins.approve','bulletins.import_excel','episodes.view','episodes.create','episodes.edit','programs.view','programs.manage','tasks.view','cards.view','requests.create','requests.manage','media.view'] },
  { nav: 'work-calendar', label: 'تقويم العمل', keywords: 'مواعيد عملي يوم أسبوع شهر calendar' },
  { nav: 'dashboard', label: 'الرئيسية', keywords: 'لوحة القيادة عملي' },
  { nav: 'monitor-room', label: 'غرفة المراقبة', keywords: 'رصد قنوات بث مباشر خلاصات rss', permission: 'news.view' },
  { nav: 'wires', label: 'المصادر', keywords: 'برقيات وكالات rss خلاصات', permission: 'news.view' },
  { nav: 'news-preparation', label: 'مركز الأخبار الذكي', keywords: 'غرفة الأخبار مساعد تحريري ذكاء اصطناعي مقترحات', permission: 'news.view' },
  { nav: 'news', label: 'الأخبار', keywords: 'غرفة الأخبار', permission: 'news.view' },
  { nav: 'breaking', label: 'العاجل والجرافيك', keywords: 'خبر عاجل جرافيك cg شريط موجز لقطة البث', anyPermission: ['news.view', 'news.breaking_request', 'news.breaking_push'] },
  { nav: 'bulletins', label: 'النشرات', keywords: 'رانداون النشرة', anyPermission: ['rundown.view', 'bulletins.view', 'bulletins.edit', 'bulletins.manage', 'bulletins.approve', 'bulletins.import_excel'] },
  { nav: 'stories', label: 'التغطيات', permission: 'news.view' },
  { nav: 'diary', label: 'أجندة التغطية', keywords: 'الاحداث' },
  { nav: 'programmes-preparation', label: 'مركز البرامج الذكي', keywords: 'الحلقات أسئلة ضيوف ذكاء اصطناعي مقترحات', anyPermission: ['programs.view', 'rundown.view', 'episodes.view', 'episodes.create', 'episodes.edit'] },
  { nav: 'programs', label: 'البرامج', anyPermission: ['programs.view', 'programs.manage'] },
  { nav: 'episodes', label: 'الحلقات', anyPermission: ['programs.view', 'rundown.view', 'episodes.view', 'episodes.create', 'episodes.edit'] },
  { nav: 'calendar', label: 'جدول البث', keywords: 'التقويم' },
  { nav: 'guests', label: 'الضيوف', anyPermission: ['guests.view', 'guests.manage'] },
  { nav: 'on-air', label: 'وضع الهواء', keywords: 'بث مباشر' },
  { nav: 'studio-screen', label: 'شاشة الاستديو' },
  { nav: 'prompter-control', label: 'ملقّن مدار', keywords: 'الملقن التلقين الأوتوكيو المذيع prompter autocue', permission: 'rundown.view' },
  { nav: 'studio-apps', label: 'تطبيقات الاستوديو', keywords: 'تطبيقات الاستديو تنزيل برامج ويندوز كنترول الجرافيك الملقن تشغيل الوسائط studio apps playout graphics prompter', permission: 'rundown.view' },
  { nav: 'wallboard', label: 'شاشة غرفة الأخبار', keywords: 'عرض الجدار wallboard', permission: 'news.view' },
  { nav: 'media', label: 'مكتبة الوسائط', keywords: 'صور فيديو', anyPermission: ['media.view', 'media.upload'] },
  { nav: 'media-storage', label: 'مجلدات التخزين', keywords: 'مستكشف الملفات وجهات FTP FTPS SMB Drive Dropbox', permission: 'media.view' },
  { nav: 'media-archive', label: 'الأرشيف', keywords: 'أرشيف الوسائط MediaDB Dropbox تفريغ', permission: 'media.view' },
  { nav: 'media-projects', label: 'مشاريع المونتاج', keywords: 'قص فيديو خط زمني مشروع', permission: 'media.view' },
  { nav: 'messages', label: 'المراسلات', keywords: 'رسائل محادثة مجموعات دردشة قنوات' },
  { nav: 'cards', label: 'التكليفات', keywords: 'تكليف تسليم محطات متابعة اليوم', permission: 'cards.view' },
  { nav: 'requests', label: 'طلبات الأقسام' },
  { nav: 'tasks', label: 'المهام', anyPermission: ['tasks.view', 'tasks.create_assign'] },
  { nav: 'bookings', label: 'حجز الموارد' },
  { nav: 'my-roster', label: 'جدول دوامي', keywords: 'عملي ساعات دوام مناوباتي وردياتي' },
  { nav: 'roster', label: 'جدول الدوام', keywords: 'المناوبات الورديات' },
  { nav: 'hr', label: 'الموارد البشرية', keywords: 'الموظفون الإجازات الأرصدة التغطية', permission: 'hr.view' },
  { nav: 'work-focus', label: 'المحددات', keywords: 'محدد أهداف أولويات خطة عمل' },
  { nav: 'work-log', label: 'سجل العمل', permission: 'tasks.view', keywords: 'إنجاز تسجيل يومي' },
  { nav: 'work-log-reports', label: 'متابعة سجل العمل', permission: 'tasks.view', keywords: 'إحصائيات إنجاز تقارير الأقسام' },
  { nav: 'announcements', label: 'التعاميم والإعلانات', keywords: 'إعلان تعميم إدارة' },
  { nav: 'workload', label: 'الأعباء والأداء', keywords: 'ملف انجاز تسليم المناوبة المحطات انتاج' },
  { nav: 'reports', label: 'التقارير', keywords: 'احصائيات استخدام المساعد الذكاء الاصطناعي', anyPermission: ['reports.export', 'reports.view_admin'] },
  { nav: 'trash', label: 'سلة المحذوفات' },
  { nav: 'audit', label: 'سجل التدقيق', permission: 'audit.view' },
  { nav: 'tests', label: 'تشخيص وحالة النظام', keywords: 'مراقبة اختبار فحص جاهزية', permission: 'system.database_manage' },
  { nav: 'users', label: 'المستخدمون والصلاحيات', keywords: 'الادوار', permission: 'users.view' },
  { nav: 'settings', label: 'الإعدادات', permission: 'system.settings' },
  { nav: 'alerts', label: 'تنبيهاتي', keywords: 'إشعارات تنبيهات ساعات الهدوء كلمات المتابعة' },
  { nav: 'work-log-settings', label: 'إعدادات سجل العمل', permission: 'tasks.view', keywords: 'قوالب نماذج مهلة صلاحيات' },
  { nav: 'help', label: 'المساعدة', keywords: 'دليل أكاديمية مدار تمارين تدريب' },
  { nav: 'guide', label: 'دليل الاستخدام', keywords: 'دليل شرح تعليمات كيف' },
  { nav: 'whats-new', label: 'ما الجديد', keywords: 'الاصدار' },
  { nav: 'personal-notes', label: 'ملاحظاتي', keywords: 'ملاحظات شخصية دفتر notes' },
  { nav: 'personal-tasks', label: 'مهامي الشخصية', keywords: 'مهمة موعد تذكير شخصية reminders' },
];

/** Permission a screen needs, shared by the sidebar and the search. */
export function screenPermission(nav: string): string | undefined {
  return QUICK_SCREENS.find((s) => s.nav === nav)?.permission;
}

/** Whether a user's permissions allow opening a screen entry. */
export function screenAllows(nav: string, can: (permission: string) => boolean): boolean {
  const entry = QUICK_SCREENS.find((s) => s.nav === nav);
  if (!entry) return true;
  if (entry.permission && !can(entry.permission)) return false;
  if (entry.anyPermission && !entry.anyPermission.some((p) => can(p))) return false;
  return true;
}

/** Screens the user may open whose name or keywords match the query (all of them when it is empty). */
export function matchScreens(query: string, can: (permission: string) => boolean): QuickScreen[] {
  return QUICK_SCREENS.filter((s) => screenAllows(s.nav, can) && matchesRecordQuery(query, s.nav, s.label, s.keywords));
}

export const SHORTCUT_LIMIT = 8;

/** Browser storage may be stale or malformed. Only known, unique screen IDs are retained. */
export function sanitizeScreenShortcuts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const known = new Set(QUICK_SCREENS.map((screen) => screen.nav));
  return [...new Set(value.filter((nav): nav is string => typeof nav === 'string' && known.has(nav)))].slice(0, SHORTCUT_LIMIT);
}
