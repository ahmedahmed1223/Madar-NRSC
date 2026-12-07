import { MediaDestinations } from '../components/media/MediaDestinations';
import { RbacService } from '../services/rbacService';
import { navigateTo } from '../services/uiEvents';
import type { User } from '../types';

export function MediaStorageView({ currentUser }: { currentUser: User }) {
  const canConfigure = RbacService.hasPermission(currentUser, 'system.settings') &&
    RbacService.hasPermission(currentUser, 'system.storage_destinations_manage');
  return <section aria-labelledby="media-storage-title" className="min-w-0 space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 id="media-storage-title" className="text-xl font-bold">مجلدات التخزين</h1>
      {canConfigure && <button type="button" className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold hover:bg-slate-50"
        onClick={() => navigateTo.emit('/settings/storage')}>إعداد الوجهات</button>}
    </header>
    <div className="rounded-lg border border-slate-200 bg-white p-3 sm:p-4">
      <MediaDestinations inline userId={currentUser.id} isAdmin={canConfigure}
        canManage={RbacService.hasPermission(currentUser, 'media.delete')} onClose={() => undefined} />
    </div>
  </section>;
}
