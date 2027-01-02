import { isSettingsSection } from '../shared/settingsNavigation';
import { isNewsDraftRefId } from './newsWorkspace';
import { APP_NAME } from '../shared/brand';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { shiftHandoverPath } from '../shared/shiftHandovers';
import { isMessageEntryAddress, messageEntryPath, splitChatEntryFocus } from '../shared/chat';

/**
 * Screen ⇄ URL mapping for the browser History API: every screen has its own address
 * (/news/<id>, /episodes/<id>, /bulletins/<id>, /settings …), so Back/Forward, reloads,
 * bookmarks and shared links land on the same screen.
 */

export type WorkQueue = 'mine' | 'open' | 'blocked' | 'late';

export const WORK_QUEUE_LABELS: Record<WorkQueue, string> = {
  mine: 'أعمالي الجارية', open: 'الأعمال الجارية', blocked: 'الأعمال المتوقفة', late: 'الأعمال المتأخرة',
};

export const REPORT_SECTION_LABELS = {
  management: 'لوحة الإدارة والتشغيل',
  availability: 'توفر الموظفين',
  custom: 'منشئ التقارير المخصصة',
  quality: 'الرقابة والجودة',
  hr: 'الموارد البشرية',
  'user-usage': 'نشاط المستخدمين',
  'work-log': 'تقارير سجل العمل',
  'work-focus': 'تقرير استخدام المحددات',
  ai: 'استخدام المساعد',
} as const;
export type ReportSection = keyof typeof REPORT_SECTION_LABELS;
export const isReportSection = (value?: string | null): value is ReportSection =>
  !!value && Object.hasOwn(REPORT_SECTION_LABELS, value);

const EPISODE_STAGES = ['plan', 'rundown', 'questions', 'guests', 'script'] as const;
export type EpisodeStage = (typeof EPISODE_STAGES)[number];

export interface EpisodeWorkspaceRoute {
  episodeStage?: EpisodeStage;
  episodeSegmentId?: string;
}

const isEpisodeStage = (value?: string | null): value is EpisodeStage =>
  EPISODE_STAGES.some(stage => stage === value);

export interface RouteState extends EpisodeWorkspaceRoute {
  workQueue?: WorkQueue;
  nav: string;
  newsId?: string | null;
  newsBreaking?: boolean;
  newsDraftId?: string;
  episodeId?: string | null;
  programId?: string | null;
  bulletinId?: string | null;
  bulletinStoryId?: string;
  episodeProgramId?: string | null;
  requestSegmentId?: string;
  airShowId?: string | null;
  /** Item highlighted on a list screen (diary entry, booking, wire). */
  focusId?: string | null;
}

/** Screens whose list highlights an item given in the address. */
const FOCUS_SCREENS = new Set(['help', 'diary', 'bookings', 'wires', 'monitor-room', 'work-projects', 'work-focus', 'work-log', 'work-log-reports', 'cards', 'tasks', 'personal-tasks', 'personal-notes', 'media', 'media-archive', 'media-projects', 'guide', 'trash']);

const clean = (id: string) => encodeURIComponent(id);
const validId = (value?: string | null): value is string => !!value && ENTITY_ID_PATTERN.test(value);

/** Unwrap a push/email link while keeping the destination's query and fragment. */
export function notificationAddress(address: string): string | undefined {
  try {
    const localOrigin = 'https://madar.local';
    const envelope = new URL(address, localOrigin);
    const target = envelope.searchParams.get('open');
    if (!target?.startsWith('/') || target.startsWith('//')) return undefined;
    const destination = new URL(target, localOrigin);
    if (destination.origin !== localOrigin) return undefined;
    const originalKeys = new Set(destination.searchParams.keys());
    for (const [key, value] of envelope.searchParams) {
      if (key !== 'open' && !originalKeys.has(key)) destination.searchParams.append(key, value);
    }
    return destination.pathname + destination.search + (destination.hash || envelope.hash);
  } catch {
    return undefined;
  }
}

export function routeToPath(s: RouteState): string {
  switch (s.nav) {
    case 'tasks':
    case 'cards': {
      const path = s.focusId ? '/' + s.nav + '/' + clean(s.focusId) : '/' + s.nav;
      return s.workQueue ? path + '?queue=' + s.workQueue : path;
    }
    case 'dashboard':
      return '/';
    case 'stories':
      return validId(s.focusId) ? '/stories/' + clean(s.focusId) : '/stories';
    case 'users':
      return s.focusId === 'sessions' ? '/users/sessions' : '/users';
    case 'news-editor': {
      if (s.newsId) return `/news/${clean(s.newsId)}`;
      const query = new URLSearchParams();
      if (s.newsBreaking) query.set('breaking', '1');
      if (isNewsDraftRefId(s.newsDraftId)) query.set('draft', s.newsDraftId);
      return query.size ? '/news/new?' + query : '/news/new';
    }
    case 'episodes':
      return validId(s.episodeProgramId) ? `/episodes?program=${clean(s.episodeProgramId)}` : '/episodes';
    case 'requests': {
      const path = s.focusId ? `/requests/${clean(s.focusId)}` : '/requests';
      return validId(s.requestSegmentId) ? `${path}?segment=${clean(s.requestSegmentId)}` : path;
    }
    case 'on-air':
    case 'studio-screen':
      return validId(s.airShowId) ? `/${s.nav}/${clean(s.airShowId)}` : `/${s.nav}`;
    case 'episode-workspace': {
      if (!s.episodeId) return '/episodes';
      const path = `/episodes/${clean(s.episodeId)}`;
      if (validId(s.episodeSegmentId)) return `${path}/segments/${clean(s.episodeSegmentId)}`;
      return isEpisodeStage(s.episodeStage) ? `${path}?stage=${s.episodeStage}` : path;
    }
    case 'program-detail':
    case 'program_detail':
      return s.programId ? `/programs/${clean(s.programId)}` : '/programs';
    case 'bulletins': {
      if (!s.bulletinId) return '/bulletins';
      const path = `/bulletins/${clean(s.bulletinId)}`;
      return validId(s.bulletinStoryId) ? `${path}?story=${clean(s.bulletinStoryId)}` : path;
    }
    case 'reports':
      return isReportSection(s.focusId) ? '/reports/' + s.focusId : '/reports';
    case 'roster': {
      const target = s.focusId?.startsWith('handover/') ? s.focusId.slice('handover/'.length) : '';
      if (ENTITY_ID_PATTERN.test(target)) return shiftHandoverPath(target);
      return s.focusId === 'handover' ? '/roster/handover' : '/roster';
    }
    case 'work-log':
      // Opening the entry form is a one-shot command, not another page in browser history.
      return s.focusId && s.focusId !== 'new' ? '/work-log/' + clean(s.focusId) : '/work-log';
    case 'work-log-settings':
      return '/settings/work-log';
    case 'settings':
      return s.focusId === 'workLog' ? '/settings/work-log' : isSettingsSection(s.focusId) ? '/settings/' + s.focusId : '/settings';
    case 'media':
      if (s.focusId?.startsWith('storage/')) return '/media/' + s.focusId;
      return s.focusId ? '/media/' + clean(s.focusId) : '/media';
    case 'messages': {
      const { channel, messageId } = splitChatEntryFocus(s.focusId);
      if (channel && messageId) return messageEntryPath(channel, messageId);
      return s.focusId ? `/messages/${clean(s.focusId)}` : '/messages';
    }
    default:
      if (FOCUS_SCREENS.has(s.nav) && s.focusId) return `/${s.nav}/${clean(s.focusId)}`;
      return `/${s.nav}`;
  }
}

function decodePathPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Splits an address into the screen and optional item id ("/news/abc" → news, abc). */
export function parsePath(address: string): {
  view: string; id: string | null; newsBreaking?: boolean; newsDraftId?: string;
  episodeProgramId?: string; requestSegmentId?: string; bulletinStoryId?: string; workQueue?: WorkQueue;
} & EpisodeWorkspaceRoute {
  const withoutHash = address.split('#', 1)[0];
  const question = withoutHash.indexOf('?');
  const path = question < 0 ? withoutHash : withoutHash.slice(0, question);
  const [view = '', rawId = '', rawTarget = '', rawSegmentId = '', ...rest] = path.replace(/^\/+/, '').split('/');
  const id = decodePathPart(rawId);
  const params = new URLSearchParams(question < 0 ? '' : withoutHash.slice(question + 1));
  const queue = params.get('queue');
  if ((view === 'tasks' || view === 'cards') && !rawTarget &&
    (queue === 'mine' || queue === 'open' || queue === 'blocked' || queue === 'late')) {
    return { view, id: id || null, workQueue: queue };
  }
  if (view === 'reports') return { view, id: !rawTarget && !rawSegmentId && !rest.some(Boolean) && isReportSection(id) ? id : null };
  if (view === 'cg-settings' && !id) return { view: 'settings', id: 'cg' };
  if (view === 'settings' && id === 'work-log' && !rawTarget && !rawSegmentId && !rest.some(Boolean)) return { view: 'work-log-settings', id: null };
  if (view === 'settings') return { view, id: !rawTarget && !rawSegmentId && !rest.some(Boolean) && isSettingsSection(id) ? id : null };
  if (view === 'news' && id === 'new' && !rawTarget) {
    const draft = params.get('draft');
    return { view, id, ...(params.get('breaking') === '1' ? { newsBreaking: true } : {}), ...(isNewsDraftRefId(draft) ? { newsDraftId: draft } : {}) };
  }
  const episodeProgramId = params.get('program');
  if (view === 'episodes' && !id && validId(episodeProgramId)) return { view, id: null, episodeProgramId };
  const bulletinStoryId = params.get('story');
  if (view === 'bulletins' && validId(id) && validId(bulletinStoryId)) return { view, id, bulletinStoryId };
  const requestSegmentId = params.get('segment');
  if (view === 'requests' && validId(requestSegmentId)) return { view, id: id || null, requestSegmentId };
  if (view === 'roster' && id === 'handover') {
    const target = decodePathPart(rawTarget);
    if (ENTITY_ID_PATTERN.test(target)) return { view, id: `handover/${target}` };
  }
  if (view === 'episodes' && id && rawTarget === 'segments' && !rest.some(Boolean)) {
    const episodeSegmentId = decodePathPart(rawSegmentId);
    if (ENTITY_ID_PATTERN.test(episodeSegmentId)) return { view, id, episodeSegmentId };
  }
  if (view === 'episodes' && validId(id) && !rawTarget && !rawSegmentId && !rest.some(Boolean)) {
    const [stage, ...duplicates] = params.getAll('stage');
    if (!duplicates.length && isEpisodeStage(stage)) return { view, id, episodeStage: stage };
  }
  if (view === 'media' && id === 'storage' && validId(rawTarget) && !rest.some(Boolean)) {
    const folder = decodePathPart(rawSegmentId);
    if (folder.length <= 1024) return { view, id: 'storage/' + rawTarget + (folder ? '/' + clean(folder) : '') };
  }
  if (view === 'messages' && id && rawTarget === 'entry' && !rest.some(Boolean)) {
    const messageId = decodePathPart(rawSegmentId);
    if (isMessageEntryAddress(id, messageId)) return { view, id: `${id}/entry/${messageId}` };
  }
  return { view: view || 'dashboard', id: id || null };
}

const TITLES: Record<string, string> = {
  'production-center': 'مركز الإنتاج',
  'work-projects': 'المشاريع',
  'work-focus': 'المحددات',
  'work-log': 'سجل العمل',
  'work-log-settings': 'إعدادات سجل العمل',
  'work-log-reports': 'متابعة سجل العمل',
  announcements: 'التعاميم والإعلانات',
  dashboard: 'الرئيسية',
  wires: 'المصادر',
  'monitor-room': 'غرفة المراقبة',
  news: 'الأخبار',
  'news-editor': 'محرر الخبر',
  'news-preparation': 'الإعداد الذكي للأخبار',
  'programmes-preparation': 'الإعداد الذكي للبرامج',
  breaking: 'العاجل والجرافيك',
  bulletins: 'النشرات',
  stories: 'التغطيات',
  diary: 'أجندة التغطية',
  programs: 'البرامج',
  'program-detail': 'البرنامج',
  episodes: 'الحلقات',
  'episode-workspace': 'مساحة عمل الحلقة',
  calendar: 'جدول البث',
  'work-calendar': 'تقويم العمل',
  hr: 'الموارد البشرية',
  guests: 'الضيوف',
  'on-air': 'وضع الهواء',
  'studio-screen': 'شاشة الاستديو',
  'prompter-control': 'ملقّن مدار',
  'studio-apps': 'تطبيقات الاستوديو',
  wallboard: 'شاشة غرفة الأخبار',
  media: 'مكتبة الوسائط',
  'media-storage': 'مجلدات التخزين',
  'media-archive': 'الأرشيف',
  'media-projects': 'مشاريع المونتاج',
  messages: 'المراسلات',
  'personal-notes': 'ملاحظاتي',
  'personal-tasks': 'مهامي الشخصية',
  cards: 'التكليفات',
  workload: 'الأعباء والأداء',
  requests: 'طلبات الأقسام',
  tasks: 'المهام',
  bookings: 'حجز الموارد',
  roster: 'جدول الدوام',
  'my-roster': 'جدول دوامي',
  reports: 'التقارير',
  audit: 'سجل التدقيق',
  trash: 'سلة المحذوفات',
  users: 'المستخدمون والصلاحيات',
  settings: 'الإعدادات',
  database: 'قاعدة البيانات',
  tests: 'تشخيص وحالة النظام',
  alerts: 'تنبيهاتي',
  help: 'المساعدة',
  guide: 'دليل الاستخدام',
  'whats-new': 'ما الجديد',
};

export const APP_TITLE = APP_NAME;

/** Browser tab title: the item's name when known, then the screen, then the app. */
export function screenTitle(nav: string, itemTitle?: string | null): string {
  const screen = Object.hasOwn(TITLES, nav) ? TITLES[nav] : '';
  return [itemTitle, screen, APP_TITLE].filter(Boolean).join(' · ');
}

/** Screens the address may name; anything else falls back to the dashboard. */
export function isKnownScreen(view: string): boolean {
  return Object.hasOwn(TITLES, view) || view === 'program_detail';
}

/** Non-routing query parameters and anchors can coexist with a screen address. */
export function sameScreenAddress(current: string, target: string): boolean {
  if (current.split(/[?#]/, 1)[0] !== target.split(/[?#]/, 1)[0]) return false;
  const left = parsePath(current);
  const right = parsePath(target);
  return left.newsBreaking === right.newsBreaking && left.newsDraftId === right.newsDraftId &&
    left.workQueue === right.workQueue && left.episodeProgramId === right.episodeProgramId &&
    left.episodeStage === right.episodeStage &&
    left.requestSegmentId === right.requestSegmentId && left.bulletinStoryId === right.bulletinStoryId;
}
