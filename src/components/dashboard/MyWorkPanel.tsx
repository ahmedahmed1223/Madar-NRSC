import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { awaitsMyReview } from '../../shared/newsWorkflow';
import React, { useState } from 'react';
import { ArrowUp, ArrowDown, Settings2, CalendarDays, CloudUpload, Radio, AtSign, CheckSquare, ClipboardList, FileEdit, FileSearch, FileText, Inbox, Send, Tv, UserCheck, type LucideIcon } from 'lucide-react';
import { useWorkSections } from '../../hooks/useWorkSections';
import { orderWorkSections, stationWorkDay } from '../../shared/myWork';
import { sanitizeWorkSections, type WorkSectionKey } from '../../shared/workContext';
import type { EditorialTask, Episode, NewsItem, User } from '../../types';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { useLiveData } from '../../hooks/useLiveData';
import { departmentIdOf, departmentName } from '../../shared/departments';
import { isRequestClosed, requestStatusName, requestTypeOf, episodeReadiness } from '../../shared/production';
import { onDutyAt, shiftName } from '../../shared/roster';
import { commentLink } from '../../shared/comments';
import { isApprover } from '../../shared/bulletins';
import { selectReviewDeadlines, reviewDeadlineLabel, reviewBroadcastVisibility } from '../../shared/reviewDeadlines';
import { IncomingHandovers } from '../roster/ShiftHandovers';
import { addDaysIso, arabicDate, stationTimeZone } from '../../shared/dates';
import { isStepOwnLate, isStepOpen, stepTypeName, stepTypesOf } from '../../shared/productionCards';
import { isManagerRole, reviewableNews } from '../../shared/managerToday';
import { stationName, stationsOf } from '../../shared/stations';
import type { PersonalTask } from '../../shared/personalTasks';
import type { PersonalNote } from '../../shared/personalWorkspace';
import { taskAssigneeId } from '../../shared/assignedWork';
import { isTaskClosed } from '../../shared/taskWorkflow';
import { RELATED_ENTITY_LABELS, relatedTaskPath } from '../../services/taskBoard';
import { canOpenWorkTarget } from '../../services/workTargetAccess';

interface MyWorkPanelProps {
  currentUser: User;
  newsList: NewsItem[];
  episodes: Episode[];
  tasks: EditorialTask[];
  onOpenNews: (id: string) => void;
  onOpenEpisode: (id: string) => void;
  onNavigate: (view: string) => void;
  onOpenBulletin?: (id: string) => void;
  referenceTime?: number;
}

const DAY = 24 * 60 * 60 * 1000;
const OPEN_TASK = (t: EditorialTask) => !isTaskClosed(t.status);

interface Row {
  id: string;
  title: string;
  meta?: string;
  tone?: 'red' | 'amber' | 'slate' | 'emerald';
  urgent?: boolean;
  overdue?: boolean;
  onClick: () => void;
}

const TONES: Record<NonNullable<Row['tone']>, string> = {
  red: 'bg-red-50 text-red-700',
  amber: 'bg-amber-50 text-amber-800',
  slate: 'bg-slate-100 text-slate-600',
  emerald: 'bg-emerald-50 text-emerald-700',
};

interface CardProps { icon: LucideIcon; title: string; rows: Row[]; empty: string; more?: () => void; testId: string }

const Card: React.FC<CardProps> = ({ icon: Icon, title, rows, more, testId }) => {
  const [expanded, setExpanded] = React.useState(false);
  const visible = expanded ? rows : rows.slice(0, 5);
  return (
    <section data-testid={testId} aria-labelledby={`work-title-${testId}`} className="flex min-w-0 flex-col border-t border-slate-200 bg-white">
      <header className="flex min-h-12 flex-wrap items-center justify-between gap-x-2 gap-y-0 border-b border-slate-200 px-4">
        <h3 id={`work-title-${testId}`} className="flex min-w-0 flex-wrap items-center gap-1.5 py-2 text-sm font-bold text-slate-800">
          <Icon className="size-4 shrink-0 text-blue-700" aria-hidden="true" />
          <span className="min-w-0">{title}</span>
          <span className="font-mono text-2xs tabular-nums text-slate-600">{rows.length}</span>
        </h3>
        {more ? (
          <button type="button" onClick={more} aria-label={`عرض الكل · ${title}`} className="inline-flex min-h-11 items-center px-1.5 text-2xs font-bold text-blue-700 hover:underline">
            عرض الكل
          </button>
        ) : rows.length > 5 ? (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(v => !v)} className="inline-flex min-h-11 items-center px-1.5 text-2xs font-bold text-blue-700 hover:underline">
            {expanded ? 'عرض أقل' : `عرض الكل (${rows.length})`}
          </button>
        ) : null}
      </header>
      <ul className="divide-y divide-slate-100">
        {visible.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={r.onClick}
              className="flex min-h-11 w-full min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-4 py-2 text-start hover:bg-slate-50 focus-visible:outline-offset-[-2px]"
            >
              <span className="min-w-0 flex-[1_1_12rem] [overflow-wrap:anywhere] text-xs font-semibold text-slate-800">{r.title}</span>
              {r.meta && <span className={`max-w-full rounded px-1.5 py-0.5 text-2xs font-bold [overflow-wrap:anywhere] ${TONES[r.tone || 'slate']}`}>{r.meta}</span>}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
};

/** Queues with nothing waiting: one quiet line of names (each opens its screen), so work leads. */
const NothingWaiting: React.FC<{ cards: CardProps[]; after: boolean }> = ({ cards, after }) => (
  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
    <span className="font-semibold">{after ? 'ولا شيء ينتظرك في:' : 'لا شيء ينتظرك الآن في:'}</span>
    {cards.map(({ icon: Icon, title, empty, more, testId }) => {
      const look = 'inline-flex min-h-11 max-w-full items-center gap-1.5 px-2 text-start text-xs font-semibold text-slate-700';
      const body = (
        <>
          <Icon className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
          <span className="min-w-0">{title}</span>
        </>
      );
      return more ? (
        <button key={testId} type="button" data-testid={testId} onClick={more} title={empty} className={`${look} rounded-lg hover:bg-slate-50 hover:text-blue-700 hover:underline`}>
          {body}
        </button>
      ) : (
        <span key={testId} data-testid={testId} title={empty} className={look}>
          {body}
        </span>
      );
    })}
  </div>
);

/** Personal work queue: what needs me now, by role and department. */
export const MyWorkPanel: React.FC<MyWorkPanelProps> = (props) => <MyWorkPanelContent key={props.currentUser.id} {...props} />;

const MyWorkPanelContent: React.FC<MyWorkPanelProps> = ({ currentUser, newsList, episodes, tasks, onOpenNews, onOpenEpisode, onNavigate, onOpenBulletin, referenceTime }) => {
  useLiveData(['requests', 'roster', 'rosterPlans', 'comments', 'media', 'bulletins', 'bulletinStories', 'diary', 'bookings', 'resources', 'settings', 'productionCards', 'users', 'personalTasks', 'personalNotes'], 60_000);
  const [preferences, savePreferences, preferenceStatus] = useWorkSections(currentUser.id);
  const [customizing, setCustomizing] = useState(false);
  const me = currentUser.id;
  const myDept = departmentIdOf(currentUser);
  const canReview = RbacService.hasPermission(currentUser, 'news.review') || RbacService.hasPermission(currentUser, 'news.approve');
  const now = referenceTime ?? Date.now();
  const canOpen = (screen: string) => RbacService.canOpenScreen(currentUser, screen);
  const reviewAccess = reviewBroadcastVisibility(code => RbacService.hasPermission(currentUser, code));
  const isManager = isManagerRole(currentUser.role);
  const stations = stationsOf(apiService.getSettings());
  const stationOfUser = new Map(apiService.getUsers().map((u) => [u.id, u.stationId]));

  const myNews: Row[] = newsList
    .filter((n) => n.authorId === me && ['DRAFT', 'IN_PROGRESS', 'NEEDS_REVISION', 'REJECTED'].includes(n.status))
    .sort((a, b) => Number(b.status === 'NEEDS_REVISION') - Number(a.status === 'NEEDS_REVISION') || b.updatedAt.localeCompare(a.updatedAt))
    .map((n) => ({
      id: n.id,
      title: n.title || 'خبر بلا عنوان',
      meta: n.status === 'NEEDS_REVISION' ? 'مُعاد للتعديل' : n.status === 'REJECTED' ? 'مرفوض' : 'مسودة',
      tone: n.status === 'NEEDS_REVISION' ? 'red' : n.status === 'REJECTED' ? 'slate' : 'amber',
      onClick: () => onOpenNews(n.id),
    }));

  // Only stories this person can act on; a branch manager sees their stations' writers.
  const reviewCandidates = reviewableNews(newsList, currentUser, { canReview, stations, stationOf: id => stationOfUser.get(id) })
    .filter(news => awaitsMyReview(permission => RbacService.hasPermission(currentUser, permission), me, news, now));
  const reviewById = new Map(reviewCandidates.map(news => [news.id, news]));
  const toReview: Row[] = canReview
    ? selectReviewDeadlines(reviewCandidates, reviewAccess.bulletins ? apiService.getBulletins() : [], reviewAccess.bulletins ? apiService.getBulletinStories() : [], reviewAccess.episodes ? episodes : [], apiService.getSettings().defaultTimezone, now)
        .map((row) => { const n = reviewById.get(row.newsId)!; return { id: n.id, title: n.title, meta: `${reviewDeadlineLabel(row, now)}${row.destination ? ` · ${row.destination.title}` : ''}`, tone: row.overdue ? 'red' as const : 'amber' as const, onClick: () => onOpenNews(n.id) }; })
    : [];

  const requests = apiService.getRequests();
  const deptInbox: Row[] = requests
    .filter((r) => r.departmentId === myDept && !isRequestClosed(r.status))
    .sort((a, b) => Number(b.priority === 'URGENT') - Number(a.priority === 'URGENT') || a.createdAt.localeCompare(b.createdAt))
    .map((r) => ({
      id: r.id,
      title: `${requestTypeOf(r.type)?.name || 'طلب'}: ${r.title}`,
      meta: r.priority === 'URGENT' ? 'عاجل' : requestStatusName(r.status),
      tone: r.priority === 'URGENT' ? 'red' : 'amber',
      onClick: () => onNavigate(`/requests/${encodeURIComponent(r.id)}`),
    }));
  const sent: Row[] = requests
    .filter((r) => r.requesterId === me && !isRequestClosed(r.status))
    .map((r) => ({ id: r.id, title: r.title, meta: `${departmentName(r.departmentId)} · ${requestStatusName(r.status)}`, onClick: () => onNavigate(`/requests/${encodeURIComponent(r.id)}`) }));

  const myTasks: Row[] = tasks
    .filter((t) => taskAssigneeId(t) === me && OPEN_TASK(t))
    .sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'))
    .map((t) => {
      const overdue = t.dueDate && new Date(t.dueDate).getTime() < now;
      const urgent = t.priority === 'URGENT' || t.priority === 'CRITICAL';
      const snap = t.contextSnapshot;
      const rawPath = relatedTaskPath(t, storyId => apiService.getBulletins().flatMap(b => apiService.getBulletinStories(b.id)).find(s => s.id === storyId)?.bulletinId);
      const canOpenRelated = !!rawPath && canOpenWorkTarget(currentUser, rawPath);
      const lockedContext = !canOpenRelated && t.relatedEntityType && t.relatedEntityType !== 'GENERAL' && (snap?.title || t.relatedEntityTitle)
        ? `🔒 ${RELATED_ENTITY_LABELS[snap?.kind || t.relatedEntityType] || 'سجل'}: ${snap?.title || t.relatedEntityTitle}`
        : '';
      return {
        id: t.id,
        title: t.title,
        meta: [urgent ? 'عاجل' : '', overdue ? 'متأخرة' : t.dueDate ? new Date(t.dueDate).toLocaleDateString(appLocale(), { ...zoneOptions(), day: 'numeric', month: 'short' }) : '', lockedContext].filter(Boolean).join(' · ') || undefined,
        tone: overdue || urgent ? ('red' as const) : ('slate' as const),
        urgent,
        overdue: !!overdue,
          onClick: () => {
            if (canOpenRelated && t.relatedEntityType === 'BULLETIN' && t.relatedEntityId) openBulletin(t.relatedEntityId);
            else if (canOpenRelated && t.relatedEntityType === 'BULLETIN_STORY') {
              const story = apiService.getBulletins().flatMap(b => apiService.getBulletinStories(b.id)).find(s => s.id === t.relatedEntityId);
              if (story) { try { sessionStorage.setItem('madar-open-bulletin-story', story.id); } catch { /* Keep navigation available. */ } openBulletin(story.bulletinId); } else onNavigate(`/tasks/${encodeURIComponent(t.id)}`);
            } else onNavigate(`/tasks/${encodeURIComponent(t.id)}`);
          },
      };
    });
  const personalTasks = apiService.getPersonalTasks().filter((task: PersonalTask) => task.ownerId === me && !task.completed)
    .sort((a, b) => (a.dueAt || '9999').localeCompare(b.dueAt || '9999'));
  const personalTaskRows: Row[] = personalTasks.map(task => {
    const overdue = !!task.dueAt && Date.parse(task.dueAt) < now;
    return {
      id: task.id,
      title: task.title,
      meta: overdue ? 'متأخرة' : task.dueAt ? new Date(task.dueAt).toLocaleDateString(appLocale(), { ...zoneOptions(), day: 'numeric', month: 'short' }) : undefined,
      tone: overdue ? 'red' : 'slate',
      overdue,
      onClick: () => onNavigate(`/personal-tasks/${encodeURIComponent(task.id)}`),
    };
  });
  const personalNoteRows: Row[] = apiService.getPersonalNotes().filter((note: PersonalNote) => note.ownerId === me)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt))
    .map(note => ({
      id: note.id,
      title: note.title,
      meta: note.pinned ? 'مثبتة' : undefined,
      onClick: () => onNavigate(`/personal-notes/${encodeURIComponent(note.id)}`),
    }));

  const ctx = { requests, media: apiService.getMedia() };
  // Today and the next two days, plus anything on air right now.
  const stationDay = stationWorkDay(new Date(now), apiService.getSettings().defaultTimezone);
  const days = [0, 1, 2].map(d => addDaysIso(stationDay, d));
  const todayEpisodes: Row[] = episodes
    .filter((e) => e.status === 'ON_AIR' || (days.includes((e.broadcastDate || '').slice(0, 10)) && !['CANCELLED', 'ARCHIVED', 'BROADCASTED'].includes(e.status)))
    .sort((a, b) => (a.broadcastDate || '').localeCompare(b.broadcastDate || ''))
    .map((e) => {
      const r = episodeReadiness(e, ctx);
      const mine = r.blockers.filter((b) => b.departmentId === myDept).length;
      return {
        id: e.id,
        title: `${(e.broadcastDate || '').slice(0, 10) === days[0] ? 'اليوم' : new Date(e.broadcastDate).toLocaleDateString(appLocale(), { ...zoneOptions(), weekday: 'long' })} · ${e.programName ? e.programName + ' — ' : ''}${e.title}`,
        meta: r.ready ? 'جاهزة' : mine ? `${mine} نواقص على قسمك` : `${r.readySegments}/${r.total} جاهزة`,
        tone: r.ready ? ('emerald' as const) : mine ? ('red' as const) : ('amber' as const),
        onClick: () => onOpenEpisode(e.id),
      };
    });

  const mentions: Row[] = apiService
    .getComments()
    .filter((c) => c.mentions?.includes(me) && now - new Date(c.createdAt).getTime() < 7 * DAY && canOpenWorkTarget(currentUser, commentLink(c.target)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((c) => ({
      id: c.id,
      title: `${c.authorName}: ${c.text}`,
      meta: c.target.title,
      onClick: () => {
        const link = commentLink(c.target);
        const [, view, id] = link.split('/');
        if (view === 'news') onOpenNews(id);
        else if (view === 'episodes') onOpenEpisode(id);
        else onNavigate(link);
      },
    }));

  // Bulletin stories: waiting for my approval, and my own stories sent back or still in draft.
  const bulletinActor = { id: me, canApprove: RbacService.hasPermission(currentUser, 'bulletins.approve'), canEdit: RbacService.hasPermission(currentUser, 'bulletins.edit'), role: currentUser.role };
  const today = stationDay;
  const upcoming = apiService.getBulletins().filter((b) => b.date >= today && b.status !== 'DONE');
  const byId = new Map(upcoming.map((b) => [b.id, b]));
  const bulletinStories = apiService.getBulletinStories().filter((s) => byId.has(s.bulletinId) && !s.killed);
  const openBulletin = (id: string) => (onOpenBulletin ? onOpenBulletin(id) : onNavigate('bulletins'));
  const openBulletinStory = (story: { id: string; bulletinId: string }) => {
    try { sessionStorage.setItem('madar-open-bulletin-story', story.id); } catch { /* The bulletin remains accessible without local storage. */ }
    openBulletin(story.bulletinId);
  };
  const bulletinRows: Row[] = [
    ...bulletinStories
      .filter((s) => s.status === 'READY' && isApprover(byId.get(s.bulletinId), bulletinActor, s))
      .map((s) => ({ id: s.id, title: s.slug, meta: `اعتماد · ${byId.get(s.bulletinId)!.startTime}`, tone: 'amber' as const, onClick: () => openBulletinStory(s) })),
    ...bulletinStories
      .filter((s) => s.writerId === me && s.status === 'DRAFT' && s.returnNote)
      .map((s) => ({ id: s.id, title: s.slug, meta: 'أُعيدت إليك', tone: 'red' as const, onClick: () => openBulletinStory(s) })),
  ];

  // Coverage assignments from the planning diary (next three days) and my bookings.
  const in3 = addDaysIso(today, 3);
  const resName = (id: string) => apiService.getResources().find((r) => r.id === id)?.name || 'مورد';
  const planRows: Row[] = [
    ...(canOpen('diary') ? apiService.getDiary() : [])
      .filter((e) => e.date >= today && e.date <= in3 && e.coverage !== 'SKIP' && e.assigneeIds.includes(me))
      .sort((a, b) => (a.date + (a.startTime || '')).localeCompare(b.date + (b.startTime || '')))
      .map((e) => ({
        id: e.id,
        title: e.title,
        meta: `${e.date === today ? 'اليوم' : e.date === addDaysIso(today, 1) ? 'غداً' : arabicDate(e.date)}${e.startTime ? ` ${e.startTime}` : ''}`,
        tone: (e.priority === 'HIGH' ? 'red' : e.date === today ? 'amber' : 'slate') as Row['tone'],
        onClick: () => onNavigate(`/diary/${encodeURIComponent(e.id)}`),
      })),
    ...(canOpen('bookings') ? apiService.getBookings() : [])
      .filter((b) => b.status !== 'CANCELLED' && b.assigneeId === me && Date.parse(b.end) > now && Date.parse(b.start) < now + 2 * DAY)
      .sort((a, b) => a.start.localeCompare(b.start))
      .map((b) => ({
        id: b.id,
        title: `${resName(b.resourceId)} — ${b.title}`,
        meta: new Date(b.start).toLocaleTimeString(appLocale(), { ...zoneOptions(), hour: '2-digit', minute: '2-digit' }),
        tone: 'emerald' as const,
        onClick: () => onNavigate(`/bookings/${encodeURIComponent(b.id)}`),
      })),
  ];

  // My open steps on production cards: stuck and late first.
  const stepTypes = stepTypesOf(apiService.getSettings());
  const cardRows: Row[] = apiService
    .getCards()
    .filter((c) => c.status === 'OPEN')
    .flatMap((c) => c.steps.filter((s) => s.assigneeId === me && isStepOpen(s)).map((s) => ({ card: c, step: s })))
    .sort((a, b) => Number(!!b.step.returnedReason) - Number(!!a.step.returnedReason) || Number(isStepOwnLate(b.card, b.step, now)) - Number(isStepOwnLate(a.card, a.step, now)) || (a.step.dueAt || '9').localeCompare(b.step.dueAt || '9'))
    .map(({ card, step }) => ({
      id: `${card.id}:${step.id}`,
      title: `${stepTypeName(stepTypes, step.type)}: ${card.title}`,
      meta: step.status === 'BLOCKED' ? 'متعطلة' : step.returnedReason ? 'معادة للتعديل' : isStepOwnLate(card, step, now) ? 'متأخرة' : card.priority === 'URGENT' ? 'عاجل' : step.dueAt ? new Date(step.dueAt).toLocaleTimeString(appLocale(), { ...zoneOptions(), hour: '2-digit', minute: '2-digit' }) : undefined,
      tone: (step.status === 'BLOCKED' || !!step.returnedReason || isStepOwnLate(card, step, now) || card.priority === 'URGENT' ? 'red' : 'slate') as Row['tone'],
      urgent: card.priority === 'URGENT',
      overdue: isStepOwnLate(card, step, now),
      onClick: () => onNavigate(`cards/${card.id}`),
    }));
  const urgentWorkCount = (canOpen('tasks') ? myTasks.filter(row => row.urgent).length : 0)
    + (canOpen('cards') ? cardRows.filter(row => row.urgent).length : 0);
  const overdueWorkCount = (canOpen('tasks') ? myTasks.filter(row => row.overdue).length : 0)
    + (canOpen('cards') ? cardRows.filter(row => row.overdue).length : 0)
    + (canOpen('personal-tasks') ? personalTaskRows.filter(row => row.overdue).length : 0);

  const myDuty = onDutyAt(apiService.getDutyRoster(now).filter((e) => e.userId === me), now, undefined, stationTimeZone(apiService.getSettings().defaultTimezone) ?? 'UTC')[0];

  const sections: (Omit<CardProps, 'testId'> & { key: WorkSectionKey; enabled: boolean; mandatory?: boolean })[] = [
    { key: 'my-news', title: 'أخباري قيد العمل', icon: FileEdit, rows: myNews, empty: 'لا توجد مسودات أو أخبار معادة إليك', more: () => onNavigate('news'), enabled: canOpen('news') && RbacService.hasPermission(currentUser, 'news.create') },
    { key: 'my-review', title: 'بانتظار مراجعتي', icon: FileSearch, rows: toReview, empty: 'لا أخبار تنتظر المراجعة', more: () => onNavigate('news'), enabled: canOpen('news') && canReview },
    { key: 'my-tasks', title: 'مهامي', icon: CheckSquare, rows: myTasks, empty: 'لا مهام مفتوحة مسندة إليك', more: () => onNavigate('tasks'), enabled: canOpen('tasks') },
    { key: 'my-personal-tasks', title: 'مهامي الشخصية', icon: CheckSquare, rows: personalTaskRows, empty: 'لا توجد مهام شخصية مفتوحة', more: () => onNavigate('personal-tasks'), enabled: canOpen('personal-tasks') },
    { key: 'my-personal-notes', title: 'ملاحظاتي', icon: FileText, rows: personalNoteRows, empty: 'لا توجد ملاحظات محفوظة', more: () => onNavigate('personal-notes'), enabled: canOpen('personal-notes') },
    { key: 'my-dept-requests', title: `طلبات واردة لقسم ${departmentName(myDept)}`, icon: Inbox, rows: deptInbox, empty: 'لا طلبات مفتوحة لقسمك', more: () => onNavigate('requests'), enabled: canOpen('requests') && (!isManager || deptInbox.length > 0), mandatory: deptInbox.some(r => r.tone === 'red') },
    { key: 'my-episodes', title: 'الحلقات القادمة وجاهزيتها', icon: Tv, rows: todayEpisodes, empty: 'لا حلقات خلال اليومين القادمين', more: () => onNavigate('episodes'), enabled: canOpen('episodes'), mandatory: todayEpisodes.some(r => r.tone === 'red' || r.tone === 'amber') },
    { key: 'my-bulletins', title: 'قصص النشرات', icon: Radio, rows: bulletinRows, empty: 'لا قصص نشرات تنتظرك', more: () => onNavigate('bulletins'), enabled: canOpen('bulletins') && (bulletinActor.canEdit || bulletinActor.canApprove || bulletinRows.length > 0) },
    { key: 'my-sent-requests', title: 'طلباتي المرسلة', icon: Send, rows: sent, empty: 'لا طلبات مفتوحة أرسلتها', more: () => onNavigate('requests'), enabled: canOpen('requests') },
    { key: 'my-plan', title: 'تغطياتي وحجوزاتي', icon: CalendarDays, rows: planRows, empty: 'لا تغطيات أو حجوزات مسندة إليك', more: () => onNavigate(canOpen('diary') ? 'diary' : 'bookings'), enabled: planRows.length > 0 },
    { key: 'my-card-steps', title: 'مهامي في التكليفات', icon: ClipboardList, rows: cardRows, empty: 'لا مهام مفتوحة باسمك في البطاقات', more: () => onNavigate('cards'), enabled: canOpen('cards'), mandatory: cardRows.some(row => row.tone === 'red') },
    { key: 'my-mentions', title: 'إشارات إليّ (7 أيام)', icon: AtSign, rows: mentions, empty: 'لم يُشر إليك أحد مؤخراً', enabled: true },
  ];
  const ordered = orderWorkSections(sections.filter(section => section.enabled).map(section => section.key), preferences).map(key => sections.find(section => section.key === key)!);
  const visibleCards = ordered.filter(section => section.mandatory || !preferences.hidden.includes(section.key))
    .map(section => ({ ...section, testId: section.key }));
  const busy = visibleCards.filter(card => card.rows.length > 0);
  const idle = visibleCards.filter(card => card.rows.length === 0);
  const move = (key: WorkSectionKey, direction: -1 | 1) => {
    const order = [...preferences.order];
    const index = order.indexOf(key);
    const visibleIndex = ordered.findIndex(section => section.key === key);
    const neighbor = ordered[visibleIndex + direction];
    if (!neighbor) return;
    const target = order.indexOf(neighbor.key);
    [order[index], order[target]] = [order[target], order[index]];
    savePreferences({ ...preferences, order });
  };

  return (
    <section aria-labelledby="my-work-title" data-testid="my-work" className="space-y-3">
      <IncomingHandovers currentUser={currentUser} onNavigate={onNavigate} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 id="my-work-title" className="text-base font-bold text-slate-900">عملي</h2>
          <p className="text-xs text-slate-600">
            {[currentUser.stationId ? `محطة ${stationName(stations, currentUser.stationId)}` : undefined, isManager ? 'الإدارة' : `قسم ${departmentName(myDept)}`].filter(Boolean).join(' · ')}
          </p>
          {(urgentWorkCount > 0 || overdueWorkCount > 0) && <div className="mt-1 flex flex-wrap gap-2" aria-label="مؤشرات المهام العاجلة والمتأخرة">
            {urgentWorkCount > 0 && <span className="rounded-md bg-red-50 px-2 py-1 text-2xs font-bold text-red-800">عاجلة {urgentWorkCount}</span>}
            {overdueWorkCount > 0 && <span className="rounded-md bg-amber-50 px-2 py-1 text-2xs font-bold text-amber-900">متأخرة {overdueWorkCount}</span>}
          </div>}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {canOpen('media') && RbacService.hasPermission(currentUser, 'media.upload') && <button type="button"
            onClick={() => onNavigate('/media/field-uploads')}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">
            <CloudUpload size={16} aria-hidden="true" /> رفع ميداني
          </button>}
          {(canOpen('roster') || canOpen('my-roster')) && (
            <button
              type="button"
              onClick={() => onNavigate(canOpen('my-roster') ? '/my-roster' : '/roster')}
              className={`inline-flex min-h-11 items-center gap-1 rounded-md px-2.5 py-1 text-2xs font-semibold transition-colors ${myDuty ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100' : 'text-slate-600 hover:bg-slate-100'}`}
            >
              <UserCheck className="size-3.5 shrink-0" aria-hidden="true" />
              {myDuty ? `مناوب الآن · ${myDuty.shiftLabel ?? shiftName(myDuty.shift)}${myDuty.isLead ? ' (رئيس المناوبة)' : ''}` : 'لست ضمن المناوبة الحالية'}
            </button>
          )}
          <button type="button" aria-expanded={customizing} aria-controls={customizing ? 'work-section-controls' : undefined} onClick={() => setCustomizing(value => !value)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">
            <Settings2 className="size-4" aria-hidden="true" />
            تخصيص عملي
          </button>
        </div>
      </div>
      {customizing && <div id="work-section-controls" className="border-y border-slate-200 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2 py-1">
          <p className="text-xs text-slate-600">يرتبط ترتيب الأقسام وظهورها بحسابك.</p>
          <button type="button" onClick={() => void savePreferences(sanitizeWorkSections(null))} className="min-h-11 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-blue-700">استعادة الترتيب الافتراضي</button>
        </div>
        {preferenceStatus.pending && <p role="status" className="text-xs text-slate-600">بانتظار تأكيد حفظ تخصيص عملي.</p>}
        {preferenceStatus.error && <p role="alert" className="text-xs text-rose-800">{preferenceStatus.error}</p>}
        {ordered.map(section => <div key={section.key} className="flex flex-wrap items-center justify-between gap-2 py-1">
          <label className="inline-flex items-center gap-2 min-h-11 text-xs text-slate-700"><input type="checkbox" aria-label={`عرض ${section.title}`} checked={section.mandatory || !preferences.hidden.includes(section.key)} disabled={section.mandatory} aria-describedby={section.mandatory ? `work-warning-${section.key}` : undefined} onChange={event => savePreferences({ ...preferences, hidden: event.target.checked ? preferences.hidden.filter(key => key !== section.key) : [...preferences.hidden, section.key] })} />{section.title}</label>
          {section.mandatory && <span id={`work-warning-${section.key}`} className="text-xs text-amber-800">يتضمن تنبيهات تشغيلية ولا يمكن إخفاؤه الآن</span>}
          <div className="inline-flex gap-1">
            <button type="button" aria-label={`تقديم ${section.title}`} title={`تقديم ${section.title}`} disabled={ordered[0]?.key === section.key} onClick={() => move(section.key, -1)} className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg border border-slate-300 disabled:opacity-40"><ArrowUp className="w-4 h-4" /></button>
            <button type="button" aria-label={`تأخير ${section.title}`} title={`تأخير ${section.title}`} disabled={ordered[ordered.length - 1]?.key === section.key} onClick={() => move(section.key, 1)} className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg border border-slate-300 disabled:opacity-40"><ArrowDown className="w-4 h-4" /></button>
          </div>
        </div>)}
      </div>}
      {busy.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,19rem),1fr))] gap-x-4 gap-y-3">
          {busy.map(({ key, ...card }) => <Card key={key} {...card} />)}
        </div>
      )}
      {idle.length > 0 && <NothingWaiting cards={idle} after={busy.length > 0} />}
      {!visibleCards.length && <p className="border-y border-slate-200 py-3 text-sm text-slate-600">اختر الأقسام التي تريد عرضها من «تخصيص عملي».</p>}
    </section>
  );
};
