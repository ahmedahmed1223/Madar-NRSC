import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown, ExternalLink, GitBranch, RefreshCw } from 'lucide-react';
import { authClient } from '../../services/authClient';
import { dataStore } from '../../services/dataStore';
import { apiFetch, ApiError } from '../../services/http';
import { statusLabel } from '../../shared/labels';
import { requestStatusName } from '../../shared/production';
import { mergeProductionItems, PRODUCTION_RECORD_LABELS, PRODUCTION_RELATION_LABELS, productionRecordKey,
  type ProductionRef, type ProductionRelationsPage, type RelatedProductionItem } from '../../shared/productionRelations';

const subscribeScope = (notify: () => void) => dataStore.subscribe(() => notify());
const button = 'inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg px-3 text-sm font-semibold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-50';
type State = { scope: string; items: RelatedProductionItem[]; complete: boolean; cursor?: string };
const sourceKinds = new Set(Object.keys(PRODUCTION_RECORD_LABELS));
const statusKind = { news: 'news', programs: 'program', episodes: 'episode', tasks: 'task' } as const;
function status(item: RelatedProductionItem) {
  if (!item.status) return '';
  return item.ref.kind === 'requests' ? requestStatusName(item.status)
    : statusLabel(item.status, statusKind[item.ref.kind as keyof typeof statusKind]);
}

/** Read-only explicit-source links. Closed panels issue no requests; labels never persist across scope changes. */
export function RelatedProductionPanel({ source, initiallyOpen = false }: { source: ProductionRef; initiallyOpen?: boolean }) {
  return <ProductionPanel key={productionRecordKey(source)} source={source} initiallyOpen={initiallyOpen} />;
}
function ProductionPanel({ source, initiallyOpen }: { source: ProductionRef; initiallyOpen: boolean }) {
  const region = useId();
  const actor = authClient.getSession()?.user.id;
  const scope = useSyncExternalStore(subscribeScope, () => actor ? dataStore.foregroundScope(actor) : null, () => null);
  const [open, setOpen] = useState(initiallyOpen);
  const [data, setData] = useState<State>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [kind, setKind] = useState('');
  const controller = useRef<AbortController | null>(null);
  const pending = useRef(false);
  const current = data?.scope === scope ? data : undefined;
  const sourceKey = productionRecordKey(source);
  const currentAuthority = () => !!actor && !!scope && authClient.getSession()?.user.id === actor && dataStore.foregroundScope(actor) === scope;
  const stop = () => { controller.current?.abort(); controller.current = null; pending.current = false; };
  const load = async (cursor?: string) => {
    if (!open || !currentAuthority() || pending.current || !scope) return;
    const abort = new AbortController(); controller.current = abort; pending.current = true;
    const prior = cursor && current?.cursor === cursor ? current.items : [];
    setBusy(true); setError('');
    if (!cursor) setData(undefined);
    try {
      const path = `/api/v1/work-focus/records/${encodeURIComponent(source.kind)}/${encodeURIComponent(source.id)}/production${cursor ? '?cursor=' + encodeURIComponent(cursor) : ''}`;
      const result = await apiFetch<ProductionRelationsPage>(path, { signal: abort.signal, cache: 'no-store' });
      if (abort.signal.aborted || !currentAuthority() || result.scope.userId !== actor ||
        result.scope.dbId !== dataStore.workspaceDatabase(actor!) || productionRecordKey(result.source) !== sourceKey) return;
      setData({ scope, items: mergeProductionItems(prior, result.items), complete: result.complete, cursor: result.nextCursor });
    } catch (cause) {
      if (abort.signal.aborted || !currentAuthority()) return;
      if (cause instanceof ApiError && [401,403,404,409].includes(cause.status)) setData(undefined);
      setError(cause instanceof ApiError && cause.status === 409 ? 'تغيّرت البيانات؛ حدّث العناصر المرتبطة.'
        : cause instanceof ApiError && [401,403,404].includes(cause.status) ? 'السجل غير متاح ضمن صلاحياتك الحالية.' : 'تعذّر جلب العناصر من الخادم. حاول مجددًا.');
    } finally {
      if (controller.current === abort) { pending.current = false; controller.current = null; setBusy(false); }
    }
  };
  useEffect(() => {
    stop(); setData(undefined); setError(''); setBusy(false);
    if (!open || !scope) return;
    void load();
    const off = dataStore.subscribe(event => {
      if (event.type === 'storage-warning' || (event.type === 'data-changed' && event.collections.some(name =>
        ['users', 'roles', 'settings'].includes(name) || sourceKinds.has(name)))) {
        stop(); setData(undefined); setBusy(false); setError('تغيّرت البيانات؛ حدّث العناصر المرتبطة.');
      }
    });
    return () => { off(); stop(); };
    // Authorization and explicit reloads own this read; changes never trigger a background scan.
  }, [scope, open, refresh, sourceKey]);
  const visible = current?.items.filter(item => !kind || item.ref.kind === kind) ?? [];
  const kinds = Object.keys(PRODUCTION_RECORD_LABELS).filter(k => current?.items.some(item => item.ref.kind === k));
  return <section aria-label="العناصر الإنتاجية المرتبطة" className="min-w-0 rounded-xl border border-slate-200 bg-white">
    <button type="button" aria-expanded={open} aria-controls={region} className={button + ' w-full text-start '+(open?'bg-blue-50':'')} onClick={() => setOpen(value => !value)}>
      <GitBranch size={16} aria-hidden="true" /> العناصر المرتبطة
      <ChevronDown size={16} aria-hidden="true" className={'madar-linked-disclosure ms-auto shrink-0 ' + (open ? 'rotate-180' : '')} />
    </button>
    {open && <div id={region} aria-busy={busy} className="space-y-2 border-t border-slate-200 px-3 py-2 sm:px-4">
      {!current && <p className="text-xs leading-relaxed text-slate-600">روابط مسجلة من المصدر؛ فتحها لا يغيّر حالة العمل أو الاعتماد.</p>}
      {!scope && <p role="status" className="text-sm text-slate-600">اتصل بالخادم لعرض العناصر المصرّح بها.</p>}
      {scope && busy && !current && <div role="status" className="space-y-2 text-sm text-slate-600"><span>جارٍ جلب العناصر…</span><div aria-hidden="true" className="h-8 rounded-lg bg-slate-100" /></div>}
      {error && <div className="flex flex-wrap items-center justify-between gap-2"><p role="alert" className="text-sm text-slate-700">{error}</p>
        <button className={button} type="button" disabled={!scope || busy} onClick={() => { setKind(''); setRefresh(n => n + 1); }}><RefreshCw size={15} aria-hidden="true" /> تحديث</button></div>}
      {current && <>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="min-w-0 flex-1">
            <p role="status" className="text-sm font-semibold text-slate-800">{current.complete ? 'العناصر المتاحة' : 'العناصر المتاحة حتى الآن'}: <span className="tabular-nums">{current.items.length}</span></p>
            <p className="text-xs leading-relaxed text-slate-600">روابط مسجلة من المصدر؛ فتحها لا يغيّر حالة العمل أو الاعتماد.</p>
          </div>
          <button type="button" className={button+' shrink-0'} disabled={busy} onClick={() => { setKind(''); setRefresh(n => n + 1); }}><RefreshCw size={15} aria-hidden="true" /> تحديث</button>
        </div>
        {kinds.length > 1 && <label className="grid gap-1 text-xs font-semibold text-slate-700">نوع العنصر
          <select className="min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm" value={kind} onChange={event => setKind(event.target.value)}>
            <option value="">كل الأنواع المعروضة</option>
            {kinds.map(value => <option key={value} value={value}>{PRODUCTION_RECORD_LABELS[value as keyof typeof PRODUCTION_RECORD_LABELS]}</option>)}
          </select></label>}
        {visible.length > 0 ? <ul className="divide-y divide-slate-200 border-y border-slate-200">
          {visible.map(item => <li key={productionRecordKey(item.ref)} className="min-w-0">
            <a href={item.path} target="_blank" rel="noopener" aria-label={item.title + ' (يفتح في تبويب جديد)'} className="group flex min-h-11 min-w-0 items-center gap-3 rounded-lg px-2 py-2 text-start hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="wrap-anywhere text-sm font-semibold text-blue-800 group-hover:underline">{item.title}</p>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                  <span>{PRODUCTION_RECORD_LABELS[item.ref.kind]}</span>{status(item) && <span className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-semibold text-slate-700">{status(item)}</span>}
                  <span>{item.relations.map(relation => PRODUCTION_RELATION_LABELS[relation]).join(' · ')}</span>
                </div>
              </div>
              <span className="flex shrink-0 items-center gap-1 text-blue-800"><span className="hidden text-xs font-semibold sm:inline">فتح</span><ExternalLink size={15} aria-hidden="true" /></span>
            </a>
          </li>)}
        </ul> : <p className="text-sm text-slate-600">{kind ? 'لا توجد عناصر مطابقة للنوع المعروض.' : current.complete ? 'لا توجد روابط متاحة لهذا السجل.' : 'لم تظهر روابط في الجزء المقروء بعد.'}</p>}
        {!current.complete && <p className="rounded-lg bg-slate-50 p-2 text-xs leading-relaxed text-slate-700">النتائج غير مكتملة. لا تمثل العناصر المعروضة إجماليًا مؤكدًا.</p>}
        {current.cursor && <button className={button + ' w-full justify-center border border-slate-300'} type="button" disabled={busy} onClick={() => void load(current.cursor)}>{busy ? 'جارٍ القراءة…' : 'عرض المزيد'}</button>}
      </>}
    </div>}
  </section>;
}
