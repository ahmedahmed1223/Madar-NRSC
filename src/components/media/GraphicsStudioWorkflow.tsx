import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardCheck, FolderOpen, Library, PencilRuler } from 'lucide-react';
import { confirmDialog, promptDialog } from '../../services/dialogs';
import { ApiError } from '../../services/http';
import { formatGraphicsDate, GraphicsActions, GraphicsFilters } from './GraphicsCatalog';
import { GraphicsBrandKit } from './GraphicsBrandKit';
import { GraphicsRevisionHistory } from './GraphicsRevisionComparison';
import { type OgrafTemplateDocument } from '../../shared/ografTemplateDocument';
import type { User } from '../../types';
import { GraphicsCanvas, GraphicsPreview } from './GraphicsCanvas';
import { ApprovedOgrafFields, type StoryGrafDraft } from '../bulletins/ApprovedOgrafFields';
import {
  approveGraphicsReview, returnGraphicsReview, approvedGraphicsPackageUrl, getGraphicsReview, graphicsReviewPackageUrl,
  listApprovedGraphics, listGraphicsReviewQueue, stageGraphicsCandidate, listGraphicsCandidates, manageGraphicsApproval,
  getApprovedGraphicsFields, approvedGraphicsPosterUrl,
  type GraphicsChange, type GraphicsListQuery,
  type GraphicsDraftSummary, type GraphicsLibraryItem, type GraphicsReviewItem, type GraphicsCandidateSummary,
} from '../../services/graphicsStudioDraftsApi';

type Review = Awaited<ReturnType<typeof getGraphicsReview>> & { ownerId: string };
export type GraphicsReviewer = Pick<User, 'id' | 'role'>;

function GraphicThumbnail({ item }: { item: GraphicsLibraryItem }) {
  const [preview, setPreview] = useState<OgrafTemplateDocument | 'still' | 'missing'>();
  const [play, setPlay] = useState(false);
  const [time, setTime] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    void getApprovedGraphicsFields(item.id, request.signal).then(data => {
      if (!request.signal.aborted) setPreview(data.revision === item.revision ? data.document ?? 'still' : 'missing');
    }).catch(() => { if (!request.signal.aborted) setPreview('missing'); });
    return () => request.abort();
  }, [item.id, item.revision]);
  const doc = typeof preview === 'object' ? preview : undefined;
  useEffect(() => {
    if (!play || !doc) return;
    const duration = Math.max(...doc.layers.map(layer => layer.endMs));
    const start = performance.now();
    const timer = window.setInterval(() => setTime(Math.floor(performance.now() - start) % duration), 50);
    return () => window.clearInterval(timer);
  }, [play, doc]);
  return <button type="button" aria-label={'حركة ' + item.name} disabled={!doc} aria-pressed={play}
    onMouseEnter={event => { if (event.currentTarget.matches(':hover') && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) setPlay(true); }}
    onMouseLeave={() => setPlay(false)} onBlur={() => setPlay(false)} onClick={() => setPlay(value => !value)}
    className="grid w-36 max-w-full shrink-0 place-items-center overflow-hidden rounded-lg bg-slate-900 text-xs text-white">
    {!preview ? <span className="p-2">تحميل الصورة…</span>
      : preview === 'missing' ? <span className="p-2">لا تتوفر صورة</span>
        : preview === 'still' ? <img alt={'صورة ' + item.name} loading="lazy" src={approvedGraphicsPosterUrl(item.id, item.revision)}
          onError={() => setPreview('missing')} />
        : <GraphicsCanvas document={preview} animate={play} timeMs={play ? time : Math.max(...preview.layers.map(layer => layer.startMs))} />}
  </button>;
}

export function focusGraphicsSection(section: 'design' | 'drafts' | 'review' | 'library') {
  const heading = document.getElementById('graphics-' + section + '-heading');
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: 'start' });
}

export function GraphicsStudioSections({ designer = false, reviewer, onNavigate = focusGraphicsSection }: {
  designer?: boolean; reviewer?: GraphicsReviewer; onNavigate?: typeof focusGraphicsSection;
}) {
  const sections = [
    { key: 'design', label: 'التصميم', icon: PencilRuler, visible: designer },
    { key: 'drafts', label: 'مسوداتي', icon: FolderOpen, visible: designer },
    { key: 'review', label: 'المراجعات', icon: ClipboardCheck, visible: !!reviewer },
    { key: 'library', label: 'المكتبة المعتمدة', icon: Library, visible: true },
  ] as const;
  return <nav aria-label="أقسام استوديو الجرافيك" className="flex flex-wrap gap-1 border-y border-slate-200 py-1">
    {sections.map(({ key, label, icon: Icon, visible }) => visible && <button key={key} type="button"
      aria-controls={'graphics-' + key + '-heading'} onClick={() => onNavigate(key)}
      className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-bold text-slate-800 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-700">
      <Icon size={16} aria-hidden="true" />{label}
    </button>)}
  </nav>;
}

function LibraryPreview({ item, onDuplicate }: {
  item: GraphicsLibraryItem; onDuplicate?: (doc: OgrafTemplateDocument) => void;
}) {
  const [fields, setFields] = useState<StoryGrafDraft>();
  return <div className="w-full max-w-xl">
    <ApprovedOgrafFields context="library" editable reference={{ candidateId: item.id, revision: item.revision }}
      draft={fields} onChange={setFields} onDuplicate={onDuplicate} />
  </div>;
}

const states: Record<GraphicsCandidateSummary['state'], string> = {
  pending_certification: 'بانتظار التصديق',
  certifying: 'التصديق جارٍ',
  verified_evidence: 'نجح التصديق. بانتظار اعتماد مراجع آخر في القسم.',
  certification_failed: 'فشل التصديق ولم يُعتمد القالب. راجع الحقول وأعد المحاولة.',
  approved: 'اعتُمد القالب وأضيف إلى مكتبة القسم.',
  changes_requested: 'أعاد المراجع القالب للتعديل. احفظ التغييرات ثم أرسل النسخة الجديدة للفحص.',
};

export function GraphicsStudioWorkflow({ reviewer, draft, drafts, reviewSlot, onDuplicate, onRefresh, action = 'inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-900 hover:bg-slate-50 disabled:opacity-50' }: {
  reviewSlot?: HTMLDivElement | null;
  drafts?: ReactNode;
  onRefresh?: () => void;
  reviewer?: GraphicsReviewer; draft?: GraphicsDraftSummary; action?: string; onDuplicate?: (doc: OgrafTemplateDocument) => void;
}) {
  const [page, setPage] = useState<Awaited<ReturnType<typeof listApprovedGraphics>>>();
  const [pending, setPending] = useState<Awaited<ReturnType<typeof listGraphicsReviewQueue>>>();
  const canSelfApprove = pending?.canSelfApprove === true && (reviewer?.role === 'ADMIN' || reviewer?.role === 'SUPER_ADMIN');
  const queue = pending?.items.filter(item => item.ownerId !== reviewer?.id || canSelfApprove);
  const [selected, setSelected] = useState<Review | null>(null);
  const [preview, setPreview] = useState<string>();
  const [thumbnails, setThumbnails] = useState(false);
  const [order, setOrder] = useState('default');
  const [recent, setRecent] = useState<string[]>([]);
  const displayed = page?.items.slice();
  if (order === 'usage') displayed?.sort((a, b) => (b.usageCount ?? 0) - (a.usageCount ?? 0));
  if (order === 'recent') displayed?.sort((a, b) => recent.lastIndexOf(b.id) - recent.lastIndexOf(a.id));
  if (order === 'category') displayed?.sort((a, b) => (a.category || '').localeCompare(b.category || '', 'ar'));
  const [compare, setCompare] = useState<string>();
  const [candidate, setCandidate] = useState<GraphicsCandidateSummary>();
  const [refreshNumber, setRefreshNumber] = useState(0);
  const [query, setQuery] = useState<GraphicsListQuery>({ page: 1 });
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const refreshId = useRef(0);

  async function refresh(signal: AbortSignal) {
    const id = ++refreshId.current;
    const [library, reviews] = await Promise.all([
      listApprovedGraphics(signal, query),
      reviewer ? listGraphicsReviewQueue(signal) : undefined,
    ]);
    if (!signal.aborted && id === refreshId.current) { setPage(library); setPending(reviews); setCompare(undefined); }
  }

  async function perform(work: (signal: AbortSignal) => Promise<void>, failure: string) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError('');
    setStatus('');
    try { await work(controller.signal); }
    catch (e) {
      if (!controller.signal.aborted) setError(e instanceof ApiError && [400, 403, 409].includes(e.status) && !e.message.startsWith('HTTP ') ? e.message : failure);
    }
    finally {
      if (operation.current === controller) {
        operation.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    setPage(undefined);
    setPreview(undefined);
    setPending(undefined);
    setSelected(null);
    setBusy(false);
    void refresh(controller.signal).catch(() => {
      if (!controller.signal.aborted) setError('تعذر تحميل القوالب. جرّب تحديث القائمة.');
    });
    return () => { controller.abort(); operation.current?.abort(); operation.current = null; };
  }, [reviewer?.id, reviewer?.role, query]);

  const revision = candidate?.draftId === draft?.id && candidate?.revision === draft?.revision ? candidate : undefined;
  const reading = useRef<AbortController | null>(null);
  useEffect(() => {
    setCandidate(undefined);
    if (!draft) return;
    const controller = new AbortController();
    reading.current = controller;
    void listGraphicsCandidates(draft.id, controller.signal).then(({ items }) => {
      if (!controller.signal.aborted) setCandidate(items.find(item => item.revision === draft.revision));
    }).catch(() => {
      if (!controller.signal.aborted) setError('تعذّر تحميل حالة التصديق. حدّث القائمة للتحقق.');
    });
    return () => controller.abort();
  }, [draft?.id, draft?.revision, refreshNumber]);

  const submit = () => draft && void perform(async signal => {
    // A slow history response cannot replace the result of a later certification.
    reading.current?.abort();
    const request = await stageGraphicsCandidate(draft.id, draft.revision, signal);
    if (signal.aborted) return;
    setCandidate(request);
    onRefresh?.();
    if (reviewer && request.state === 'verified_evidence') {
      try { await refresh(signal); }
      catch { if (!signal.aborted) setError('نجح التصديق. حدّث قائمة الجرافيك لقراءة المراجعات المتاحة.'); }
    }
  }, 'لم يؤكّد الخادم الإرسال. أعد فتح أحدث مراجعة ثم حاول مجددًا.');

  const openReview = (item: GraphicsReviewItem) => void perform(async signal => {
    setSelected(null);
    const reviewed = await getGraphicsReview(item.ownerId, item.id, signal);
    if (signal.aborted) return;
    if (reviewed.state !== 'verified_evidence' || reviewed.id !== item.id || reviewed.revision !== item.revision) {
      setError('تغيّرت المراجعة أو لم يكتمل فحصها. حدّث قائمة الجرافيك.');
      return;
    }
    setSelected({ ...reviewed, ownerId: item.ownerId });
  }, 'لم تعد هذه المراجعة متاحة. حدّث قائمة المراجعة.');

  const approve = (reviewed: Review) => void perform(async signal => {
    const own = reviewed.ownerId === reviewer?.id;
    if (own && !canSelfApprove) return;
    if (!await confirmDialog({ title: 'اعتماد القالب', message:
      (own ? 'هذا القالب من تصميمك. سيُسجّل الاعتماد باسمك دون مراجع آخر. ' : '') +
      'هل فحصت حزمة «' + reviewed.name + '» للمراجعة ' + reviewed.revision + ' وتريد إتاحتها في مكتبة قسمك؟',
      confirmLabel: 'اعتماد القالب', cancelLabel: 'إلغاء' }) || signal.aborted) return;
    await approveGraphicsReview(reviewed.ownerId, reviewed.id, reviewed.revision, reviewed.packageSha256, signal);
    if (signal.aborted) return;
    setSelected(null);
    if (own) setRefreshNumber(n => n + 1);
    onRefresh?.();
    setStatus('اعتمدت المراجعة وأصبحت متاحة في المكتبة.');
    try { await refresh(signal); }
    catch { if (!signal.aborted) setError('تمّت الموافقة، لكن القائمة لم تتحدّث بعد. حدّثها يدويًا.'); }
  }, 'لم يؤكّد الخادم الاعتماد. حدّث القائمة قبل إعادة المحاولة.');

  const requestChanges = (item: Review) => void perform(async signal => {
    const note = await promptDialog({ title: 'إعادة «' + item.name + '» للتعديل', label: 'ما المطلوب من المصمم؟',
      message: 'تظهر الملاحظة للمصمم على المراجعة ' + item.revision + ' فقط. الحد الأقصى ١٠٠٠ حرف.',
      required: true, multiline: true, confirmLabel: 'إعادة للمصمم' });
    if (!note?.trim() || signal.aborted) return;
    if (note.trim().length > 1000) { setError('اختصر الملاحظة إلى ١٠٠٠ حرف أو أقل.'); return; }
    await returnGraphicsReview(item.ownerId, item.id, item.revision, item.packageSha256, note.trim(), signal);
    if (signal.aborted) return;
    setSelected(null);
    setStatus('أُعيدت المراجعة للمصمم.');
    try { await refresh(signal); }
    catch { if (!signal.aborted) setError('أُعيد القالب. حدّث قائمة المراجعة.'); }
  }, 'تعذّر تأكيد الإعادة. حدّث القائمة قبل المحاولة مجددًا.');

  const manage = (item: GraphicsLibraryItem, change: GraphicsChange) => void perform(async signal => {
    await manageGraphicsApproval(item, change, signal);
    if (signal.aborted) return;
    setPreview(undefined);
    await refresh(signal);
  }, 'تعذّر تحديث القالب. راجع صلاحيتك وطول التصنيف ثم حدّث القائمة.');
  const submitAction = draft && (!revision || revision.state === 'certification_failed') && <button type="button" className={action} disabled={busy} onClick={submit}>
    {revision ? 'إعادة محاولة التصديق' : 'إرسال المراجعة المحفوظة للتصديق'}</button>;
  return <div dir="rtl" className="min-w-0 space-y-3">
    {!drafts && reviewer && <GraphicsStudioSections reviewer={reviewer} />}
    <div className="flex flex-wrap gap-2">
      {reviewSlot ? createPortal(submitAction, reviewSlot) : submitAction}
      <button type="button" className={action} disabled={busy} onClick={() => {
        setSelected(null);
        setPreview(undefined);
        setRefreshNumber(n => n + 1);
        onRefresh?.();
        void perform(refresh, 'تعذر تحديث القائمة. حاول مجددًا.');
      }}>تحديث قائمة الجرافيك</button>
    </div>
    {revision && <p role={revision.state === 'certification_failed' ? 'alert' : 'status'} className={revision.state === 'certification_failed' ? 'text-sm text-rose-700' : 'text-sm'}>
      {revision.state === 'pending_certification' ? 'أُرسلت المراجعة ' + revision.revision + ' للتصديق. لم تُعتمد بعد.'
        : revision.state === 'verified_evidence' && canSelfApprove
          ? 'نجح التصديق. افتح القالب في قائمة المراجعة لفحص الحزمة واعتمادها في مكتبة القسم.' : states[revision.state]}
      {revision.changeRequest && <span className="block whitespace-pre-wrap break-words font-bold">{revision.changeRequest}</span>}
    </p>}
    {status && <p role="status" className="text-sm">{status}</p>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {drafts}
    {reviewer && <section aria-labelledby="graphics-review-heading" className="min-w-0 space-y-2 border-t border-slate-200 pt-3">
      <h2 id="graphics-review-heading" tabIndex={-1} className="scroll-mt-24 text-base font-bold">بانتظار المراجعة</h2>
      {!queue ? <p className="text-sm">قائمة المراجعة غير محمّلة.</p>
        : queue.length === 0 ? <p className="text-sm">لا توجد مراجعات تنتظر قرارك.</p>
          : <ul className="flex flex-wrap gap-2">{queue.map(item => <li className="min-w-0" key={item.id}><button type="button" className={action + ' max-w-full break-words text-start'}
            disabled={busy} onClick={() => openReview(item)}>{item.name} · مراجعة {item.revision}{item.ownerId === reviewer.id && ' · من تصميمك'}</button></li>)}</ul>}
      {selected && (selected.ownerId !== reviewer.id || canSelfApprove) && <div className="space-y-2">
        <p className="text-sm">{selected.name} · مراجعة {selected.revision}</p>
        {selected.document && <GraphicsPreview document={selected.document} />}
        <div className="flex flex-wrap gap-2">
          <a className={action} href={graphicsReviewPackageUrl(selected.ownerId, selected.id)}>تنزيل الحزمة للفحص</a>
          <button type="button" className={action} disabled={busy} onClick={() => approve(selected)}>
            {selected.ownerId === reviewer.id ? 'اعتماد قالبي بعد الفحص' : 'اعتماد القالب بعد الفحص'}
          </button>
          {selected.ownerId !== reviewer.id && <button type="button" className={action} disabled={busy} onClick={() => requestChanges(selected)}>إعادة للتعديل</button>}
        </div>
      </div>}
    </section>}
    <section aria-labelledby="graphics-library-heading" className="min-w-0 space-y-2 border-t border-slate-200 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="graphics-library-heading" tabIndex={-1} className="scroll-mt-24 text-base font-bold">القوالب المعتمدة</h2>
        <select className="min-h-11 rounded-lg border border-slate-300 px-2 text-sm" aria-label="ترتيب قوالب الصفحة"
          value={order} onChange={e => setOrder(e.target.value)}>
          <option value="default">ترتيب الصفحة</option>
          <option value="recent">آخر ما عاينت في الصفحة</option>
          <option value="usage">الأكثر استخدامًا في الصفحة</option>
          <option value="category">حسب تصنيف الصفحة</option>
        </select>
        <button type="button" className={action} aria-pressed={thumbnails} onClick={() => setThumbnails(!thumbnails)}>
          {thumbnails ? 'إخفاء الصور المصغّرة' : 'عرض الصور المصغّرة'}
        </button>
      </div>
      <GraphicsFilters page={page} query={query} setQuery={setQuery} action={action} busy={busy} />
      {(reviewer || drafts) && <GraphicsBrandKit items={page?.items ?? []} action={action} busy={busy} onDuplicate={onDuplicate} />}
      {!page ? <p className="text-sm">قائمة المعتمد غير محمّلة.</p>
        : page.items.length === 0 ? <p className="text-sm">{query.q || query.category || query.favorite || query.folder === 'archive'
          ? 'لا توجد نتائج مطابقة.' : 'لا توجد قوالب معتمدة في نطاقك.'}</p>
          : <ul className="divide-y divide-slate-200">{displayed?.map(item => <li key={item.id} className="flex flex-wrap items-center gap-2 py-2">
            {thumbnails && <GraphicThumbnail key={item.revision} item={item} />}
            <div className="min-w-0 flex-auto break-words">
              <span className="text-sm">{item.name} · مراجعة {item.revision} · {item.selfApproved ? 'اعتماد ذاتي' : 'اعتماد'} {item.reviewedByName}</span>
              <p className="text-xs text-slate-600">{item.category || 'بلا تصنيف'} · {formatGraphicsDate(item.reviewedAt)}
                {item.usageCount != null && <span> · عدد الاستخدامات المتاحة لك {item.usageCount}</span>}
              </p>
            </div>
            <GraphicsActions item={item} action={action} busy={busy} canManage={!!reviewer} onChange={change => manage(item, change)} />
            <button type="button" className={action} disabled={busy} aria-expanded={preview === item.id}
              onClick={() => {
                if (preview !== item.id) setRecent(old => [...old.filter(id => id !== item.id), item.id].slice(-100));
                setCompare(undefined); setPreview(preview === item.id ? undefined : item.id);
              }}>
              {preview === item.id ? 'إغلاق المعاينة' : 'معاينة'}
            </button>
            {(item.revisionCount ?? 0) > 1 && <button type="button" className={action} disabled={busy}
              aria-expanded={compare === item.id} onClick={() => { setPreview(undefined); setCompare(compare === item.id ? undefined : item.id); }}>
              {compare === item.id ? 'إغلاق المقارنة' : 'مقارنة المراجعات'}
            </button>}
            <a className={action} href={approvedGraphicsPackageUrl(item.id)} aria-label={'تنزيل حزمة ' + item.name}>تنزيل الحزمة</a>
            {compare === item.id && <GraphicsRevisionHistory item={item} />}
            {preview === item.id && <LibraryPreview key={item.revision} item={item} onDuplicate={onDuplicate} />}
          </li>)}</ul>}
    </section>
  </div>;
}
