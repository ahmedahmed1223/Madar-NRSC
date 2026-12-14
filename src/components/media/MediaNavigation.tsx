import { Archive, CloudUpload, Film, FolderOpen, LibraryBig } from 'lucide-react';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import { useUiStyle } from '../../hooks/useUiStyle';
import type { User } from '../../types';

const destinations = [
  { id: 'media', path: '/media', label: 'مكتبة الوسائط', icon: LibraryBig },
  { id: 'media-storage', path: '/media-storage', label: 'مجلدات التخزين', icon: FolderOpen },
  { id: 'media-archive', path: '/media-archive', label: 'الأرشيف', icon: Archive },
  { id: 'media-projects', path: '/media-projects', label: 'مشاريع المونتاج', icon: Film },
  { id: 'field-uploads', path: '/media/field-uploads', label: 'الرفع', icon: CloudUpload },
] as const;

export function MediaNavigation({ active, user }: { active: typeof destinations[number]['id']; user: User }) {
  const { isClassic } = useUiStyle();
  return <nav aria-label="مساحات الوسائط" className={isClassic
    ? 'flex min-w-0 flex-wrap items-center gap-x-1 border-b border-slate-200'
    : 'inline-flex max-w-full min-w-0 flex-wrap items-center gap-1 rounded-2xl border border-slate-200/90 bg-white p-1.5 shadow-2xs'}>
    {destinations.filter(item => item.id === 'field-uploads'
      ? RbacService.canOpenScreen(user, 'media') && RbacService.hasPermission(user, 'media.upload')
      : RbacService.canOpenScreen(user, item.id)).map(({ id, path, label, icon: Icon }) => (
      <a key={id} href={path} aria-current={id === active ? 'page' : undefined}
        className={isClassic
          ? 'inline-flex min-h-11 items-center gap-1.5 border-b-2 border-transparent px-2 text-sm font-semibold text-slate-700 hover:border-slate-300 hover:text-blue-800 aria-[current=page]:border-blue-700 aria-[current=page]:text-blue-900 sm:px-3'
          : 'inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900 aria-[current=page]:bg-blue-600 aria-[current=page]:text-white aria-[current=page]:shadow-2xs'}
        onClick={event => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          if (id !== active) navigateTo.emit(path);
        }}>
        <Icon size={16} aria-hidden="true" />
        {label}
      </a>
    ))}
  </nav>;
}
