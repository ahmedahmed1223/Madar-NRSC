import React from 'react';
import { CheckSquare, ClipboardList, Home, Menu, Newspaper, Radio } from 'lucide-react';
import { RbacService } from '../../services/rbacService';
import type { User } from '../../types';

interface MobileBottomNavProps {
  currentUser: User;
  activeNav: string;
  onNavigate: (navId: string) => void;
  onOpenMenu: () => void;
  badgeCounts?: Partial<Record<string, number>>;
  inert?: boolean;
  notesSlotRef?: React.Ref<HTMLDivElement>;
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
  notesSlotRef,
}) => {
  const canOpen = (screen: string) => RbacService.canOpenScreen(currentUser, screen);

  const items: NavItem[] = [
    { id: 'dashboard', label: 'عملي', Icon: Home, match: ['dashboard'] },
  ];

  if (canOpen('news')) {
    items.push({ id: 'news', label: 'الأخبار', Icon: Newspaper, match: ['news', 'news-editor', 'breaking'] });
  }
  if (canOpen('tasks')) {
    items.push({ id: 'tasks', label: 'المهام', Icon: CheckSquare, match: ['tasks'] });
  }
  if (canOpen('work-log')) {
    items.push({ id: 'work-log', label: 'سجل العمل', Icon: ClipboardList, match: ['work-log', 'work-log-manage'] });
  }
  if (canOpen('bulletins')) {
    items.push({ id: 'bulletins', label: 'النشرات', Icon: Radio, match: ['bulletins'] });
  }

  return (
    <nav
      aria-label="التنقل السفلي السريع"
      inert={inert || undefined}
      className="relative md:hidden shrink-0 z-30 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom,0px)] no-print"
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
              <span className="max-w-full truncate">{label}</span>
            </button>
          );
        })}

        <div ref={notesSlotRef} className="min-w-0 empty:hidden" />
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
