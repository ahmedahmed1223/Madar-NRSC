import { lazy, Suspense, type ReactNode, type RefObject } from 'react';
import { approvedOgrafStudioUrl } from '../../shared/ografStudioUrl';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { navigateTo } from '../../services/uiEvents';
import { RbacService } from '../../services/rbacService';
import { MediaNavigation } from './MediaNavigation';
import type { User } from '../../types';
import { OfflineMediaQueuePanel } from './OfflineMediaQueuePanel';

const GraphicsStudioWorkflow = lazy(() => import('./GraphicsStudioWorkflow').then(module => ({ default: module.GraphicsStudioWorkflow })));
const GraphicsStudioDraftPilot = lazy(() => import('./GraphicsStudioDraftPilot').then(module => ({ default: module.GraphicsStudioDraftPilot })));

export function MediaLibrarySections({ children, focusId, user, graphicsLeave }: {
  children: ReactNode; focusId?: string | null; user: User; graphicsLeave: RefObject<(() => Promise<boolean>) | null>;
}) {
  const canUpload = RbacService.hasPermission(user, 'media.upload');
  const pilotEnabled = import.meta.env.VITE_MADAR_GRAPHICS_STUDIO_DRAFTS !== 'false';
  const canReview = RbacService.hasPermission(user, 'media.graphics_approve');
  const canUseGraphics = pilotEnabled && RbacService.hasPermission(user, 'media.view') &&
    !assignedWorkOnly(permission => RbacService.hasPermission(user, permission));
  // The production server only accepts native Madar documents.
  const pilotUrl = import.meta.env.DEV && canUpload && pilotEnabled
    ? approvedOgrafStudioUrl(import.meta.env.VITE_MADAR_GRAPHICS_STUDIO_URL, window.location.origin)
    : undefined;
  const showPilot = canUseGraphics && focusId === 'graphics-studio';
  const uploads = canUpload && focusId === 'field-uploads';
  useLiveData(uploads ? ['news', 'tasks'] : []);
  const contexts = uploads ? [
    ...apiService.getTasks().slice(0, 40).map(row => ({ kind: 'task' as const, id: row.id, title: row.title })),
    ...apiService.getNews().filter(row => !row.deletedAt).slice(0, 40).map(row => ({ kind: 'news' as const, id: row.id, title: row.title })),
  ] : [];

  return <div className="min-w-0 space-y-4">
    <MediaNavigation active={uploads ? 'field-uploads' : 'media'} user={user} />
    {uploads && <h1 className="text-xl font-bold text-slate-900">الرفع</h1>}
    {canUseGraphics && !uploads && <a href={showPilot ? '/media' : '/media/graphics-studio'}
      className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-blue-800"
      onClick={event => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigateTo.emit(showPilot ? '/media' : '/media/graphics-studio');
      }}>{showPilot ? 'العودة إلى مكتبة الوسائط' : pilotUrl ? 'استوديو الجرافيك التجريبي' : 'استوديو الجرافيك'}</a>}
    {showPilot
      ? <Suspense fallback={<p role="status">جارٍ فتح الاستوديو…</p>}>{canUpload
        ? <GraphicsStudioDraftPilot key={JSON.stringify([user.id, user.stationId, user.departmentId])} studioUrl={pilotUrl || undefined} canReview={canReview} graphicsLeave={graphicsLeave} />
        : <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="text-lg font-bold">استوديو الجرافيك</h2>
          <GraphicsStudioWorkflow key={JSON.stringify([user.id, user.stationId, user.departmentId])} canReview={canReview} />
        </section>}</Suspense>
      : <div hidden={uploads}>{children}</div>}
    {uploads && <OfflineMediaQueuePanel key={JSON.stringify([user.id, user.stationId])} userId={user.id} stationId={user.stationId ?? null} contexts={contexts} />}
  </div>;
}
