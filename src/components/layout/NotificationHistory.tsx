import { useEffect, useMemo, useRef, useState } from 'react';
import { useAnnouncementStates } from '../../services/announcementNotices';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { ListFilter, RotateCcw, Search } from 'lucide-react';
import { useNotificationSnoozes } from '../../hooks/useNotificationSnoozes';
import { matchesQuery } from '../../shared/search';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { canOpenDestination } from '../../services/navigationAccess';
import { navigateTo } from '../../services/uiEvents';
import { groupNotifications, isNotificationSnoozed, notificationInboxPath, personalNotifications, workflowHistoryTitle } from '../../shared/notificationInbox';
import { isNotificationCategory, NOTIFICATION_CATEGORIES, requiresNotificationAcknowledgment, type NotificationCategory } from '../../shared/notifications';
import type { AppNotification, User } from '../../types';
import { NotificationInbox, noticeAction, openNoticeSource } from './NotificationInbox';
import { NotificationKind } from './NotificationKind';
import { taskNoticeSnapshot } from '../../shared/taskNotificationTarget';

type CategoryFilter = '' | NotificationCategory | 'other';
const PAGE_SIZE = 25;
const FILTERS = [
  { id: 'all', label: 'الكل' }, { id: 'unread', label: 'غير المقروءة' }, { id: 'read', label: 'المقروءة' },
  { id: 'action', label: 'تتطلب إجراءً' }, { id: 'resolved', label: 'تمت المعالجة' },
  { id: 'snoozed', label: 'المؤجّلة' }, { id: 'expired', label: 'منتهية الصلاحية' },
] as const;
type Filter = typeof FILTERS[number]['id'];

export function NotificationHistory({ currentUser }: { currentUser: User }) {
  const revision = useLiveData(['notifications', 'roles', 'settings', 'requests', 'productionCards']);
  const [filter, setFilter] = useState<Filter>('all');
  const [urgent, setUrgent] = useState(false);
  const [detailId, setDetailId] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [category, setCategory] = useState<CategoryFilter>('');
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const userId = currentUser.id;
  const announcementStates = useAnnouncementStates(userId);
  const pathFor = (notice: AppNotification) => notificationInboxPath(notice.linkUrl, screen => canOpenDestination(currentUser, screen));
  const stateFor = (notice: AppNotification) => notice.category === 'announcement' ? announcementStates.get(pathFor(notice) ?? '') : undefined;
  const needsAction = (notice: AppNotification) => !notice.resolvedAt && (
    (!notice.isRead && notice.userId === userId && requiresNotificationAcknowledgment(notice)) ||
    (!!notice.actionKind && notice.actionKind !== 'task-completed') || stateFor(notice) === 'pending' ||
    ((notice.category === 'request' || notice.category === 'assignment') && !!noticeAction(pathFor(notice), userId))
  );
  const { entries, now, update, storageFailed } = useNotificationSnoozes(userId);
  const notices = useMemo(() => apiService.getCurrentUser().id === userId
    ? personalNotifications(apiService.getMyNotifications(), userId).sort((a, b) =>
      (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0) || a.id.localeCompare(b.id))
    : [], [userId, revision]);
  const selected = notices.filter(notice => {
    const task = taskNoticeSnapshot(notice);
    const matchesStatus = filter === 'action' ? needsAction(notice)
      : filter === 'snoozed' ? isNotificationSnoozed(notice, entries, now)
      : filter === 'expired' ? stateFor(notice) === 'expired'
      : notice.resolvedAt ? filter === 'resolved' : filter === (notice.isRead ? 'read' : 'unread');
    return (!urgent || notice.urgent) && (filter === 'all' || matchesStatus) &&
      (!category || (category === 'other' ? !isNotificationCategory(notice.category) : notice.category === category)) &&
      matchesQuery(query, task?.title ?? workflowHistoryTitle(notice), task?.message ?? notice.message);
  });
  const categories = [...new Set(notices.map(notice => isNotificationCategory(notice.category) ? notice.category : 'other'))];
  const inbox = {
    ...groupNotifications(selected.slice(0, limit), userId, entries, now),
    unreadCount: notices.filter(notice => !notice.resolvedAt && !notice.isRead && !isNotificationSnoozed(notice, entries, now)).length,
  };
  const detail = detailId ? selected.slice(0, limit).find(row => row.id === detailId && !taskNoticeSnapshot(row)) : undefined;
  const path = detail && pathFor(detail);
  const announcement = detail && stateFor(detail);
  useEffect(() => { setDetailId(''); }, [filter, category, query, urgent]);
  useEffect(() => {
    if (detailId && !detail) setDetailId('');
    if (detail) back.current?.focus();
  }, [detailId, detail?.id]);
  const closeDetail = () => {
    setDetailId('');
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const sourceActions = {
    userId, pathFor,
    onMarkRead: (id: string) => { if (apiService.getCurrentUser().id === userId) apiService.markNotificationRead(id); },
    onNavigate: (path: string) => { if (apiService.getCurrentUser().id === userId) navigateTo.emit(path); },
  };

  return <NotificationInbox
    key={userId}
    inbox={inbox}
    {...sourceActions}
    selectionScope={JSON.stringify([filter, category, query, urgent])}
    showSnoozed={filter === 'snoozed'}
    onDetails={(id, button) => { trigger.current = button; setDetailId(id); }}
    onDismissDetail={() => setDetailId('')}
    detail={detail && <section aria-label="تفاصيل الإشعار" onKeyDown={event => { if (event.key === 'Escape') closeDetail(); }}
      className="min-w-0 space-y-3 border-s border-slate-200 bg-slate-50 p-4 text-sm text-slate-800 wrap-anywhere">
      <button type="button" ref={back} className="min-h-11 text-xs font-bold text-blue-700" onClick={closeDetail}>العودة للقائمة</button>
      <div className="flex flex-wrap items-center gap-2"><NotificationKind notice={detail} />
        <span className="text-xs">{detail.isRead ? 'مقروء' : 'غير مقروء'}</span>
        {inbox.snoozed.includes(detail) && <span className="text-xs font-semibold">مؤجّل</span>}
        {needsAction(detail) && <span data-notice-tone="action" className="text-xs font-bold">يتطلب إجراءً</span>}
        {detail.userId === userId && !detail.isRead && requiresNotificationAcknowledgment(detail) &&
          <span data-notice-tone="action" className="text-xs font-bold">يتطلب إقرار القراءة</span>}
        {detail.resolvedAt && <span data-notice-tone="success" className="text-xs font-bold">تمت المعالجة</span>}
      </div>
      <h3 className="font-bold">{workflowHistoryTitle(detail)}</h3>
      <time className="block text-xs text-slate-600" dateTime={detail.createdAt}>
        {new Date(detail.createdAt).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'medium', timeStyle: 'short' })}
      </time>
      <p className="whitespace-pre-wrap leading-relaxed">{detail.message}</p>
      {announcement && <p className="text-xs font-semibold">{{ expired: 'انتهت صلاحية التعميم', pending: 'بانتظار تأكيد الاطلاع على التعميم',
        acknowledged: 'تم تأكيد الاطلاع على التعميم', archived: 'تعميم مؤرشف' }[announcement]}</p>}
      {detail.acknowledgedAt && <p data-notice-tone="success" className="text-xs">تم إقرار الاستلام</p>}
      {path && <button type="button" data-notice-tone="primary" className="min-h-11 rounded-lg px-3 text-xs font-bold"
        onClick={() => openNoticeSource(detail, path, sourceActions)}>فتح المصدر</button>}
    </section>}
    emptyMessage={query.trim() ? 'لا إشعارات تطابق البحث.' : category ? 'لا إشعارات تطابق النوع والحالة المحددين.' : undefined}
    storageFailed={storageFailed}
    onSnooze={update}
    onMarkAllRead={filter === 'all' && !urgent && !category && !query.trim() ? () => {
      if (apiService.getCurrentUser().id === userId) apiService.markAllNotificationsRead();
    } : undefined}
    filters={<div className="@container/notices min-w-0 space-y-2 border-b border-slate-200 px-3 py-2.5">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <label className="relative block">
        <Search size={16} aria-hidden="true" className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
        <input ref={search} type="search" aria-label="بحث في الإشعارات" placeholder="بحث في عنوان الإشعار أو محتواه…"
          value={query} onChange={event => { setQuery(event.target.value); setLimit(PAGE_SIZE); }}
          className="min-h-11 w-full rounded-lg border border-slate-200 bg-white pe-2 ps-8 text-sm text-slate-900" />
      </label>
      <label className="relative block min-w-0">
        <ListFilter size={16} aria-hidden="true" className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
        <select aria-label="نوع الإشعار" value={category} onChange={event => {
          setCategory(event.target.value as CategoryFilter);
          setLimit(PAGE_SIZE);
        }} className="min-h-11 w-full rounded-lg border border-slate-200 bg-white pe-2 ps-8 text-sm text-slate-900">
          <option value="">كل أنواع الإشعارات</option>
          {NOTIFICATION_CATEGORIES.filter(item => categories.includes(item.id) || item.id === category)
            .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          {(categories.includes('other') || category === 'other') && <option value="other">إشعارات أخرى</option>}
        </select>
      </label>
      </div>
      <div role="group" aria-label="تصفية الإشعارات" className="grid grid-cols-3 gap-1 @min-[36rem]/notices:flex @min-[36rem]/notices:flex-wrap">
      {FILTERS.map(item => <button
        key={item.id}
        type="button"
        aria-pressed={item.id === filter}
        onClick={() => {
          if (item.id === 'all') setUrgent(false);
          setFilter(item.id);
          setLimit(PAGE_SIZE);
        }}
        className={`min-h-11 rounded-lg px-1 text-xs font-bold focus-visible:outline-2 @min-[36rem]/notices:px-3 ${item.id === filter ? 'bg-blue-100 text-blue-900' : 'text-slate-700 hover:bg-slate-200'}`}
      >{item.label}</button>)}
      <button type="button" aria-pressed={urgent} onClick={() => { setUrgent(!urgent); setLimit(PAGE_SIZE); }}
        className="min-h-11 rounded-lg px-2 text-xs font-bold text-slate-700 hover:bg-slate-100 aria-pressed:bg-red-50 aria-pressed:text-red-700">العاجلة</button>
      {(filter !== 'all' || urgent || category || query) && <button type="button" aria-label="مسح فلاتر الإشعارات"
        className="inline-flex min-h-11 items-center justify-center gap-1 rounded-lg text-xs font-bold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 @min-[36rem]/notices:ms-auto @min-[36rem]/notices:px-3"
        onClick={() => {
          setFilter('all');
          setUrgent(false);
          setQuery('');
          setCategory('');
          setLimit(PAGE_SIZE);
          search.current?.focus();
        }}>
        <RotateCcw size={14} aria-hidden="true" />مسح الفلاتر
      </button>}
      </div>
    </div>}
    footer={selected.length > limit && <button
      type="button"
      className="flex min-h-11 w-full items-center justify-center border-t border-slate-200 px-3 text-xs font-bold text-blue-700 hover:bg-blue-50 focus-visible:outline-2"
      onClick={() => setLimit(previous => previous + PAGE_SIZE)}
    >عرض المزيد من الإشعارات</button>}
  />;
}
