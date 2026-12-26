import { lazy, Suspense, type ReactNode, type RefObject } from 'react';
import { AUTO_GRAPHICS_NAV, GRAPHICS_CONTROL_NAV, GRAPHICS_STUDIO_NAV, canCreateInfographics, canOpenGraphicsControl, graphicsStudioNavigation } from './graphicsStudioNavigation';
import { useLiveData } from '../../hooks/useLiveData';
import { useUiStyle } from '../../hooks/useUiStyle';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { navigateTo } from '../../services/uiEvents';
import { RbacService } from '../../services/rbacService';
import { MediaNavigation } from './MediaNavigation';
import type { User } from '../../types';
import { OfflineMediaQueuePanel } from './OfflineMediaQueuePanel';
import { sharedTerminalEnabled } from '../../services/sharedTerminal';
import { MidoneCgPreviewStage } from './MidoneCgPreviewStage';

const AutoGraphics = lazy(() => import('../autoGraphics/AutoGraphics'));
const GraphicsControlWorkspace = lazy(() => import('./GraphicsControlWorkspace').then(module => ({ default: module.GraphicsControlWorkspace })));

const GraphicsStudioWorkflow = lazy(() => import('./GraphicsStudioWorkflow').then(module => ({ default: module.GraphicsStudioWorkflow })));
const GraphicsStudioDraftPilot = lazy(() => import('./GraphicsStudioDraftPilot').then(module => ({ default: module.GraphicsStudioDraftPilot })));

export function MediaLibrarySections({ children, focusId, user, graphicsLeave }: {
  children: ReactNode; focusId?: string | null; user: User; graphicsLeave: RefObject<(() => Promise<boolean>) | null>;
}) {
  const { isMidone } = useUiStyle();
  const canUpload = RbacService.hasPermission(user, 'media.upload');
  const canOpenBreaking = isMidone && RbacService.canOpenScreen(user, 'breaking');
  const reviewer = RbacService.hasPermission(user, 'media.graphics_approve') ? user : undefined;
  const studio = graphicsStudioNavigation(user);
  const studioScope = JSON.stringify([dataStore.workspaceDatabase(user.id), user.id, user.stationId, user.departmentId]);
  const showPilot = studio && focusId === 'graphics-studio';
  const uploads = canUpload && focusId === 'field-uploads' && !sharedTerminalEnabled();
  useLiveData(uploads ? ['news', 'tasks'] : []);
  if (focusId === 'graphics-control') return <div className="min-w-0 space-y-3">
    <MediaNavigation active={GRAPHICS_CONTROL_NAV} user={user} />
    {canOpenGraphicsControl(user) ? <Suspense fallback={<p role="status">جارٍ تجهيز كنترول النشرات…</p>}>
      <GraphicsControlWorkspace key={JSON.stringify([user.id, user.stationId, user.departmentId])} user={user} />
    </Suspense> : <p role="alert">يتطلب كنترول النشرات صلاحية عرض النشرات والوسائط ومحطة وقسمًا محدّدين.</p>}
  </div>;
  if (focusId === 'auto-graphics') return <div className="min-w-0 space-y-3">
    <MediaNavigation active={AUTO_GRAPHICS_NAV} user={user} />
    {canCreateInfographics(user) ? <Suspense fallback={<p role="status">جارٍ تجهيز مساحة الفيديو…</p>}>
      <AutoGraphics userId={user.id} key={JSON.stringify([user.id, user.stationId, user.departmentId])} graphicsLeave={graphicsLeave} />
    </Suspense> : <p role="alert">يتطلب إنشاء الفيديو صلاحية عرض الوسائط ورفعها.</p>}
  </div>;
  const contexts = uploads ? [
    ...apiService.getTasks().slice(0, 40).map(row => ({ kind: 'task' as const, id: row.id, title: row.title })),
    ...apiService.getNews().filter(row => !row.deletedAt).slice(0, 40).map(row => ({ kind: 'news' as const, id: row.id, title: row.title })),
  ] : [];

  return <div className="min-w-0 space-y-4">
    <MediaNavigation active={showPilot ? GRAPHICS_STUDIO_NAV : uploads ? 'field-uploads' : 'media'} user={user} />
    {uploads && <h1 className="text-xl font-bold text-slate-900">الرفع</h1>}
    {canUpload && sharedTerminalEnabled() && focusId === 'field-uploads' &&
      <p role="status" className="text-sm text-slate-700">طابور الرفع المحلي معطّل على هذا الجهاز. استخدم الرفع المباشر من المكتبة.</p>}
    {showPilot
      ? <Suspense fallback={<p role="status">جارٍ فتح الاستوديو…</p>}>{studio.canDesign
        ? <GraphicsStudioDraftPilot key={studioScope} preferenceKey={sharedTerminalEnabled() ? undefined : 'madar.designer.v1:' + studioScope}
            studioUrl={studio.pilotUrl} reviewer={reviewer} graphicsLeave={graphicsLeave} onOpenBreaking={canOpenBreaking ? () => navigateTo.emit('/breaking') : undefined} />
        : <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-lg font-bold">استوديو الجرافيك</h1>
            {canOpenBreaking && <button type="button" className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-900 hover:bg-slate-50" onClick={() => navigateTo.emit('/breaking')}>إدارة العواجل وشريط الجرافيك</button>}
          </div>
          {isMidone && <MidoneCgPreviewStage />}
          <GraphicsStudioWorkflow key={JSON.stringify([user.id, user.stationId, user.departmentId])} reviewer={reviewer} />
        </section>}</Suspense>
      : <div hidden={uploads}>{children}</div>}
    {uploads && <OfflineMediaQueuePanel key={JSON.stringify([user.id, user.stationId])} userId={user.id} stationId={user.stationId ?? null} contexts={contexts} />}
  </div>;
}
