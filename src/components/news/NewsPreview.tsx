import { Edit2, X } from 'lucide-react';
import { useId, type ComponentProps, type RefObject } from 'react';
import { Badge } from '../common/Badge';
import { Modal } from '../common/Modal';
import { ContextualAssignmentButton } from '../tasks/ContextualAssignmentButton';
import { NewsVideosList } from './NewsVideosEditor';
import { NewsRundownAction } from './NewsRundownAction';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { videosOf } from '../../shared/newsVideos';
import { newsWorkflowLogLabel } from '../../shared/newsWorkflow';
import { RbacService } from '../../services/rbacService';
import type { NewsItem, User } from '../../types';
import { sanitizeHtml } from '../../utils/sanitizeHtml';

interface Props {
  news: NewsItem;
  user: User;
  statusLabel: string;
  statusVariant: ComponentProps<typeof Badge>['variant'];
  activeEditor?: string;
  editorStation?: string;
  canEdit: boolean;
  sideBySide: boolean;
  panelRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onOpen: (id: string) => void;
}

export function NewsPreview({ news, user, statusLabel, statusVariant, activeEditor, editorStation, canEdit, sideBySide,
  panelRef, onClose, onOpen }: Props) {
  const workflowTitleId = useId();
  const metadata = [news.categoryName, news.editorName || news.authorName].filter(Boolean).join(' · ');
  const closeAndOpen = () => onOpen(news.id);
  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={closeAndOpen}
        className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-bold text-white hover:bg-blue-700">
        <Edit2 className="size-4" aria-hidden="true" />
        {canEdit ? 'فتح في المحرر' : 'فتح الخبر للقراءة'}
      </button>
      <ContextualAssignmentButton user={user} kind="NEWS" id={news.id} onNavigate={onClose} />
      <NewsRundownAction news={news} user={user} onNavigate={onClose} />
    </div>
  );
  const content = (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
        <Badge variant={statusVariant} size="sm">{statusLabel}</Badge>
        {news.isBreaking && <Badge variant="danger" size="sm" dot>عاجل</Badge>}
        {news.sourceName && <span>{news.sourceName}</span>}
        {news.createdAt && <time className="tabular-nums" dateTime={news.createdAt}>{new Date(news.createdAt).toLocaleString(appLocale(), zoneOptions())}</time>}
      </div>
      {activeEditor ? <p className="text-xs font-semibold text-amber-800">يحرره الآن {activeEditor}{editorStation && ' · ' + editorStation}</p>
        : editorStation && <p className="text-xs text-slate-700">المحطة {editorStation}</p>}
      {news.summary && <p className="break-words border-b border-slate-200 pb-3 text-sm leading-relaxed text-slate-800">{news.summary}</p>}
      {news.mainImageUrl && <img src={news.mainImageUrl} alt={news.title} loading="lazy" className="aspect-video w-full rounded-lg object-cover" />}
      <NewsVideosList videos={videosOf(news)} />
      <div className="rich-content break-words text-sm text-slate-800" dangerouslySetInnerHTML={{ __html: sanitizeHtml(news.content) }} />
      <section aria-labelledby={workflowTitleId} className="border-t border-slate-200 pt-3">
        <h3 id={workflowTitleId} className="mb-2 text-xs font-bold text-slate-800">سجل سير الموافقات والاعتمادات</h3>
        {news.workflowLogs?.length ? (
          <ol className="divide-y divide-slate-200 text-xs">
            {news.workflowLogs.map((log, index) => (
              <li key={log.id} className="space-y-1 break-words py-2">
                <p className="font-semibold text-slate-800">{newsWorkflowLogLabel(log, index)}</p>
                <p className="text-slate-700">{log.changedBy.name} · {RbacService.getRoleBadge(log.changedBy.role).labelAr || log.changedBy.role}</p>
                {log.comment && log.action !== 'CREATED' && <p className="text-slate-700">{log.comment}</p>}
                <time className="tabular-nums text-slate-600" dateTime={log.timestamp}>{new Date(log.timestamp).toLocaleString(appLocale(), zoneOptions())}</time>
              </li>
            ))}
          </ol>
        ) : <p className="text-xs text-slate-700">لا توجد إجراءات مسجلة لهذا الخبر.</p>}
      </section>
    </div>
  );
  if (!sideBySide) return (
    <Modal isOpen onClose={onClose} title={news.title} subtitle={metadata} maxWidth="4xl">
      <div className="space-y-4">{actions}{content}</div>
    </Modal>
  );
  return (
    <aside id="news-inline-preview" ref={panelRef} tabIndex={-1} aria-label="معاينة الخبر"
      onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); onClose(); } }}
      className="sticky top-3 min-w-0 self-start rounded-lg border border-slate-300 bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600">
      <header className="space-y-2 border-b border-slate-200 px-3 pb-3 pt-2">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1 py-1">
            <h2 className="break-words text-base font-bold leading-snug text-slate-900">{news.title}</h2>
            {metadata && <p className="mt-1 break-words text-xs text-slate-700">{metadata}</p>}
          </div>
          <button type="button" aria-label="إغلاق المعاينة" onClick={onClose}
            className="grid min-h-11 min-w-11 shrink-0 place-items-center rounded-lg text-slate-700 hover:bg-slate-100">
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        {actions}
      </header>
      <div className="max-h-[min(36rem,calc(100dvh-14rem))] overflow-y-auto px-3 py-3">{content}</div>
    </aside>
  );
}
