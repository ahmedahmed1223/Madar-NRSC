/**
 * The navigation rail: which sections exist, which screens each holds, and in what order a given
 * colleague sees them. «عملي» (my messages, tasks, cards and requests) always comes first; then the
 * colleague's own domain (newsroom, programmes, air, resources), and administration last for
 * everyone but managers. Shared by the sidebar and its tests.
 */
import { departmentIdOf } from './departments';

export type NavSectionId = 'work' | 'newsroom' | 'programs' | 'air' | 'resources' | 'graphics' | 'admin' | 'archive' | 'system' | 'help';

// Narrow media destinations, not separately assignable screens.
export const GRAPHICS_STUDIO_NAV = 'media/graphics-studio';
export const GRAPHICS_CONTROL_NAV = 'media/graphics-control';
export const STAFF_NAV = 'reports/availability';
export const AUTO_GRAPHICS_NAV = 'media/auto-graphics';
export const GRAPHICS_ROUTES = [GRAPHICS_STUDIO_NAV, GRAPHICS_CONTROL_NAV, AUTO_GRAPHICS_NAV] as const;

// The standard simple menu exposes work and its delegated supervision routes;
// the caller's existing permission check always takes precedence.
const SIMPLE_NAV_ITEMS = new Set(['hr', 'work-projects', 'production-center', 'work-log', 'work-log-reports', 'work-focus', 'my-roster', 'work-calendar', 'tasks', 'personal-tasks', 'messages', 'announcements', 'prompter-control', 'studio-apps', 'media-storage', 'media-archive', 'media-projects', STAFF_NAV, ...GRAPHICS_ROUTES, 'help']);
export function isSimpleNavItem(id: string, allowed: boolean, active = false): boolean {
  return allowed && (active || SIMPLE_NAV_ITEMS.has(id));
}
export function visibleSavedShortcuts(saved: string[] | null, canOpen: (id: string) => boolean): string[] | null {
  if (!saved) return null;
  const canonical = saved.map(id => id === 'reports/work-log' ? 'work-log-reports' : id);
  return [...new Set(canonical.filter(canOpen))];
}


export interface NavSection {
  id: NavSectionId;
  label: string;
  /** Screens in display order. */
  items: string[];
}

export const NAV_SECTIONS: Record<NavSectionId, NavSection> = {
  work: { id: 'work', label: 'عملي', items: ['work-log', 'work-focus', 'work-calendar', 'my-roster', 'production-center', 'work-projects', 'messages', 'tasks', 'personal-tasks', 'cards', 'requests', 'personal-notes', 'announcements'] },
  newsroom: { id: 'newsroom', label: 'غرفة الأخبار', items: ['news-preparation', 'news', 'wires', 'monitor-room', 'breaking', 'bulletins', 'stories', 'diary'] },
  programs: { id: 'programs', label: 'البرامج', items: ['programmes-preparation', 'episodes', 'programs', 'calendar', 'guests'] },
  air: { id: 'air', label: 'الهواء والاستديو', items: ['on-air', 'studio-screen', 'prompter-control', 'studio-apps', 'wallboard'] },
  resources: { id: 'resources', label: 'الوسائط والموارد', items: ['media', 'media-storage', 'media-archive', 'media-projects', 'bookings'] },
  graphics: { id: 'graphics', label: 'جرافيك مدار', items: [] },
  admin: { id: 'admin', label: 'المتابعة الإدارية', items: ['work-log-reports', 'workload', 'roster', 'hr', 'reports'] },
  archive: { id: 'archive', label: 'الاستعادة', items: ['trash'] },
  system: { id: 'system', label: 'إدارة النظام', items: ['settings', 'work-log-settings', 'users', 'audit', 'tests'] },
  help: { id: 'help', label: 'المساعدة', items: ['help', 'guide', 'whats-new'] },
};

type Domain = 'newsroom' | 'programs' | 'air' | 'resources';

/** Each job's own domain first, the rest by how often that job reaches for it. */
const DOMAIN_ORDER: Record<string, Domain[]> = {
  newsroom: ['newsroom', 'programs', 'resources', 'air'],
  programs: ['programs', 'air', 'newsroom', 'resources'],
  air: ['air', 'programs', 'newsroom', 'resources'],
  resources: ['resources', 'newsroom', 'programs', 'air'],
};

/** Roles whose daily work is following others: administration comes right after «عملي». */
const MANAGER_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'MAIN_STATION_MANAGER', 'GENERAL_MANAGER', 'STATION_MANAGER']);

const ROLE_DOMAIN: Record<string, keyof typeof DOMAIN_ORDER> = {
  EDITOR: 'newsroom',
  JOURNALIST: 'newsroom',
  REPORTER: 'newsroom',
  REPORTS_EDITOR: 'newsroom',
  MONITOR: 'newsroom',
  QUALITY: 'newsroom',
  PRODUCER: 'programs',
  PREPARER: 'programs',
  PRESENTER: 'programs',
  DIRECTOR: 'air',
  CREW: 'air',
  MONTAGE: 'resources',
  MEDIA: 'resources',
};

/** For roles the app does not know (custom roles), the colleague's department says what they do. */
const DEPARTMENT_DOMAIN: Record<string, keyof typeof DOMAIN_ORDER> = {
  newsroom: 'newsroom',
  field: 'newsroom',
  monitoring: 'newsroom',
  quality: 'newsroom',
  reports: 'newsroom',
  production: 'programs',
  presenters: 'programs',
  direction: 'air',
  control: 'air',
  studio: 'air',
  audio: 'air',
  lighting: 'air',
  montage: 'resources',
  graphics: 'resources',
  archive: 'resources',
};

interface NavUser {
  role?: string;
  departmentId?: string;
  department?: string;
}

/** The sections a colleague sees, in order. */
export function sectionOrderFor(user: NavUser | null | undefined): NavSectionId[] {
  const role = user?.role || '';
  const domain = ROLE_DOMAIN[role] || DEPARTMENT_DOMAIN[departmentIdOf(user || null)] || 'newsroom';
  const domains = DOMAIN_ORDER[domain].flatMap<NavSectionId>(id => id === 'resources' ? [id, 'graphics'] : [id]);
  return MANAGER_ROLES.has(role) ? ['work', 'admin', ...domains, 'archive', 'system', 'help'] : ['work', ...domains, 'admin', 'archive', 'system', 'help'];
}

export function mergeSectionOrder(defaults: NavSectionId[], saved: unknown): NavSectionId[] {
  const chosen = Array.isArray(saved) ? saved.filter((id): id is NavSectionId => defaults.includes(id)) : [];
  if (defaults.includes('graphics') && chosen.includes('resources') && !chosen.includes('graphics')) {
    chosen.splice(chosen.indexOf('resources') + 1, 0, 'graphics');
  }
  return [...new Set([...chosen, ...defaults])];
}

/** The section that holds a screen (pages inside a screen follow it). */
export function sectionOfScreen(nav: string): NavSectionId | undefined {
  if (nav === STAFF_NAV) return 'admin';
  if (GRAPHICS_ROUTES.some(route => nav === route)) return 'graphics';
  const screen = { 'news-editor': 'news', 'episode-workspace': 'episodes', 'program-detail': 'programs', program_detail: 'programs', database: 'settings', alerts: 'settings' }[nav] || nav;
  return (Object.keys(NAV_SECTIONS) as NavSectionId[]).find((id) => NAV_SECTIONS[id].items.includes(screen));
}

/** Sections folded the first time a colleague opens the app: everything after their two main domains. */
export function defaultFolded(order: NavSectionId[]): NavSectionId[] {
  const open = new Set<NavSectionId>(['work', ...order.filter((id) => id !== 'work' && id !== 'help').slice(0, 2)]);
  return order.filter((id) => !open.has(id));
}
