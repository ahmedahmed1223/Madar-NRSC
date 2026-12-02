import { useEffect, useState } from 'react';
import { ArchiveRestore, ChevronLeft, ChevronRight, RefreshCw, Search, Trash2 } from 'lucide-react';
import { QueueDateRange } from '../components/common/QueueDateRange';
import { TrashLink } from '../components/layout/SectionTrashLink';
import { formatDay } from '../shared/dateFormat';
import { isTrashCollection, isTrashScreen, TRASH_SCREEN_LABELS, TRASH_SECTIONS, type TrashFilters, type TrashItem, type TrashPage, type TrashScreen } from '../shared/trash';
import { dataStore } from '../services/dataStore';
import { RbacService } from '../services/rbacService';
import { listTrash, restoreTrashItem } from '../services/trashClient';
import type { User } from '../types';

const messageOf = (error: unknown, fallback: string) => error instanceof Error && error.name !== 'TypeError' ? error.message : fallback;

export function TrashView({ focusId, user, onOpen }: { focusId?: string | null; user: User; onOpen: (path: string) => void }) {
  const available = new Set(RbacService.availableTrashCollections(user).map(key => TRASH_SECTIONS[key].screen));
  const section = isTrashScreen(focusId) ? focusId : isTrashCollection(focusId) ? TRASH_SECTIONS[focusId].screen : null;
  if (section && available.has(section)) return <SectionTrashView key={section} section={section} onOpen={onOpen} />;
  return (
    <section aria-labelledby="trash-title" className="mx-auto w-full max-w-6xl space-y-5">
      <h1 id="trash-title" className="text-2xl font-bold text-slate-900">سلة المحذوفات</h1>
      {focusId && <p role="alert" className="text-sm text-slate-700">سلة هذا القسم غير متاحة لحسابك.</p>}
      {available.size === 0 ? (
        <p role="status" className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">لا تتوفر سلال محذوفات متاحة لصلاحيات حسابك.</p>
      ) : (
        <ul aria-label="سلال المحذوفات حسب القسم" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {[...available].map(screen => (
            <li key={screen}>
              <TrashLink path={'/trash/' + screen} onOpen={onOpen} className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-600">
                <Trash2 className="size-4 shrink-0" aria-hidden="true" /> محذوفات {TRASH_SCREEN_LABELS[screen]}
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

function SectionTrashView({ section, onOpen }: { section: TrashScreen; onOpen: (path: string) => void }) {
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

  const restore = async (item: TrashItem) => {
    if (restoring) return;
    setRestoring(`${item.collection}:${item.id}`);
    setFeedback(null);
    try {
      await restoreTrashItem(item);
      void dataStore.pull();
      setPage(null);
      setRequest(previous => previous + 1);
      setFeedback({ ok: true, message: `أُعيد «${item.title}» إلى قسمه.` });
    } catch (error) {
      setFeedback({ ok: false, message: messageOf(error, 'تعذّرت استعادة السجل. تحقق من الاتصال ثم أعد المحاولة.') });
    } finally {
      setRestoring(null);
    }
  };

  return (
    <section aria-labelledby="trash-title" className="mx-auto w-full max-w-6xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 id="trash-title" className="text-2xl font-bold text-slate-900">محذوفات {TRASH_SCREEN_LABELS[section]}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <TrashLink path={'/' + section} onOpen={onOpen} className="inline-flex min-h-11 items-center rounded-lg px-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-600">
              العودة إلى {TRASH_SCREEN_LABELS[section]}
            </TrashLink>
            <TrashLink path="/trash" onOpen={onOpen} className="inline-flex min-h-11 items-center rounded-lg px-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-600">
              كل سلال المحذوفات
            </TrashLink>
          </div>
        </div>
        <button type="button" disabled={loading || !!restoring} onClick={() => refresh()} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60">
          <RefreshCw className="size-4" aria-hidden="true" /> تحديث السلة
        </button>
      </div>

      <form className="grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white p-3 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_auto] md:items-end"
        aria-label="تصفية سلة المحذوفات" onSubmit={event => {
          event.preventDefault();
          if (rangeInvalid || restoring) return;
          setFilters({ ...draft, q: draft.q?.trim() });
          refresh();
        }}>
        <label className="grid gap-1 text-xs font-semibold">بحث في المحذوفات
          <span className="relative">
            <Search size={16} className="pointer-events-none absolute start-2.5 top-3.5 text-slate-500" aria-hidden="true" />
            <input type="search" maxLength={120} className={filterInput + ' ps-8'} value={draft.q ?? ''}
              onChange={event => setDraft(previous => ({ ...previous, q: event.target.value }))} placeholder="عنوان السجل" />
          </span>
        </label>
        <QueueDateRange label="تاريخ الحذف" from={draft.from ?? ''} to={draft.to ?? ''}
          onFrom={from => setDraft(previous => ({ ...previous, from }))} onTo={to => setDraft(previous => ({ ...previous, to }))} />
        <label className="grid gap-1 text-xs font-semibold">الترتيب
          <select className={filterInput} value={draft.order} onChange={event => {
            const order = event.target.value === 'oldest' ? 'oldest' : 'newest';
            setDraft(previous => ({ ...previous, order }));
          }}>
            <option value="newest">الأحدث حذفًا</option>
            <option value="oldest">الأقدم حذفًا</option>
          </select>
        </label>
        <div className="flex flex-wrap gap-2 md:col-span-3">
          <button type="submit" className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50" disabled={rangeInvalid || !!restoring}>تطبيق التصفية</button>
          <button type="button" className={filterButton} disabled={!!restoring} onClick={() => {
            setDraft(initialFilters);
            setFilters(initialFilters);
            refresh();
          }}>مسح الفلاتر</button>
        </div>
      </form>
      <div className="rounded-2xl border border-slate-200 bg-white" aria-busy={loading}>
        {feedback && <p role={feedback.ok ? 'status' : 'alert'} className={`mx-4 mt-3 rounded-lg px-3 py-2 text-sm ${feedback.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-rose-50 text-rose-800'}`}>{feedback.message}</p>}
        {listError && (
          <div role="alert" className="m-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">
            <span>{listError}</span>
            <button type="button" className={filterButton} onClick={() => refresh()}>إعادة المحاولة</button>
          </div>
        )}
        {loading && <p role="status" className="px-4 py-5 text-sm text-slate-600">جارٍ تحميل السجلات المحذوفة…</p>}
        {!loading && !listError && page?.items.length === 0 && <p className="px-4 py-8 text-sm font-semibold text-slate-700">{filtered ? 'لا توجد سجلات تطابق البحث والفترة المحددين.' : 'لا توجد سجلات في هذا القسم من السلة.'}</p>}

        {!!page?.items.length && (
          <ul aria-label="السجلات المحذوفة" className="divide-y divide-slate-200">
            {page.items.map(item => {
              const key = `${item.collection}:${item.id}`;
              return (
                <li key={key} className="grid min-w-0 gap-3 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:px-5">
                  <div className="min-w-0">
                    <h2 className="break-words text-sm font-bold text-slate-900">{item.title}</h2>
                    {page.collections.length > 1 && <p className="mt-1 text-xs text-slate-600">{TRASH_SECTIONS[item.collection].label}</p>}
                  </div>
                  <div className="text-xs text-slate-600">
                    <p>نُقل إلى السلة في <time dateTime={item.deletedAt}>{formatDay(new Date(item.deletedAt))}</time></p>
                    {item.retentionDays > 0
                      ? <p className="mt-1">مؤهل للحذف في {formatDay(new Date(Date.parse(item.deletedAt) + item.retentionDays * 86_400_000))}</p>
                      : <p className="mt-1">احتفاظ دون مدة محددة</p>}
                  </div>
                  <button type="button" disabled={loading || !!restoring} onClick={() => void restore(item)} aria-label={`استعادة ${item.title}`}
                    className="inline-flex min-h-11 items-center justify-center gap-2 justify-self-start rounded-lg border border-slate-300 px-3 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-60">
                    <ArchiveRestore className="size-4" aria-hidden="true" /> {restoring === key ? 'جارٍ الاستعادة…' : 'استعادة'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {(page || cursors.length > 1) && <nav aria-label="صفحات المحذوفات" className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-3">
          <p aria-live="polite" className="text-sm text-slate-700">صفحة {cursors.length}{page ? ' · ' + page.items.length + ' سجلًا' : ''}</p>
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
