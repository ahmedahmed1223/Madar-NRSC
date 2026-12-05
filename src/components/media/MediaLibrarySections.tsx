import { CloudUpload, LibraryBig } from 'lucide-react';
import type { ReactNode } from 'react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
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
    <header className="space-y-3 border-b border-slate-200 pb-3">
      <div className="min-w-0">
        <h1 className="text-xl font-bold text-slate-900">مكتبة الوسائط</h1>
        <p className="mt-1.5 text-sm text-slate-600">الصور والفيديو والصوت والوثائق، مع الوسوم والبحث.</p>
      </div>
      {canUpload && <nav aria-label="أقسام مكتبة الوسائط" className="flex w-fit max-w-full flex-wrap gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1">
        <button type="button" aria-pressed={!uploads} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 aria-pressed:bg-blue-700 aria-pressed:text-white"
          onClick={() => { if (uploads) navigateTo.emit('/media'); }}>
          <LibraryBig size={16} aria-hidden="true" />مكتبة الوسائط
        </button>
        <button type="button" aria-pressed={uploads} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 aria-pressed:bg-blue-700 aria-pressed:text-white"
          onClick={() => { if (!uploads) navigateTo.emit('/media/field-uploads'); }}>
          <CloudUpload size={16} aria-hidden="true" />الرفع
        </button>
      </nav>}
    </header>
    <div hidden={uploads}>{children}</div>
    {uploads && <OfflineMediaQueuePanel key={user.id} userId={user.id} contexts={contexts} />}
  </div>;
}
