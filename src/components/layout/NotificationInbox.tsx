import { SelectionCheckbox } from '../common/SelectionCheckbox';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Bell, Check, CheckCheck, ChevronLeft, Clock, ListChecks, Settings2, Trash2, X } from 'lucide-react';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { canDeleteNotification, categoryName, requiresAssignmentReceipt, requiresNotificationAcknowledgment } from '../../shared/notifications';
import { NotificationKind } from './NotificationKind';
import { groupNoticeTargets, type groupNotifications, workflowHistoryTitle } from '../../shared/notificationInbox';
import type { AppNotification } from '../../types';
import { parsePath } from '../../services/router';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { rosterEntryWindow } from '../../shared/roster';
import { confirmDialog } from '../../services/dialogs';
import { isRequestClosed } from '../../shared/production';
import { isStepOpen } from '../../shared/productionCards';
import { TaskNotificationPeek } from '../tasks/TaskNotificationPeek';
import { taskNoticeSnapshot, taskNoticeTarget } from '../../shared/taskNotificationTarget';

interface NotificationInboxProps {
  inbox: ReturnType<typeof groupNotifications>;
  userId: string;
  storageFailed?: boolean;
  onClose?: () => void;
  onMarkAllRead?: () => void;
  onMarkRead: (id: string) => void;
  onSnooze?: (ids: readonly string[], snoozed: boolean) => void;
  pathFor: (notification: AppNotification) => string | null;
  onNavigate: (path: string) => void;
  filters?: ReactNode;
  selectionScope?: string;
  footer?: ReactNode;
  emptyMessage?: string;
  onDetails?: (id: string, trigger: HTMLButtonElement) => void;
  onDismissDetail?: () => void;
  detail?: ReactNode;
  showSnoozed?: boolean;
}

const actionClass = 'inline-flex min-h-11 sm:min-h-9 items-center gap-1 rounded-md px-2 text-xs font-bold text-blue-700 hover:bg-blue-50 focus-visible:outline-2';

export function openNoticeSource(
  notice: AppNotification, path: string,
  { userId, pathFor, onMarkRead, onNavigate }: Pick<NotificationInboxProps, 'userId' | 'pathFor' | 'onMarkRead' | 'onNavigate'>,
) {
  if (apiService.getCurrentUser().id !== userId) return;
  const current = apiService.getMyNotifications().find(row => row.id === notice.id && row.userId === notice.userId);
  if (!current || taskNoticeSnapshot(current) || pathFor(current) !== path) return;
  if (current.userId === userId && !current.isRead && !current.resolvedAt && !requiresNotificationAcknowledgment(current)) {
    onMarkRead(current.id);
  }
  onNavigate(path);
}

export function noticeAction(path: string | null, userId: string) {
  if (!path) return null;
  const { view, id } = parsePath(path);
  if (!id) return null;
  if (view === 'requests') {
    const request = apiService.getRequests().find(item => item.id === id);
    if (request && (request.assigneeId || request.addressedToId) === userId && !isRequestClosed(request.status)) {
      return { owner: request.assigneeName || request.addressedToName, dueAt: request.dueAt };
    }
  } else if (view === 'cards') {
    const card = apiService.getCard(id);
    const step = card?.steps.find(item => item.assigneeId === userId && isStepOpen(item));
    if (card?.status === 'OPEN' && step) return { owner: step.assigneeName, dueAt: step.dueAt || card.dueAt };
  }
  return null;
}

export function NotificationInbox({
  inbox, userId, storageFailed, onClose, onMarkAllRead, onMarkRead, onSnooze, pathFor, onNavigate, filters, selectionScope, footer, emptyMessage,
  onDetails, onDismissDetail, detail, showSnoozed,
}: NotificationInboxProps) {
  const list = useRef<HTMLDivElement>(null);
  const shiftWindows = apiService.getRoster().filter(row => row.userId === userId && !row.deletedAt)
    .map(row => rosterEntryWindow(row, apiService.getSettings().defaultTimezone)).filter(row => row != null);
  const [expanded, setExpanded] = useState('');
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [managing, setManaging] = useState(false);
  const [onlyUnacknowledged, setOnlyUnacknowledged] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [working, setWorking] = useState(false);
  const operationInProgress = useRef(false);
  useEffect(() => setSelected(new Set()), [userId, selectionScope, onlyUnacknowledged]);
  const sectionId = onClose ? 'notification-inbox' : 'notification-history';
  const titleId = sectionId + '-title';
  const needsAttention = (notice: AppNotification) =>
    !notice.resolvedAt && !notice.isRead && notice.userId === userId && requiresNotificationAcknowledgment(notice);
  const unacknowledged = inbox.groups.flatMap(group => group.items).filter(needsAttention).length;
  const visibleGroups = onlyUnacknowledged
    ? inbox.groups.map(group => ({ ...group, items: group.items.filter(needsAttention) })).filter(group => group.items.length)
    : inbox.groups;
  const snoozed = onlyUnacknowledged ? inbox.snoozed.filter(needsAttention) : inbox.snoozed;
  const visibleNotices = visibleGroups.flatMap(group => group.items);
  const hasUnread = visibleNotices.some(notice => !notice.resolvedAt && !notice.isRead && notice.userId === userId && !requiresNotificationAcknowledgment(notice));
  const hasUnacknowledged = visibleNotices.some(notice => !notice.resolvedAt && !notice.isRead && notice.userId === userId && requiresNotificationAcknowledgment(notice));
  const canDelete = (notice: AppNotification) => canDeleteNotification(notice, userId) &&
    (!requiresNotificationAcknowledgment(notice) || !dataStore.hasPendingWrite('notifications', notice.id));
  const selectable = visibleNotices.filter(canDelete);
  const selectableSnoozed = snoozed.filter(canDelete);
  const selectedNotices = [...selectable, ...selectableSnoozed].filter(notice => selected.has(notice.id));
  const selectedUnread = selectedNotices.filter(notice => !notice.resolvedAt && !notice.isRead && !requiresNotificationAcknowledgment(notice));
  const selectedToSnooze = selectedNotices.filter(notice => !notice.resolvedAt && !notice.urgent && !inbox.snoozed.includes(notice));
  const selectedToRestore = selectedNotices.filter(notice => inbox.snoozed.includes(notice));
  const selectedShown = selectable.filter(notice => selected.has(notice.id)).length;

  const changeSelection = (ids: string[], checked: boolean) => {
    setSelected(previous => {
      const next = new Set(previous);
      ids.forEach(id => checked ? next.add(id) : next.delete(id));
      return next;
    });
  };

  const deleteNotices = async (notices: AppNotification[], trigger: HTMLButtonElement) => {
    if (!notices.length || operationInProgress.current) return;
    // WebKit does not always focus a tapped button. Let the dialog restore the actual trigger on cancel.
    trigger.focus({ preventScroll: true });
    const ids = notices.map(notice => notice.id);
    operationInProgress.current = true;
    try {
      if (!await confirmDialog({
        title: 'حذف الإشعارات',
        message: notices.length === 1
          ? `حذف «${taskNoticeSnapshot(notices[0])?.title ?? workflowHistoryTitle(notices[0])}» من صندوق إشعاراتك؟`
          : `حذف الإشعارات المحددة من صندوقك؟ العدد ${notices.length}.`,
        confirmLabel: 'حذف',
        danger: true,
        focusCancel: true,
      })) return;
      list.current?.focus({ preventScroll: true });
      setWorking(true);
      setStatus({ text: 'جارٍ حذف الإشعارات…' });
      const outcomes = await apiService.deleteMyNotifications(userId, ids);
      const confirmed = outcomes.filter(outcome => outcome.ok).length;
      const pending = outcomes.filter(outcome => outcome.pending).length;
      const rejected = outcomes.filter(outcome => !outcome.ok && !outcome.pending);
      const summaries = [
        confirmed > 0 ? `تم حذف ${confirmed} من الإشعارات.` : '',
        pending > 0 ? `${pending} من عمليات الحذف بانتظار المزامنة.` : '',
        rejected.length > 0 ? `تعذّر حذف ${rejected.length} من الإشعارات. ${rejected[0].message || ''}` : '',
      ].filter(Boolean);
      setStatus({ text: summaries.join(' ').trim(), error: rejected.length > 0 });
      changeSelection(outcomes.filter(outcome => outcome.ok || outcome.pending).map(outcome => outcome.id), false);
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : 'تعذّر حذف الإشعارات.', error: true });
    } finally {
      operationInProgress.current = false;
      setWorking(false);
    }
  };

  const readSelected = async () => {
    if (!selectedUnread.length || operationInProgress.current) return;
    operationInProgress.current = true;
    setWorking(true);
    list.current?.focus({ preventScroll: true });
    setStatus({ text: 'جارٍ تحديث الإشعارات…' });
    try {
      const results = await apiService.markMyNotificationsRead(userId, selectedUnread.map(notice => notice.id));
      const confirmed = results.filter(result => result.ok);
      const pending = results.filter(result => result.pending);
      const failed = results.filter(result => !result.ok && !result.pending);
      const messages = [
        confirmed.length ? `تم تحديد ${confirmed.length} كمقروءة.` : '',
        pending.length ? `${pending.length} بانتظار المزامنة.` : '',
        failed.length ? `تعذّر تحديث ${failed.length} من الإشعارات. ${failed[0].message || ''}` : '',
      ].filter(Boolean);
      setStatus({ text: messages.join(' ') || 'حُدّثت هذه الإشعارات بالفعل.', error: failed.length > 0 });
      changeSelection([...confirmed, ...pending].map(result => result.id), false);
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : 'تعذّر تحديث الإشعارات.', error: true });
    } finally {
      operationInProgress.current = false;
      setWorking(false);
    }
  };

  const snoozeSelected = (notices: AppNotification[], snoozed: boolean) => {
    const ids = notices.map(notice => notice.id);
    list.current?.focus({ preventScroll: true });
    onSnooze?.(ids, snoozed);
    changeSelection(ids, false);
    setStatus({ text: snoozed ? `أُجّل ${ids.length} من الإشعارات لساعة على هذا الجهاز.` : `أُلغي تأجيل ${ids.length} من الإشعارات.` });
  };

  const selectionControl = (notice: AppNotification) => managing && canDelete(notice) && (
    <SelectionCheckbox label={'تحديد الإشعار ' + (taskNoticeSnapshot(notice)?.title ?? workflowHistoryTitle(notice))} disabled={working}
      checked={selected.has(notice.id)} onChange={checked => changeSelection([notice.id], checked)} />
  );
  const deleteControl = (notice: AppNotification) => managing && canDelete(notice) && (
    <button type="button" aria-label={`حذف الإشعار ${taskNoticeSnapshot(notice)?.title ?? workflowHistoryTitle(notice)}`} title="حذف الإشعار"
      className="grid size-11 shrink-0 place-items-center rounded-md text-rose-700 hover:bg-rose-50 focus-visible:outline-2 disabled:opacity-50"
      disabled={working} onClick={event => void deleteNotices([notice], event.currentTarget)}>
      <Trash2 className="size-4" aria-hidden="true" />
    </button>
  );

  const snooze = (id: string, value: boolean) => {
    list.current?.focus({ preventScroll: true });
    onSnooze?.([id], value);
  };
  const acknowledge = async (id: string) => {
    list.current?.focus({ preventScroll: true });
    setStatus(null);
    if (visibleNotices.some(notice => notice.id === id && requiresAssignmentReceipt(notice))) {
      setWorking(true);
      try {
        await apiService.acknowledgeMyAssignmentNotice(userId, id);
        setStatus({ text: 'أكد الخادم إقرار القراءة.' });
      } catch (error) {
        setStatus({ text: error instanceof Error ? error.message : 'لم يؤكد الخادم إقرار القراءة. أعد المحاولة.', error: true });
      } finally { setWorking(false); }
      return;
    }
    onMarkRead(id);
    const outcome = await dataStore.awaitWrite('notifications', id);
    setStatus(outcome.ok
      ? { text: 'أكد الخادم إقرار القراءة.' }
      : outcome.pending
        ? { text: 'إقرار القراءة بانتظار المزامنة.' }
        : { text: outcome.message || 'لم يؤكد الخادم إقرار القراءة. أعد المحاولة.', error: true });
  };

  return (
    <>
      {onClose && <div className="fixed inset-0 z-40" aria-hidden="true" onClick={onClose} />}
      <section id={sectionId} aria-labelledby={titleId} className={onClose
        ? 'absolute inset-x-2 top-full mt-1 flex max-h-[min(36rem,72dvh)] flex-col sm:inset-x-auto sm:left-4 sm:w-96 bg-white rounded-2xl shadow-xl border border-slate-200 z-50 overflow-auto overscroll-contain text-start'
        : 'min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white text-start'}>
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 px-3 py-1 bg-slate-50 border-b border-slate-200">
          <h2 className="flex items-center gap-2 py-2 text-sm font-bold text-slate-800">
            <Bell className="w-4 h-4 text-blue-600" aria-hidden="true" />
            <span id={titleId}>{onClose ? 'مركز الإشعارات التحريرية' : 'الإشعارات والتنبيهات'}</span>
            {inbox.unreadCount > 0 && <span className="bg-blue-600 text-white text-2xs font-bold px-1.5 py-0.5 rounded-full tabular-nums">{inbox.unreadCount}</span>}
          </h2>
          {onClose && <button type="button" onClick={onClose} aria-label="إغلاق الإشعارات" className="grid size-11 place-items-center rounded-lg text-slate-600 hover:bg-slate-200">
            <X className="size-4" aria-hidden />
          </button>}
          <button type="button" aria-pressed={managing} disabled={working} className={actionClass}
            onClick={() => { onDismissDetail?.(); setManaging(!managing); setSelected(new Set()); }}>
            <ListChecks className="size-4" aria-hidden="true" />
            {managing ? 'إنهاء إدارة الإشعارات' : 'إدارة الإشعارات'}
          </button>
          {!detail && hasUnread && onMarkAllRead && (
            <button type="button" onClick={() => { list.current?.focus({ preventScroll: true }); onMarkAllRead(); }} className={`${actionClass} ${onClose ? 'w-full' : ''}`}>
              <Check className="w-3 h-3" aria-hidden="true" />
              {!onClose || hasUnacknowledged ? 'تحديد التنبيهات العادية كمقروءة' : 'تحديد الكل كمقروء'}
            </button>
          )}
        </header>
        {filters}
        {(unacknowledged > 0 || onlyUnacknowledged) && (
          <div className="flex shrink-0 flex-wrap gap-1 border-b border-slate-200 px-3">
            <button type="button" aria-pressed={onlyUnacknowledged} disabled={working} className={actionClass}
              onClick={() => { onDismissDetail?.(); setSelected(new Set()); setOnlyUnacknowledged(value => !value); }}>
              {onlyUnacknowledged ? 'عرض كل الإشعارات' : `بانتظار تأكيد الاطلاع (${unacknowledged})`}
            </button>
          </div>
        )}

        {managing && <div role="group" aria-label="إجراءات الإشعارات المحددة" className="shrink-0 border-b border-slate-200 px-3 py-1">
          <div className="flex flex-wrap items-center gap-x-2">
            <SelectionCheckbox label="تحديد الإشعارات المعروضة" showLabel disabled={working || !selectable.length}
              checked={selectedShown > 0 && selectedShown === selectable.length} mixed={selectedShown > 0 && selectedShown < selectable.length}
              onChange={checked => changeSelection(selectable.map(notice => notice.id), checked)} />
            {selectableSnoozed.length > 0 && <button type="button" className={actionClass} disabled={working}
              onClick={() => changeSelection(selectableSnoozed.map(notice => notice.id), true)}>
              تحديد المؤجّلة ({selectableSnoozed.length})
            </button>}
            {selectedNotices.length > 0 && <button type="button" className={actionClass} disabled={working}
              onClick={() => setSelected(new Set())}>إلغاء التحديد</button>}
            <span className="px-1 text-xs font-semibold text-slate-700" aria-live="polite">المحدد: {selectedNotices.length}</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-2">
            <button type="button" className={`${actionClass} disabled:opacity-50`} disabled={working || !selectedUnread.length}
              onClick={() => void readSelected()}>
              <CheckCheck className="size-4" aria-hidden="true" /> تحديد المحدد كمقروء
            </button>
            {onSnooze && <button type="button" className={`${actionClass} disabled:opacity-50`} disabled={working || !selectedToSnooze.length}
              onClick={() => snoozeSelected(selectedToSnooze, true)}>
              <Clock className="size-4" aria-hidden="true" /> تأجيل المحدد لساعة
            </button>}
            {onSnooze && selectedToRestore.length > 0 && <button type="button" className={actionClass} disabled={working}
              onClick={() => snoozeSelected(selectedToRestore, false)}>إلغاء تأجيل المحدد</button>}
            <button type="button" className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-bold text-rose-700 hover:bg-rose-50 focus-visible:outline-2 disabled:opacity-50"
              disabled={working || !selectedNotices.length} onClick={event => void deleteNotices(selectedNotices, event.currentTarget)}>
              <Trash2 className="size-4" aria-hidden="true" /> حذف المحدد
              {selectedNotices.length > 0 && <span className="tabular-nums">({selectedNotices.length})</span>}
            </button>
          </div>
          {hasUnacknowledged && <p className="pb-2 text-xs text-slate-600">يتاح حذف التنبيه العاجل بعد إقرار قراءته.</p>}
        </div>}

        {storageFailed && <p role="status" className="px-4 py-2 text-xs text-amber-800 bg-amber-50">تعذّر حفظ التأجيل على الجهاز. يسري حتى مغادرة الصفحة.</p>}
        {status && <p role={status.error ? 'alert' : 'status'} className={`px-4 py-2 text-xs ${status.error ? 'bg-rose-50 text-rose-800' : 'bg-slate-50 text-slate-700'}`}>{status.text}</p>}

        <div className={onClose ? 'contents' : '@container/inbox'}>
        <div className={detail ? '@min-[40rem]/inbox:grid @min-[40rem]/inbox:grid-cols-2' : 'contents'}>
        <div ref={list} tabIndex={onClose ? -1 : 0} role={onClose ? undefined : 'region'} aria-label="قائمة الإشعارات"
          className={`min-h-11 min-w-0 ${detail ? 'hidden @min-[40rem]/inbox:block' : ''} ${onClose ? 'max-h-96' : 'max-h-[min(32rem,60dvh)]'} overflow-y-auto overscroll-contain divide-y divide-slate-100`}>
          {visibleGroups.length === 0 && snoozed.length === 0 && <p role="status" className="px-3 py-6 text-center text-sm text-slate-600">
            {onlyUnacknowledged ? 'لا توجد إشعارات بانتظار تأكيد الاطلاع.' : emptyMessage || 'لا توجد إشعارات معروضة حالياً'}
          </p>}
          {visibleGroups.map(({ id, items }) => (
            <div key={id}>
              <h3 className={`px-4 py-2 text-xs font-bold ${id === 'urgent' ? 'bg-rose-50 text-rose-800' : 'bg-slate-50 text-slate-700'}`}>
                {id === 'urgent' ? 'إشعارات عاجلة' : id === 'resolved' ? 'تمت المعالجة' : id === 'other' ? 'إشعارات أخرى' : categoryName(id)}
              </h3>
              <ul className="divide-y divide-slate-100">
                {groupNoticeTargets(items, pathFor, shiftWindows).flatMap(entries => entries.map((notice, index) => {
                  const digest = entries.length > 1 && entries[0].title.startsWith('متابعة — ') && !entries[0].urgent;
                  if (digest && !managing && index > 0 && expanded !== entries[0].id) return null;
                  const path = pathFor(notice);
                  const markable = !notice.resolvedAt && !notice.isRead && notice.userId === userId;
                  const needsAck = notice.userId === userId && requiresNotificationAcknowledgment(notice);
                  const noticeTitleId = `${sectionId}-title-${notice.id}`;
                  const privateTask = taskNoticeSnapshot(notice);
                  const taskId = privateTask && notice.userId === userId ? taskNoticeTarget(path) : null;
                  const action = privateTask || notice.resolvedAt ? null : noticeAction(path, userId);
                  return (
                    <li key={notice.id} className={`px-3 py-2 ${notice.isRead || notice.resolvedAt ? '' : 'bg-blue-50/40'}`}>
                      {index === 0 && entries.length > 1 && (digest ?
                        <button type="button" className="min-h-11 text-xs font-bold text-blue-800" aria-expanded={expanded === notice.id}
                          onClick={() => setExpanded(expanded === notice.id ? '' : notice.id)}>موجز {notice.title} ({entries.length})</button>
                        : <p className="pb-1 text-xs font-semibold text-slate-700">إشعارات عن المادة نفسها ({entries.length})</p>)}
                      <div className="flex items-center gap-2">
                        {selectionControl(notice)}
                        {path && !privateTask ? <button type="button" className="flex min-h-11 sm:min-h-9 min-w-0 items-center gap-1 rounded-md text-start text-xs font-bold text-blue-700 hover:underline focus-visible:outline-2" onClick={() => {
                          openNoticeSource(notice, path, { userId, pathFor, onMarkRead, onNavigate });
                        }}>
                          <span id={noticeTitleId} className="min-w-0 break-words">{workflowHistoryTitle(notice)}</span>
                          <ChevronLeft className="w-3 h-3 shrink-0" aria-hidden="true" />
                        </button> : <span id={noticeTitleId} className={`min-w-0 break-words text-xs font-bold ${notice.urgent ? 'text-rose-800' : 'text-slate-800'}`}>{privateTask?.title ?? workflowHistoryTitle(notice)}</span>}
                        <div className="ms-auto flex shrink-0 items-center gap-2">
                          {!notice.resolvedAt && !notice.isRead && <span className="size-2 rounded-full bg-blue-600"><span className="sr-only">غير مقروء</span></span>}
                          {deleteControl(notice)}
                        </div>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <NotificationKind notice={notice} />
                        {notice.actionKind && notice.resolvedAt && <span className="text-xs font-semibold text-emerald-800">
                          انتهى الإجراء · {notice.resolution || 'حُسم القرار'} · {notice.acknowledgedAt ? 'أقررت بالاستلام' : 'لم تسجّل إقرارًا'}
                        </span>}
                        {needsAck && markable && <span className="text-xs font-semibold text-rose-800">يتطلب إقرار القراءة</span>}
                      </div>
                      <p className="text-xs text-slate-600 mt-1 leading-relaxed break-words">{privateTask?.message ?? (notice.resolvedAt ? notice.message.replace('، بانتظارك الآن', '') : notice.message)}</p>
                      {taskId && path && <TaskNotificationPeek key={taskId} taskId={taskId} userId={userId} onOpen={() => onNavigate(path)} />}
                      {action && <p className="mt-1 break-words text-xs font-semibold text-blue-700">
                        يتطلب إجراءً{action.owner ? ` · ${action.owner}` : ''}
                        {action.dueAt && Number.isFinite(Date.parse(action.dueAt)) && <> · قبل <time dateTime={action.dueAt}>{new Date(action.dueAt).toLocaleString(appLocale(), { ...zoneOptions(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time></>}
                      </p>}
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2">
                        <time className="text-2xs text-slate-500" dateTime={notice.createdAt}>
                          {new Date(notice.createdAt).toLocaleString(appLocale(), { ...zoneOptions(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                        </time>
                        <div className="flex flex-wrap items-center gap-1">
                          {onDetails && !privateTask && !managing && <button type="button" className={actionClass}
                            aria-describedby={noticeTitleId} onClick={event => onDetails(notice.id, event.currentTarget)}>التفاصيل</button>}
                          {needsAck && !markable && <span className="text-xs font-semibold text-slate-700">{dataStore.hasPendingWrite('notifications', notice.id) ? 'إقرار قيد المزامنة' : 'قُرئ التنبيه'}</span>}
                          {markable && <button type="button" aria-describedby={noticeTitleId} className={actionClass} disabled={working} onClick={() => {
                            if (needsAck) { void acknowledge(notice.id); return; }
                            list.current?.focus({ preventScroll: true });
                            onMarkRead(notice.id);
                          }}>{needsAck ? 'إقرار القراءة' : 'تحديد كمقروء'}</button>}
                          {!notice.resolvedAt && !notice.urgent && onSnooze && <button type="button" aria-describedby={noticeTitleId} className={actionClass} onClick={() => snooze(notice.id, true)}>
                            <Clock className="w-3 h-3" aria-hidden="true" /> تأجيل لساعة
                          </button>}
                        </div>
                      </div>
                    </li>
                  );
                }))}
              </ul>
            </div>
          ))}
          {snoozed.length > 0 && <details open={showSnoozed || undefined} className="bg-slate-50">
            <summary className="cursor-pointer px-3 py-2 text-xs font-bold text-slate-700">المؤجلة ({snoozed.length})</summary>
            <ul className="divide-y divide-slate-100">
              {snoozed.map((notice) => (
                <li key={notice.id} className="flex items-center justify-between gap-2 px-4 py-1 text-xs text-slate-700">
                  {selectionControl(notice)}
                  <span className="min-w-0 flex-1 break-words">
                    <span className="mb-1 block font-semibold">{taskNoticeSnapshot(notice)?.title ?? workflowHistoryTitle(notice)}</span>
                    <NotificationKind notice={notice} />
                  </span>
                  {deleteControl(notice)}
                  <button type="button" aria-label={`إلغاء التأجيل: ${taskNoticeSnapshot(notice)?.title ?? workflowHistoryTitle(notice)}`} className={`${actionClass} shrink-0`} onClick={() => snooze(notice.id, false)}>إلغاء التأجيل</button>
                </li>
              ))}
            </ul>
          </details>}
        </div>
        {detail}
        </div>
        </div>
        {onClose && <button type="button" onClick={() => onNavigate('/alerts')} className="w-full flex shrink-0 min-h-11 items-center justify-center gap-1.5 border-t border-slate-200 text-xs font-bold text-blue-700 hover:bg-blue-50">
          <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
          كل الإشعارات وإعدادات التنبيه
        </button>}
        {footer}
      </section>
    </>
  );
}
