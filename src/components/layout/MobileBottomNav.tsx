import React from 'react';
import { Briefcase, CheckSquare, Film, Home, Inbox, Menu, MessageSquare, Newspaper, NotebookPen, Radio, Tv } from 'lucide-react';
import { RbacService } from '../../services/rbacService';
import { useSectionOrder } from '../../hooks/useSectionOrder';
import { canRequestBreaking } from '../../shared/newsWorkflow';
import type { User } from '../../types';

interface MobileBottomNavProps {
  currentUser: User;
  activeNav: string;
  onNavigate: (navId: string) => void;
  onOpenMenu: () => void;
  badgeCounts?: Partial<Record<string, number>>;
  inert?: boolean;
}

interface NavItem {
  id: string;
  label: string;
  Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  match?: string[];
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  currentUser,
  activeNav,
  onNavigate,
  onOpenMenu,
  badgeCounts = {},
  inert = false,
}) => {
  const canOpen = (screen: string) => RbacService.canOpenScreen(currentUser, screen);
  // Below 360px, seven 44px touch targets plus the 52px notes dock cannot fit.
  const [compact, setCompact] = React.useState(() => window.innerWidth < 360);
  React.useEffect(() => {
    const query = window.matchMedia('(max-width: 359px)');
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  const items: NavItem[] = [
    { id: 'dashboard', label: 'عملي', Icon: Home, match: ['dashboard'] },
  ];
  const pushUnique = (item: NavItem) => {
    if (items.length < 4 && !items.some((existing) => existing.id === item.id)) {
      items.push(item);
    }
  };

  const domainItems: Record<string, NavItem> = {
    newsroom: { id: 'news', label: 'الأخبار', Icon: Newspaper, match: ['news', 'news-preparation', 'news-editor', 'breaking', 'wires', 'monitor-room', 'stories', 'diary'] },
    programs: { id: 'episodes', label: 'الحلقات', Icon: Tv, match: ['episodes', 'programmes-preparation', 'episode-workspace', 'programs', 'program-detail', 'calendar', 'guests'] },
    air: { id: 'on-air', label: 'الهواء', Icon: Radio, match: ['on-air', 'studio-screen', 'wallboard', 'bulletins'] },
    resources: { id: 'media', label: 'الوسائط', Icon: Film, match: ['media', 'media-storage', 'media-archive', 'media-projects', 'bookings'] },
  };
  const order = useSectionOrder(currentUser).order.filter((id) => id in domainItems);
  for (const domain of order) {
    const candidate = domainItems[domain];
    if (canOpen(candidate.id)) {
      pushUnique(candidate);
      break;
    }
  }

  if (canOpen('messages')) {
    pushUnique({ id: 'messages', label: 'المراسلات', Icon: MessageSquare, match: ['messages'] });
  } else if (canOpen('cards')) {
    pushUnique({ id: 'cards', label: 'التكليفات', Icon: Briefcase, match: ['cards'] });
  } else if (canOpen('requests')) {
    pushUnique({ id: 'requests', label: 'الطلبات', Icon: Inbox, match: ['requests'] });
  }

  if (canOpen('tasks')) {
    pushUnique({ id: 'tasks', label: 'المهام', Icon: CheckSquare, match: ['tasks', 'personal-tasks'] });
  } else if (canOpen('bulletins')) {
    pushUnique({ id: 'bulletins', label: 'النشرات', Icon: Radio, match: ['bulletins'] });
  } else if (canOpen('cards')) {
    pushUnique({ id: 'cards', label: 'التكليفات', Icon: Briefcase, match: ['cards'] });
  }

  const logTarget = canOpen('work-log') ? 'work-log' : canOpen('work-log-reports') ? 'work-log-reports' : null;
  if (canOpen('news') && canRequestBreaking(permission => RbacService.hasPermission(currentUser, permission))) {
    items.push({ id: 'news/new?breaking=1', label: 'بلاغ ميداني', Icon: Radio });
  }
  if (logTarget) items.push({ id: logTarget, label: 'سجل العمل', Icon: NotebookPen, match: ['work-log', 'work-log-reports'] });
  // Keep the direct field action. The general section is still available in More.
  if (compact && items.length > 5) items.splice(1, 1);

  return (
    <nav
      aria-label="التنقل السفلي السريع"
      inert={inert || undefined}
      className="workspace-mobile-nav relative md:hidden shrink-0 z-30 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom,0px)] no-print"
    >
      <div className="grid grid-flow-col auto-cols-fr items-stretch">
        {items.map(({ id, label, Icon, match }) => {
          const isActive = match ? match.includes(activeNav) : activeNav === id;
          const count = badgeCounts[id] ?? 0;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onNavigate(id)}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-2xs transition-colors ${
                isActive ? 'text-blue-800 bg-blue-50 font-bold' : 'text-slate-600 hover:text-slate-900 font-medium'
              }`}
            >
              {isActive && (
                <span className="absolute top-0 inset-x-3 h-0.5 rounded-b bg-blue-600" aria-hidden="true" />
              )}
              <span className="relative inline-flex items-center justify-center">
                <Icon className="w-5 h-5 shrink-0" aria-hidden={true} />
                {count > 0 && (
                  <span className="absolute -top-1.5 -start-2.5 min-w-4 h-4 px-1 rounded-full bg-blue-600 text-white text-[10px] font-bold leading-4 text-center tabular-nums">
                    {count > 99 ? '99+' : count}
                  </span>
                )}
              </span>
              {id === 'messages' ? (
                <>
                  <span className="max-w-full truncate max-[384px]:sr-only">{label}</span>
                  <span aria-hidden="true" className="hidden max-[384px]:block">رسائل</span>
                </>
              ) : <span className="max-w-full truncate">{label}</span>}
            </button>
          );
        })}

        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="المزيد من الصفحات"
          className="relative flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-2xs font-medium text-slate-600 hover:text-slate-900 transition-colors"
        >
          <Menu className="w-5 h-5 shrink-0" aria-hidden={true} />
          <span className="max-w-full truncate">المزيد</span>
        </button>
      </div>
    </nav>
  );
};
