import { Archive, CloudUpload, Film, FolderOpen, LibraryBig, MonitorPlay, Shapes, ChartNoAxesCombined } from 'lucide-react';
import { AUTO_GRAPHICS_NAV, GRAPHICS_CONTROL_NAV, GRAPHICS_STUDIO_NAV, canCreateInfographics, canOpenGraphicsControl, graphicsStudioNavigation } from './graphicsStudioNavigation';
import { GRAPHICS_ROUTES } from '../../shared/navigation';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import { useUiStyle } from '../../hooks/useUiStyle';
import type { User } from '../../types';

const destinations = [
  { id: 'media', path: '/media', label: 'مكتبة الوسائط', compact: 'المكتبة', icon: LibraryBig },
  { id: GRAPHICS_STUDIO_NAV, path: '/' + GRAPHICS_STUDIO_NAV, label: 'استوديو الجرافيك', compact: 'الجرافيك', icon: Shapes },
  { id: GRAPHICS_CONTROL_NAV, path: '/' + GRAPHICS_CONTROL_NAV, label: 'كنترول النشرات', compact: 'الكنترول', icon: MonitorPlay },
  { id: 'media-storage', path: '/media-storage', label: 'مجلدات التخزين', compact: 'التخزين', icon: FolderOpen },
  { id: 'media-archive', path: '/media-archive', label: 'الأرشيف', compact: 'الأرشيف', icon: Archive },
  { id: 'media-projects', path: '/media-projects', label: 'مشاريع المونتاج', compact: 'المونتاج', icon: Film },
  { id: AUTO_GRAPHICS_NAV, path: '/' + AUTO_GRAPHICS_NAV, label: 'استوديو الشرح البصري', compact: 'الشرح البصري', icon: ChartNoAxesCombined },
  { id: 'field-uploads', path: '/media/field-uploads', label: 'الرفع', compact: 'الرفع', icon: CloudUpload },
] as const;

export function MediaNavigation({ active, user }: { active: typeof destinations[number]['id']; user: User }) {
  const { isClassic } = useUiStyle();
  const studio = graphicsStudioNavigation(user);
  const inGraphics = GRAPHICS_ROUTES.some(route => active === route);
  const visible = destinations.filter(item => {
    if (inGraphics && item.id !== 'media' && !GRAPHICS_ROUTES.some(route => item.id === route)) return false;
    if (item.id === GRAPHICS_CONTROL_NAV) return inGraphics && canOpenGraphicsControl(user);
    if (item.id === GRAPHICS_STUDIO_NAV) return !!studio;
    if (item.id === AUTO_GRAPHICS_NAV) return inGraphics && canCreateInfographics(user);
    if (item.id === 'field-uploads') return RbacService.canOpenScreen(user, 'media') && RbacService.hasPermission(user, 'media.upload');
    return RbacService.canOpenScreen(user, item.id);
  });
  return <nav aria-label="مساحات الوسائط" className={isClassic
    ? 'flex min-w-0 flex-wrap items-center gap-x-1 border-b border-slate-200'
    : (visible.length > 5 ? 'grid grid-cols-3 min-[480px]:flex ' : 'flex ') + 'w-full min-w-0 flex-wrap items-stretch gap-0.5 rounded-xl border border-slate-200 bg-white p-1 shadow-2xs sm:w-fit sm:max-w-full sm:gap-1'}>
    {inGraphics && <span className="hidden items-center border-e border-slate-200 px-3 text-xs font-bold text-slate-600 lg:inline-flex">جرافيك مدار</span>}
    {visible.map(({ id, path, label, compact, icon: Icon }) => (
      <a key={id} href={path} aria-label={id === 'media' && active === GRAPHICS_STUDIO_NAV
        ? 'العودة إلى مكتبة الوسائط' : id === GRAPHICS_STUDIO_NAV ? studio?.label : label}
        data-compact aria-current={id === active ? 'page' : undefined}
        className={isClassic
          ? 'inline-flex min-h-11 items-center gap-1.5 border-b-2 border-transparent px-2 text-sm font-semibold text-slate-700 hover:border-slate-300 hover:text-blue-800 aria-[current=page]:border-blue-700 aria-[current=page]:text-blue-900 sm:px-3'
          : 'inline-flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg py-1 text-2xs font-bold [overflow-wrap:anywhere] sm:flex-none sm:flex-row sm:gap-1.5 sm:px-3 sm:text-xs lg:pointer-fine:min-h-9 text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900 aria-[current=page]:bg-blue-600 aria-[current=page]:text-white aria-[current=page]:shadow-2xs'}
        onClick={event => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          if (id !== active) navigateTo.emit(path);
        }}>
        <Icon size={16} aria-hidden="true" />
        {isClassic ? label : <>
          <span className="sm:hidden">{compact}</span>
          <span className="hidden sm:inline">{label}</span>
        </>}
      </a>
    ))}
  </nav>;
}
