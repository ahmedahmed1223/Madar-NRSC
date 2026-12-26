import { useEffect, useRef, useState } from 'react';
import { Paperclip, Plus, Sparkles, Trash2, WandSparkles } from 'lucide-react';
import { fromBrief, projectSchema, readTable, sample, sceneKinds, sizes, summary, timeline, type Project } from './project';
import { drawFrame } from './draw';

export function PlanReview({ draft, apply, cancel }: {
  draft: Project; apply: (plan: Project) => void; cancel: () => void;
}) {
  const [source, setSource] = useState(draft.source);
  const [title, setTitle] = useState(draft.title);
  const [index, setIndex] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const shots = timeline(draft);
  const [width,height] = sizes[draft.aspect ?? '16:9'];
  const checked = projectSchema.safeParse({ ...draft, title, source });
  const charts = shots.some(({ shot }) => ['rank','bars','trend','result'].includes(shot.kind));
  useEffect(() => {
    const row = timeline(draft)[index];
    if (canvas.current && row) drawFrame(canvas.current,{ ...draft, title: title.trim(), source: source.trim() || 'لم يُحدّد' },(row.start + row.end)/2);
  }, [draft,index,source,title]);
  return <section aria-label="مراجعة خطة الفيديو" className="min-w-0 space-y-2 rounded-lg border border-teal-600 p-2 [overflow-wrap:anywhere]">
    <strong>مراجعة الخطة · {shots.length} مشاهد · {draft.duration} ث</strong>
    <label>عنوان الخطة · <bdi>{draft.aspect ?? '16:9'}</bdi><input maxLength={72} value={title} onChange={e => setTitle(e.target.value)}/></label>
    <canvas ref={canvas} width={width} height={height} aria-label={'معاينة المشهد ' + (index+1)}
      className="mx-auto block max-h-60 w-full object-contain" style={{ aspectRatio: width + '/' + height }}/>
    <ol className="max-h-56 space-y-1 overflow-y-auto">
      {shots.map(({ shot,start,end },i) => <li key={i}>
        <button type="button" aria-pressed={index === i} onClick={() => setIndex(i)} className="w-full flex-col text-start">
          <span className="w-full">{i+1}. {sceneKinds[shot.kind]} · <bdi dir="ltr">{start}–{end}</bdi> ث</span>
          {(shot.heading || shot.text) && <span className="w-full font-normal">{[shot.heading,shot.text].filter(Boolean).join(' · ')}</span>}
        </button>
      </li>)}
    </ol>
    {!charts && <small>الجدول محفوظ خارج مشاهد النص.</small>}
    <p>{draft.rows.map(r => r.name + ' ' + r.value).join('، ')}</p>
    {draft.sample && <p>يبقى وسم البيانات التدريبية ظاهرًا حتى تراجعه في قسم البيانات.</p>}
    <label>مصدر الخطة<input maxLength={94} value={source} onChange={e => setSource(e.target.value)} /></label>
    {!checked.success && <p role="alert">{source.trim() ? 'راجع العنوان وبيانات الفيديو.' : 'أدخل مصدر المادة قبل الاعتماد.'}</p>}
    <small>سيحلّ هذا الترتيب والبيانات المعروضة محل الحالي. يبقى نص التعليق المخصّص والصوت المرفق. راجع توقيتهما.</small>
    <div className="ag-row">
      <button type="button" className="ag-primary" disabled={!checked.success} onClick={() => checked.success && apply(checked.data)}>اعتماد الخطة</button>
      <button type="button" onClick={cancel}>إلغاء الخطة</button>
    </div>
  </section>;
}

export function DataPanel({ p, update, locked, onRead }: {
  p: Project; update: (patch: Partial<Project>) => void; locked: boolean; onRead: (value: boolean) => void;
}) {
  const [report, setReport] = useState('');
  const [loading, setLoading] = useState(false);
  const [review,setReview] = useState<{ base: Project; draft: Project }>();
  const valid = projectSchema.shape.rows.safeParse(p.rows).success;
  async function ingest(file: File) {
    onRead(true);
    setLoading(true);
    setReport('');
    setReview(undefined);
    try {
      const rows = await readTable(file);
      const draft = { ...p, rows, source: file.name.slice(0, 94), sample: false, prompt: p.prompt.split('\n')[0] };
      if (p.shots || !p.sample || p.source !== sample.source || JSON.stringify(p.rows) !== JSON.stringify(sample.rows)) {
        setReview({base:p,draft}); return;
      }
      update(draft);
      setReport('تم استيراد ' + rows.length + ' صفوف. راجع مصدر البيانات قبل التصدير.');
    } catch (err) { setReport(err instanceof Error ? err.message : 'تعذّرت قراءة البيانات.'); }
    finally { setLoading(false); onRead(false); }
  }
  return <section tabIndex={-1} className="ag-panel ag-data">
    <h2><Sparkles size={18}/> من الفكرة إلى المشاهد</h2>
    <fieldset disabled={loading || locked}>
      <label>وصف المقارنة
        <textarea rows={3} value={p.prompt} maxLength={1000} onChange={e => update({ prompt: e.target.value })}/>
      </label>
      <details>
        <summary>كيف أكتب الفكرة؟</summary>
        <p>اطلب مقارنة أو ترتيبًا أو اتجاهًا، وحدّد المدة والمقاس. أضف اسمًا وقيمة أو نص مشهد في كل سطر. يعمل التحليل على جهازك.</p>
        <p>فيديو عمودي عن زيارات المركز لمدة ٣٠ ثانية، اعرض الاتجاه ثم الترتيب<br/>الأحد: ١٠<br/>الإثنين: ٢٠<br/>المصدر: سجل المركز</p>
      </details>
      <div className="ag-row">
        <button type="button" className="ag-primary" onClick={() => {
          try {
            setReview(undefined);
            const next = fromBrief(p);
            if (p.shots || next.shots || p.source !== next.source || (p.title !== sample.title && p.title !== next.title) ||
                (p.duration !== sample.duration && p.duration !== next.duration)) {
              setReport('');
              setReview({ base:p, draft:next });
              return;
            }
            update({ ...next, prompt: next.prompt.split('\n')[0] });
            setReport('تم تطبيق العنوان والمدة والبيانات المحددة. راجع المشاهد أدناه.');
          } catch (err) { setReport(err instanceof Error ? err.message : 'راجع البيانات.'); }
        }}><WandSparkles size={16}/>تطبيق الوصف</button>
        <label className="ag-file"><Paperclip size={16}/> Excel أو CSV
          <input type="file" accept=".xlsx,.csv,.tsv,.txt" aria-label="استيراد بيانات" onChange={e => {
            const file = e.target.files?.[0]; e.target.value = ''; if (file) void ingest(file);
          }}/>
        </label>
      </div>
      <small>الورقة الأولى، عمود للاسم وآخر للقيمة. من ٢ إلى ٦ صفوف.</small>
      {(loading || report) && <p role="status">{loading ? 'جارٍ استيراد الأرقام…' : report}</p>}
      {review?.base === p && <PlanReview key={JSON.stringify(review.draft)} draft={review.draft} cancel={() => setReview(undefined)}
        apply={next => { update(next); setReview(undefined); setReport('اعتمدت الخطة. عدّل أي مشهد من «تحرير المشاهد».'); }}/>}
      <label>عنوان الفيديو<input value={p.title} maxLength={72} onChange={e => update({ title: e.target.value })}/></label>
      <div className="ag-row"><strong>مراجعة البيانات</strong>{p.sample && <small>مثال تدريبي</small>}</div>
      {p.rows.map((row, i) => <div className="ag-values" key={i}>
        <input aria-label={'اسم البند ' + (i + 1)} maxLength={32} value={row.name}
          onChange={e => update({ rows: p.rows.map((r, k) => k === i ? { ...r, name: e.target.value } : r) })}/>
        <input aria-label={'قيمة البند ' + (i + 1)} inputMode="decimal" maxLength={24} value={row.value}
          onChange={e => update({ rows: p.rows.map((r, k) => k === i ? { ...r, value: e.target.value } : r) })}/>
        <button type="button" aria-label={'حذف البند ' + (i + 1)} disabled={p.rows.length <= 2}
          onClick={() => update({ rows: p.rows.filter((_, k) => k !== i) })}><Trash2 size={15}/></button>
      </div>)}
      {p.rows.length < 6 && <button type="button" onClick={() => update({ rows: [...p.rows, { name: '', value: '' }] })}><Plus size={16}/>إضافة بند</button>}
      {valid ? <output>{summary(p.rows)} · من الأول إلى الأخير</output> : <p role="alert">أكمل الأسماء والأرقام غير السالبة.</p>}
      <label>المصدر الظاهر في الفيديو<input value={p.source} maxLength={94} onChange={e => update({ source: e.target.value })}/></label>
      <label className="ag-check"><input type="checkbox" checked={p.sample} onChange={e => update({sample: e.target.checked})}/>وسم البيانات بأنها تدريبية</label>
    </fieldset>
  </section>;
}
