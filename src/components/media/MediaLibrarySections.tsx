import type { ReactNode } from 'react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { MediaNavigation } from './MediaNavigation';
import type { User } from '../../types';
import { OfflineMediaQueuePanel } from './OfflineMediaQueuePanel';

export function MediaLibrarySections({ children, focusId, user }: { children: ReactNode; focusId?: string | null; user: User }) {
  const canUpload = RbacService.hasPermission(user, 'media.upload');
  const uploads = canUpload && focusId === 'field-uploads';
  useLiveData(uploads ? ['news', 'tasks'] : []);
  const contexts = uploads ? [
    ...apiService.getTasks().slice(0, 40).map(row => ({ kind: 'task' as const, id: row.id, title: row.title })),
    ...apiService.getNews().filter(row => !row.deletedAt).slice(0, 40).map(row => ({ kind: 'news' as const, id: row.id, title: row.title })),
  ] : [];

  return <div className="min-w-0 space-y-4">
    <MediaNavigation active={uploads ? 'field-uploads' : 'media'} user={user} />
    {uploads && <h1 className="text-xl font-bold text-slate-900">الرفع</h1>}
    <div hidden={uploads}>{children}</div>
    {uploads && <OfflineMediaQueuePanel key={JSON.stringify([user.id, user.stationId])} userId={user.id} stationId={user.stationId ?? null} contexts={contexts} />}
  </div>;
}
