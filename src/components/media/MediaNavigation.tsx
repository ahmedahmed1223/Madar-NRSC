import { Archive, CloudUpload, Film, FolderOpen, LibraryBig } from 'lucide-react';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import type { User } from '../../types';

const destinations = [
  { id: 'media', path: '/media', label: 'مكتبة الوسائط', icon: LibraryBig },
  { id: 'media-storage', path: '/media-storage', label: 'مجلدات التخزين', icon: FolderOpen },
  { id: 'media-archive', path: '/media-archive', label: 'الأرشيف', icon: Archive },
  { id: 'media-projects', path: '/media-projects', label: 'مشاريع المونتاج', icon: Film },
  { id: 'field-uploads', path: '/media/field-uploads', label: 'الرفع', icon: CloudUpload },
] as const;

export function MediaNavigation({ active, user }: { active: typeof destinations[number]['id']; user: User }) {
  return <nav aria-label="مساحات الوسائط" className="flex min-w-0 flex-wrap items-center gap-x-1 border-b border-slate-200">
    {destinations.filter(item => item.id === 'field-uploads'
      ? RbacService.canOpenScreen(user, 'media') && RbacService.hasPermission(user, 'media.upload')
      : RbacService.canOpenScreen(user, item.id)).map(({ id, path, label, icon: Icon }) => (
      <a key={id} href={path} aria-current={id === active ? 'page' : undefined}
        className="inline-flex min-h-11 items-center gap-1.5 border-b-2 border-transparent px-2 text-sm font-semibold text-slate-700 hover:border-slate-300 hover:text-blue-800 aria-[current=page]:border-blue-700 aria-[current=page]:text-blue-900 sm:px-3"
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
