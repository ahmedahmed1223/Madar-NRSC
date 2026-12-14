import { MediaDestinations } from '../components/media/MediaDestinations';
import { RbacService } from '../services/rbacService';
import { navigateTo } from '../services/uiEvents';
import { useUiStyle } from '../hooks/useUiStyle';
import { Settings2 } from 'lucide-react';
import type { User } from '../types';

export function MediaStorageView({ currentUser }: { currentUser: User }) {
  const { isClassic } = useUiStyle();
  const canConfigure = RbacService.hasPermission(currentUser, 'system.settings') &&
    RbacService.hasPermission(currentUser, 'system.storage_destinations_manage');
  return <section aria-labelledby="media-storage-title" className="min-w-0 space-y-4">
    {isClassic ? (
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="media-storage-title" className="text-xl font-bold">مجلدات التخزين</h1>
        {canConfigure && <button type="button" className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold hover:bg-slate-50"
          onClick={() => navigateTo.emit('/settings/storage')}>إعداد الوجهات</button>}
      </header>
    ) : (
      <header className="workspace-heading">
        <div>
          <h1 id="media-storage-title" className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">مجلدات التخزين</h1>
          <p className="text-xs text-slate-600 mt-1">استعراض وجهات التخزين المشتركة والربط الشبكي المتاحة لمحطتك.</p>
        </div>
        {canConfigure && <button type="button" className="inline-flex min-h-11 sm:min-h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-700 shadow-2xs hover:bg-slate-50 transition-colors"
          onClick={() => navigateTo.emit('/settings/storage')}><Settings2 className="w-4 h-4 text-slate-500" aria-hidden="true" />إعداد الوجهات</button>}
      </header>
    )}
    <div className={isClassic ? 'rounded-lg border border-slate-200 bg-white p-3 sm:p-4' : 'rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-6 shadow-2xs'}>
      <MediaDestinations inline userId={currentUser.id} isAdmin={canConfigure}
        canManage={RbacService.hasPermission(currentUser, 'media.delete')} onClose={() => undefined} />
    </div>
  </section>;
}
