import { ListPlus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useLiveData } from '../../hooks/useLiveData';
import { dataStore } from '../../services/dataStore';
import { navigateTo } from '../../services/uiEvents';
import { notify } from '../../services/notify';
import { addNewsToRundown, anchorCopyFromNews, canTargetRundown, PULLABLE_NEWS, rundownTargets, type RundownTarget } from '../../services/newsRundown';
import { matchesQuery } from '../../shared/search';
import type { NewsItem, User } from '../../types';

interface Props { news: NewsItem; user: User; dirty?: boolean; onNavigate?: () => void }
const labels = { bulletins: 'قصة في نشرة', episodes: 'فقرة في برنامج' };
const targets = Object.keys(labels) as RundownTarget[];
const button = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-blue-700 hover:bg-blue-50 disabled:opacity-50';

export function NewsRundownAction(props: Props) {
  const { news, user } = props;
  const panel = useId();
  const [open, setOpen] = useState(false);
  const allowed = targets.filter(t => canTargetRundown(user, t));
  if (!allowed.length || !PULLABLE_NEWS.includes(news.status) || !anchorCopyFromNews(news).trim()) return null;
  return <>
    <button type="button" className={button} aria-expanded={open} aria-controls={open ? panel : undefined}
      onClick={() => setOpen(!open)}>
      <ListPlus className="size-4" aria-hidden />{allowed.length === 2 ? 'تحويل إلى قصة أو فقرة' : 'تحويل إلى ' + labels[allowed[0]]}
    </button>
    {open && <DestinationPicker {...props} key={news.id} panel={panel} allowed={allowed} cancel={() => setOpen(false)} />}
  </>;
}

function DestinationPicker({ news, user, dirty, onNavigate, panel, allowed, cancel }: Props & {
  panel: string; allowed: RundownTarget[]; cancel: () => void;
}) {
  useLiveData(['episodes', 'bulletins', 'programs', 'onAir', 'bulletinStories']);
  const [target, selectTarget] = useState(allowed[0]);
  const [id, select] = useState('');
  const [query, search] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const pending = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const options = rundownTargets(user, target).filter(t => matchesQuery(query, t.label));
  const selected = options.find(t => t.id === id);
  const run = async (more: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      if (more) { await dataStore.loadMoreCollection(target); return; }
      if (!selected || dirty) return;
      const result = await addNewsToRundown(news, target, selected.id, user, () => active.current);
      if (!active.current) return;
      notify({ type: 'success', message: result.existing ? 'فُتحت النسخة المرتبطة الموجودة دون تكرار.' : 'حُفظت النسخة في الرانداون. بقي الخبر الأصلي دون تغيير.' });
      onNavigate?.();
      navigateTo.emit(result.path);
    } catch (e) {
      if (active.current) setError(e instanceof Error ? e.message : 'تعذّر إتمام العملية. أعد المحاولة.');
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  };
  return <section id={panel} aria-label="اختيار وجهة الخبر" className="w-full min-w-0 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">
    <div className="flex flex-wrap gap-2">{allowed.map(kind => <button key={kind} type="button" disabled={busy} aria-pressed={target === kind}
      className={button + ' aria-pressed:border-blue-600 aria-pressed:bg-blue-50'}
      onClick={() => { selectTarget(kind); select(''); search(''); setError(''); }}>{labels[kind]}</button>)}</div>
    <p className="text-xs">تُضاف نسخة مستقلة من الملخص أو أول فقرة للمراجعة ويبقى الخبر الأصلي محفوظًا. إذا كان الخبر مرتبطًا بهذه الوجهة، تُفتح نسخته الحالية.</p>
    <input aria-label="بحث في الوجهات" type="search" disabled={busy} value={query} placeholder="بحث بالاسم أو التاريخ…"
      onChange={e => { search(e.target.value); select(''); }} className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3" />
    <select aria-label={target === 'episodes' ? 'حلقة البرنامج' : 'النشرة المستهدفة'} value={selected?.id || ''} disabled={busy}
      className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2" onChange={e => { select(e.target.value); setError(''); }}>
      <option value="">{!options.length ? 'لا توجد وجهة متاحة ضمن النتائج' : target === 'episodes' ? 'اختر حلقة البرنامج' : 'اختر نشرة قيد الإعداد'}</option>
      {options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
    </select>
    {dataStore.collectionHasMore(target) && <button className={button} type="button" disabled={busy} onClick={() => void run(true)}>تحميل المزيد</button>}
    {selected && <p className="break-words text-xs font-semibold">{selected.label}</p>}
    {(dirty || error) && <p role="alert" className="text-rose-700">{dirty ? 'احفظ تعديلات الخبر أولًا.' : error}</p>}
    <div className="flex flex-wrap gap-2">
      <button className="min-h-11 rounded-lg bg-blue-600 px-3 text-xs font-bold text-white disabled:opacity-50" type="button"
        onClick={() => void run(false)} disabled={busy || dirty || !selected}>{busy ? 'جارٍ التحقق…' : 'إضافة وفتح الرانداون'}</button>
      <button className={button} type="button" disabled={busy} onClick={cancel}>إلغاء</button>
    </div>
  </section>;
}
