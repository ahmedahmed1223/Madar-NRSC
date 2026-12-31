import { useEffect, useState } from 'react';
import {
  ArchiveRestore, CalendarDays, CalendarRange, CheckSquare, ChevronLeft, ChevronRight,
  ClipboardList, FolderGit2, Image as ImageIcon, ListVideo, Newspaper, RefreshCw,
  Search, Trash2, Tv, Users, Video,
} from 'lucide-react';
import { useUiStyle } from '../hooks/useUiStyle';
import { QueueDateRange } from '../components/common/QueueDateRange';
import { SkeletonRows } from '../components/common/SkeletonRows';
import { WorkLogTrashSection } from '../components/tasks/WorkLogDuplicateTrashPanel';
import { TrashLink } from '../components/layout/SectionTrashLink';
import { appLocale, formatDay, zoneOptions } from '../shared/dateFormat';
import { canPurgeTrashCollection, isTrashCollection, isTrashScreen, TRASH_SCREEN_LABELS, TRASH_SECTIONS, type TrashFilters, type TrashItem, type TrashPage, type TrashScreen } from '../shared/trash';
import { dataStore } from '../services/dataStore';
import { RbacService } from '../services/rbacService';
import { listTrash, purgeTrashItem, restoreTrashItem } from '../services/trashClient';
import { confirmDialog } from '../services/dialogs';
import type { User } from '../types';

const messageOf = (error: unknown, fallback: string) => error instanceof Error && error.name !== 'TypeError' ? error.message : fallback;

const recordCount = (n: number) => n === 0 ? 'لا سجلات' : n === 1 ? 'سجل واحد' : n === 2 ? 'سجلان'
  : n.toLocaleString(appLocale()) + (n <= 10 ? ' سجلات' : ' سجلًا');
const sectionCount = (n: number) => n === 0 ? 'لا أقسام متاحة' : n === 1 ? 'قسم واحد متاح' : n === 2 ? 'قسمان متاحان'
  : n.toLocaleString(appLocale()) + (n <= 10 ? ' أقسام متاحة' : ' قسمًا متاحًا');

const sectionIcons = {
  news: Newspaper, stories: FolderGit2, bulletins: ListVideo, diary: CalendarDays,
  programs: Tv, episodes: Video, media: ImageIcon, guests: Users, cards: ClipboardList,
  tasks: CheckSquare, 'personal-tasks': CheckSquare, bookings: CalendarRange,
} satisfies Record<TrashScreen, typeof Trash2>;

type VisibleTrashScreen=TrashScreen|'work-log';
const sectionLabel=(screen:VisibleTrashScreen)=>screen==='work-log'?'إنجازات العمل':TRASH_SCREEN_LABELS[screen];
function SectionIcon({ screen }: { screen: VisibleTrashScreen }) {
  const Icon = screen==='work-log'?ClipboardList:sectionIcons[screen];
  return <Icon className="size-4 shrink-0" aria-hidden="true" />;
}

export function TrashView({ focusId, user, onOpen }: { focusId?: string | null; user: User; onOpen: (path: string) => void }) {
  const { isClassic } = useUiStyle();
  const available = new Set<VisibleTrashScreen>(RbacService.availableTrashCollections(user).map(key => TRASH_SECTIONS[key].screen));
  if(RbacService.canViewWorkLogTrash(user))available.add('work-log');
  if(focusId==='work-log'&&available.has('work-log'))return <WorkLogTrashSection key={user.id} onOpen={onOpen}/>;
  const section = isTrashScreen(focusId) ? focusId : isTrashCollection(focusId) ? TRASH_SECTIONS[focusId].screen : null;
  if (section && available.has(section)) return <SectionTrashView key={section} section={section} onOpen={onOpen} canPurge={user.role === 'SUPER_ADMIN'} />;
  if (isClassic) {
    return (
      <section data-midone-admin="trash" aria-labelledby="trash-title" className="mx-auto w-full max-w-6xl space-y-5">
        <h1 id="trash-title" className="text-2xl font-bold text-slate-900">سلة المحذوفات</h1>
        {focusId && <p role="alert" className="text-sm text-slate-700">سلة هذا القسم غير متاحة لحسابك.</p>}
        {available.size === 0 ? (
          <p role="status" className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">لا تتوفر سلال محذوفات متاحة لصلاحيات حسابك.</p>
        ) : (
          <ul aria-label="سلال المحذوفات حسب القسم" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {[...available].map(screen => (
              <li key={screen}>
                <TrashLink path={'/trash/' + screen} onOpen={onOpen} className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-600">
                  <SectionIcon screen={screen} /> محذوفات {sectionLabel(screen)}
                </TrashLink>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }
  return (
    <section data-midone-admin="trash" aria-labelledby="trash-title" className="mx-auto w-full max-w-6xl space-y-5">
      <div data-midone-admin-heading className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs sm:gap-4 sm:p-6">
        <div className="flex min-w-0 items-start gap-3.5">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl border border-blue-200/80 bg-blue-50 text-blue-700" aria-hidden="true">
            <Trash2 className="size-5" />
          </span>
          <div className="min-w-0 space-y-1">
            <h1 id="trash-title" className="no-strap text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900">سلة المحذوفات</h1>
            <p className="text-xs sm:text-sm text-slate-600">استعادة السجلات المحذوفة حسب صلاحيات كل قسم قبل انتهاء مدة الاحتفاظ المحددة.</p>
          </div>
        </div>
        <div className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 max-sm:ms-14 sm:rounded-xl sm:border sm:border-slate-200 sm:bg-slate-50 sm:px-3.5 sm:py-2">
          <span className="tabular-nums text-blue-700">{sectionCount(available.size)}</span>
        </div>
      </div>
      {focusId && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">سلة هذا القسم غير متاحة لحسابك.</p>}
      {available.size === 0 ? (
        <p role="status" className="rounded-2xl border border-slate-200/90 bg-white p-8 text-center text-sm font-medium text-slate-600 shadow-2xs">لا تتوفر سلال محذوفات متاحة لصلاحيات حسابك.</p>
      ) : (
        <ul aria-label="سلال المحذوفات حسب القسم" className="grid gap-2 sm:grid-cols-2 sm:gap-3 lg:grid-cols-3">
          {[...available].map(screen => (
            <li key={screen}>
              <TrashLink path={'/trash/' + screen} onOpen={onOpen} className="group flex h-full min-h-14 items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-3 py-2 text-sm font-bold text-slate-900 shadow-2xs transition-colors hover:border-blue-300 hover:bg-blue-50/40 focus-visible:ring-2 focus-visible:ring-blue-600 sm:p-4">
                <span className="flex min-w-0 items-center gap-3">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700 transition-colors group-hover:bg-blue-100" aria-hidden="true">
                    <SectionIcon screen={screen} />
                  </span>
                  <span className="min-w-0 break-words">محذوفات {sectionLabel(screen)}</span>
                </span>
                <ChevronLeft className="size-4 shrink-0 text-slate-400 transition-transform group-hover:-translate-x-0.5 group-hover:text-blue-700" aria-hidden="true" />
              </TrashLink>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const initialFilters = { q: '', from: '', to: '', order: 'newest', limit: 25 } satisfies TrashFilters;
const filterInput = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm focus-visible:ring-2 focus-visible:ring-blue-600';
const filterButton = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';

function SectionTrashView({ section, onOpen, canPurge }: { section: TrashScreen; onOpen: (path: string) => void; canPurge: boolean }) {
  const { isClassic } = useUiStyle();
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors[cursors.length - 1];
  const [draft, setDraft] = useState<TrashFilters>(initialFilters);
  const [filters, setFilters] = useState<TrashFilters>(initialFilters);
  const rangeInvalid = !!draft.from && !!draft.to && draft.from > draft.to;
  const filtered = !!(filters.q || filters.from || filters.to);
  const [request, setRequest] = useState(0);
  const [page, setPage] = useState<TrashPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [restoring, setRestoring] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setListError('');
    void listTrash(section, cursor, controller.signal, filters).then(result => {
      if (controller.signal.aborted) return;
      if (cursor && result.items.length === 0) setCursors(previous => previous.slice(0, -1));
      else setPage(result);
    }).catch(error => {
      if (!controller.signal.aborted) setListError(messageOf(error, 'تعذّر تحميل السلة. تحقق من الاتصال ثم أعد المحاولة.'));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [section, cursor, request, filters]);

  const refresh = () => {
    setCursors([null]);
    setPage(previous => previous && { ...previous, items: [], nextCursor: null });
    setFeedback(null);
    setRequest(previous => previous + 1);
  };

  const changeItem = async (item: TrashItem, action: 'restore' | 'purge') => {
    if (restoring) return;
    setRestoring(`${action}:${item.collection}:${item.id}`);
    setFeedback(null);
    try {
      if (action === 'purge') {
        if (!canPurge || !canPurgeTrashCollection(item.collection) || !await confirmDialog({
          title: 'تأكيد الحذف النهائي',
          message: `سيُحذف «${item.title}» من سلة ${TRASH_SECTIONS[item.collection].label}. لن تتمكن من استعادته من السلة.`,
          confirmLabel: 'حذف نهائي', cancelLabel: 'إلغاء', danger: true, focusCancel: true,
        })) return;
        await purgeTrashItem(item);
      } else await restoreTrashItem(item);
      void dataStore.pull();
      setPage(null);
      setRequest(previous => previous + 1);
      if (action === 'purge') {
        setFeedback({ ok: true, message: `حُذف «${item.title}» نهائيًا من السلة.` });
        return;
      }
      const broken = item.dependencies?.filter(link => link.unavailable).map(link => link.label);
      setFeedback({ ok: true, message: `أُعيد «${item.title}» إلى قسمه.` + (broken?.length ? ' راجع الروابط غير المتاحة في ' + broken.join('، ') + '. استعادة المحذوف منها مستقلة.' : '') });
    } catch (error) {
      setFeedback({ ok: false, message: messageOf(error, action === 'purge' ? 'لم يتأكد الحذف النهائي. حدّث السلة للتحقق.' : 'تعذّرت استعادة السجل. تحقق من الاتصال ثم أعد المحاولة.') });
    } finally {
      setRestoring(null);
    }
  };

  const inputCls = isClassic ? filterInput : 'min-h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-sm text-slate-900 focus:bg-white focus-visible:ring-2 focus-visible:ring-blue-600';
  const btnCls = isClassic ? filterButton : 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-semibold text-slate-800 shadow-2xs hover:bg-slate-50 disabled:opacity-50';

  return (
    <section data-midone-admin="trash" aria-labelledby="trash-title" className="mx-auto w-full max-w-6xl space-y-5">
      <div data-midone-admin-heading className={isClassic
        ? 'flex flex-wrap items-center justify-between gap-3'
        : 'flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs sm:p-6'}>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            {!isClassic && (
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-blue-200/80 bg-blue-50 text-blue-700" aria-hidden="true">
                <Trash2 className="size-4" />
              </span>
            )}
            <h1 id="trash-title" className={isClassic ? 'text-2xl font-bold text-slate-900' : 'no-strap text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900'}>
              محذوفات {TRASH_SCREEN_LABELS[section]}
            </h1>
            {!isClassic && !loading && page && (
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-2xs font-bold tabular-nums text-slate-700">
                {recordCount(page.items.length)}
              </span>
            )}
          </div>
          <div className={isClassic ? 'mt-2 flex flex-wrap items-center gap-2' : 'mt-3 flex flex-wrap items-center gap-2'}>
            <TrashLink path={'/' + section} onOpen={onOpen} className={isClassic
              ? 'inline-flex min-h-11 items-center rounded-lg px-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-600'
              : 'inline-flex min-h-11 items-center rounded-xl border border-blue-200 bg-blue-50/70 px-3 text-xs font-bold text-blue-800 hover:bg-blue-100/80 focus-visible:ring-2 focus-visible:ring-blue-600'}>
              العودة إلى {TRASH_SCREEN_LABELS[section]}
            </TrashLink>
            <TrashLink path="/trash" onOpen={onOpen} className={isClassic
              ? 'inline-flex min-h-11 items-center rounded-lg px-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-600'
              : 'inline-flex min-h-11 items-center rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-600'}>
              كل سلال المحذوفات
            </TrashLink>
          </div>
        </div>
        <button type="button" disabled={loading || !!restoring} onClick={() => refresh()} className={isClassic
          ? 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60'
          : 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-xs sm:text-sm font-bold text-slate-800 shadow-2xs hover:bg-slate-50 disabled:opacity-60'}>
          <RefreshCw className="size-4" aria-hidden="true" /> تحديث السلة
        </button>
      </div>

      <form className={isClassic
        ? 'grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white p-3 md:grid-cols-[minmax(0,1.1fr)_minmax(19rem,1fr)_auto] md:items-end'
        : 'grid min-w-0 gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs md:grid-cols-[minmax(0,1.1fr)_minmax(19rem,1fr)_auto] md:items-end'}
        aria-label="تصفية سلة المحذوفات" onSubmit={event => {
          event.preventDefault();
          if (rangeInvalid || restoring) return;
          setFilters({ ...draft, q: draft.q?.trim() });
          refresh();
        }}>
        <label className="grid gap-1 text-xs font-semibold">بحث في المحذوفات
          <span className="relative">
            <Search size={16} className="pointer-events-none absolute start-2.5 top-3.5 text-slate-500" aria-hidden="true" />
            <input type="search" maxLength={120} className={inputCls + ' ps-8'} value={draft.q ?? ''}
              onChange={event => setDraft(previous => ({ ...previous, q: event.target.value }))} placeholder="عنوان السجل" />
          </span>
        </label>
        <QueueDateRange label="تاريخ الحذف" from={draft.from ?? ''} to={draft.to ?? ''}
          onFrom={from => setDraft(previous => ({ ...previous, from }))} onTo={to => setDraft(previous => ({ ...previous, to }))} />
        <label className="grid gap-1 text-xs font-semibold">الترتيب
          <select className={inputCls} value={draft.order} onChange={event => {
            const order = event.target.value === 'oldest' ? 'oldest' : 'newest';
            setDraft(previous => ({ ...previous, order }));
          }}>
            <option value="newest">الأحدث حذفًا</option>
            <option value="oldest">الأقدم حذفًا</option>
          </select>
        </label>
        <div className="flex flex-wrap gap-2 md:col-span-3">
          <button type="submit" className={isClassic
            ? 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50'
            : 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white shadow-2xs hover:bg-blue-700 disabled:opacity-50'} disabled={rangeInvalid || !!restoring}>تطبيق التصفية</button>
          <button type="button" className={btnCls} disabled={!!restoring} onClick={() => {
            setDraft(initialFilters);
            setFilters(initialFilters);
            refresh();
          }}>مسح الفلاتر</button>
        </div>
      </form>
      <div className={isClassic ? 'rounded-2xl border border-slate-200 bg-white' : 'rounded-2xl border border-slate-200/90 bg-white shadow-2xs overflow-hidden'} aria-busy={loading}>
        {feedback && <p role={feedback.ok ? 'status' : 'alert'} className={`mx-4 mt-3 rounded-lg px-3 py-2 text-sm ${feedback.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-rose-50 text-rose-800'}`}>{feedback.message}</p>}
        {listError && (
          <div role="alert" className="m-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">
            <span>{listError}</span>
            <button type="button" className={btnCls} onClick={() => refresh()}>إعادة المحاولة</button>
          </div>
        )}
        {loading && <SkeletonRows label="جارٍ تحميل السجلات المحذوفة…" rows={4} className="p-4" />}
        {!loading && !listError && page?.items.length === 0 && <p className={isClassic ? 'px-4 py-8 text-sm font-semibold text-slate-700' : 'px-4 py-10 text-center text-sm font-semibold text-slate-600'}>{filtered ? 'لا توجد سجلات تطابق البحث والفترة المحددين.' : 'لا توجد سجلات في هذا القسم من السلة.'}</p>}

        {!!page?.items.length && (
          <ul aria-label="السجلات المحذوفة" className="divide-y divide-slate-200">
            {page.items.map(item => {
              const key = `${item.collection}:${item.id}`;
              return (
                <li key={key} className={`grid min-w-0 gap-3 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:px-5 ${isClassic ? '' : 'transition-colors hover:bg-slate-50/70'}`}>
                  <div className="min-w-0">
                    <h2 className="break-words text-sm font-bold text-slate-900">{item.title}</h2>
                    {page.collections.length > 1 && <p className={isClassic ? 'mt-1 text-xs text-slate-600' : 'mt-1.5 inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-2xs font-bold text-slate-700'}>{TRASH_SECTIONS[item.collection].label}</p>}
                  </div>
                  <div className="text-xs text-slate-600 tabular-nums">
                    <p>نُقل إلى السلة في <time dateTime={item.deletedAt}>{formatDay(new Date(item.deletedAt))} · <bdi>{new Date(item.deletedAt).toLocaleTimeString(appLocale(), { ...zoneOptions(), hour: '2-digit', minute: '2-digit' })}</bdi></time></p>
                    {item.retentionDays > 0
                      ? <p className="mt-1">مؤهل للحذف في {formatDay(new Date(Date.parse(item.deletedAt) + item.retentionDays * 86_400_000))}</p>
                      : <p className="mt-1">احتفاظ دون مدة محددة</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" disabled={loading || !!restoring} onClick={() => void changeItem(item, 'restore')} aria-label={`استعادة ${item.title}`}
                      className={isClassic
                        ? 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-60'
                        : 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 text-sm font-bold text-blue-800 transition-colors hover:bg-blue-100/80 disabled:opacity-60'}>
                      <ArchiveRestore className="size-4" aria-hidden="true" /> {restoring === 'restore:' + key ? 'جارٍ الاستعادة…' : 'استعادة'}
                    </button>
                    {canPurge && canPurgeTrashCollection(item.collection) && <button type="button" disabled={loading || !!restoring} onClick={() => void changeItem(item, 'purge')}
                      aria-label={`حذف نهائي ${item.title}`} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-rose-200 px-3 text-sm font-semibold text-rose-800 hover:bg-rose-50 disabled:opacity-60">
                      <Trash2 className="size-4" aria-hidden="true" /> {restoring === 'purge:' + key ? 'بانتظار التأكيد…' : 'حذف نهائي'}
                    </button>}
                  </div>
                  {!!item.dependencies?.length && <div className="sm:col-span-3 space-y-1 text-sm">
                    <strong>{(item.collection === 'mediaFolders' || item.collection === 'media') && item.dependencies.some(link => link.unavailable && (link.label === 'المجلد الأعلى' || link.label === 'مجلد الوسائط الأصلي')) ? 'استعد المجلد الأصلي أو الأعلى أولًا، ثم استعد هذا السجل. لا تُنقل الملفات تلقائيًا.' : 'تُستعاد هذه المادة وحدها. استعادة المرفقات والسجلات المحذوفة مستقلة.'}</strong>
                    {item.dependencies.map(link => <p key={link.label} className={link.unavailable ? 'text-amber-900' : 'text-slate-700'}>
                      {link.label} · {link.total} {link.unavailable ? ' · روابط تحتاج مراجعة أو إصلاح ' + link.unavailable : ' · متاحة'}
                    </p>)}
                  </div>}
                </li>
              );
            })}
          </ul>
        )}
        {(page || cursors.length > 1) && <nav aria-label="صفحات المحذوفات" className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-3">
          <p aria-live="polite" className="text-sm text-slate-700">صفحة {cursors.length}{page ? ' · ' + recordCount(page.items.length) : ''}</p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs font-semibold">سجلات في الصفحة
              <select className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-sm" disabled={!!restoring}
                value={filters.limit} onChange={event => {
                  const limit = event.target.value === '50' ? 50 : 25;
                  setDraft(previous => ({ ...previous, limit }));
                  setFilters(previous => ({ ...previous, limit }));
                  refresh();
                }}>
                <option value={25}>25</option><option value={50}>50</option>
              </select>
            </label>
            <button type="button" className={filterButton} disabled={loading || !!restoring || cursors.length === 1}
              onClick={() => { setPage(null); setCursors(previous => previous.slice(0, -1)); }}>
              <ChevronRight size={16} aria-hidden="true" /> السابق
            </button>
            <button type="button" className={filterButton} disabled={loading || !!restoring || !page?.nextCursor}
              onClick={() => {
                if (!page?.nextCursor) return;
                setPage(null);
                setCursors(previous => [...previous, page.nextCursor]);
              }}>
              التالي <ChevronLeft size={16} aria-hidden="true" />
            </button>
          </div>
        </nav>}
      </div>
    </section>
  );
}
