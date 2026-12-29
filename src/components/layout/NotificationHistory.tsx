import { useMemo, useRef, useState } from 'react';
import { ListFilter, RotateCcw, Search } from 'lucide-react';
import { useNotificationSnoozes } from '../../hooks/useNotificationSnoozes';
import { matchesQuery } from '../../shared/search';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { canOpenDestination } from '../../services/navigationAccess';
import { navigateTo } from '../../services/uiEvents';
import { groupNotifications, notificationInboxPath, workflowHistoryTitle } from '../../shared/notificationInbox';
import { isNotificationCategory, NOTIFICATION_CATEGORIES, type NotificationCategory } from '../../shared/notifications';
import type { User } from '../../types';
import { NotificationInbox } from './NotificationInbox';
import { taskNoticeSnapshot } from '../../shared/taskNotificationTarget';

type CategoryFilter = '' | NotificationCategory | 'other';
const PAGE_SIZE = 25;
const FILTERS = [{ id: 'all', label: 'الكل' }, { id: 'unread', label: 'غير المقروءة' }, { id: 'read', label: 'المقروءة' }, { id: 'urgent', label: 'العاجلة' }, { id: 'resolved', label: 'تمت المعالجة' }] as const;
type Filter = typeof FILTERS[number]['id'];

export function NotificationHistory({ currentUser }: { currentUser: User }) {
  const revision = useLiveData(['notifications', 'roles', 'settings']);
  const [filter, setFilter] = useState<Filter>('all');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [category, setCategory] = useState<CategoryFilter>('');
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const userId = currentUser.id;
  const { entries, now, update, storageFailed } = useNotificationSnoozes(userId);
  const notices = useMemo(() => apiService.getCurrentUser().id === userId
    ? apiService.getMyNotifications().sort((a, b) =>
      (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0) || a.id.localeCompare(b.id))
    : [], [userId, revision]);
  const selected = notices.filter(notice => {
    const task = taskNoticeSnapshot(notice);
    const matchesStatus = notice.resolvedAt ? filter === 'resolved'
      : filter === 'urgent' ? notice.urgent : filter === (notice.isRead ? 'read' : 'unread');
    return (filter === 'all' || matchesStatus) &&
      (!category || (category === 'other' ? !isNotificationCategory(notice.category) : notice.category === category)) &&
      matchesQuery(query, task?.title ?? workflowHistoryTitle(notice), task?.message ?? notice.message);
  });
  const categories = [...new Set(notices.map(notice => isNotificationCategory(notice.category) ? notice.category : 'other'))];
  const inbox = {
    ...groupNotifications(selected.slice(0, limit), userId, entries, now),
    unreadCount: notices.filter(notice => !notice.resolvedAt && !notice.isRead).length,
  };

  return <NotificationInbox
    key={userId}
    inbox={inbox}
    userId={userId}
    selectionScope={JSON.stringify([filter, category, query])}
    emptyMessage={query.trim() ? 'لا إشعارات تطابق البحث.' : category ? 'لا إشعارات تطابق النوع والحالة المحددين.' : undefined}
    storageFailed={storageFailed}
    onSnooze={update}
    onMarkAllRead={filter === 'all' && !category && !query.trim() ? () => {
      if (apiService.getCurrentUser().id === userId) apiService.markAllNotificationsRead();
    } : undefined}
    onMarkRead={id => { if (apiService.getCurrentUser().id === userId) apiService.markNotificationRead(id); }}
    pathFor={notice => notificationInboxPath(notice.linkUrl, screen => canOpenDestination(currentUser, screen))}
    onNavigate={path => { if (apiService.getCurrentUser().id === userId) navigateTo.emit(path); }}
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
          if (filter === item.id) return;
          setFilter(item.id);
          setLimit(PAGE_SIZE);
        }}
        className={`min-h-11 rounded-lg px-1 text-xs font-bold focus-visible:outline-2 @min-[36rem]/notices:px-3 ${item.id === filter ? 'bg-blue-100 text-blue-900' : 'text-slate-700 hover:bg-slate-200'}`}
      >{item.label}</button>)}
      {(filter !== 'all' || category || query) && <button type="button" aria-label="مسح فلاتر الإشعارات"
        className="inline-flex min-h-11 items-center justify-center gap-1 rounded-lg text-xs font-bold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 @min-[36rem]/notices:ms-auto @min-[36rem]/notices:px-3"
        onClick={() => {
          setFilter('all');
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
