import { useEffect, useMemo, useRef, useState } from 'react';
import { ChartColumn, ChevronLeft, ChevronRight, ClipboardPaste, FileText, LayoutTemplate, Paperclip, Plus, Sparkles, Trash2, WandSparkles } from 'lucide-react';
import { amount, fitDuration, fromBrief, narrative, projectSchema, readTable, sample, sceneKinds, sizes, summary, table, timeline, type Project } from './project';
import { drawFrame } from './draw';
import { starterPlan, starters } from './starters';
import './dataTools.css';

export function pastedTable(text:string) {
  if (!text.trim() || text.length > 2000) throw Error('الصق من صفّين إلى ستة، في عمودين فقط.');
  return table(text.split(/\r\n?|\n/).map(line => line.split(line.includes('\t') ? '\t' : /[;،,]/).map(cell=>cell.trim())));
}

export function revealEditor(from:HTMLElement,target:'sources'|'presets'|'rows') {
  const anchor = from.closest('.ag-work')?.querySelector<HTMLElement>('[data-ag-jump="'+target+'"]');
  if (!anchor) return;
  let details = anchor.closest('details');
  while (details) {
    details.open=true;
    details=details.parentElement?.closest('details') ?? null;
  }
  anchor.focus({preventScroll:true});
  anchor.scrollIntoView({block:'center'});
}

const categories = ['الأرقام والرسوم','النصوص والتقارير','منصات التواصل'];
const category = (i:number)=>starters[i].charts ? 0 : i>=starters.length-2 ? 2 : 1;

export function PlanReview({ draft, apply, cancel }: {
  draft: Project; apply: (plan: Project) => void; cancel: () => void;
}) {
  const [source, setSource] = useState(draft.source);
  const [title, setTitle] = useState(draft.title);
  const [duration,setDuration] = useState(draft.duration);
  const [index, setIndex] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const possible = Number.isInteger(duration) && duration >= Math.max(6,draft.shots?.length ?? 3) && duration <= 90;
  const plan = useMemo(()=>!possible ? draft : { ...draft, duration, shots:draft.shots && fitDuration(draft.shots,duration) },[draft,duration,possible]);
  const shots = timeline(plan);
  const [width,height] = sizes[draft.aspect ?? '16:9'];
  const checked = projectSchema.safeParse({ ...plan, title, source });
  const charts = shots.some(({ shot }) => ['rank','bars','trend','result'].includes(shot.kind));
  useEffect(() => {
    const row = timeline(plan)[index];
    if (canvas.current && row) drawFrame(canvas.current,{ ...plan, title: title.trim(), source: source.trim() || 'لم يُحدّد' },(row.start + row.end)/2);
  }, [plan,index,source,title]);
  return <section aria-label="مراجعة خطة الفيديو" className="ag-plan min-w-0 space-y-2 rounded-lg border border-teal-600 p-2 [overflow-wrap:anywhere]">
    <strong>مراجعة الخطة · {shots.length} مشاهد · {plan.duration} ث</strong>
    <label>مدة الخطة بالثواني<input type="number" min={Math.max(6,shots.length)} max={90} value={duration || ''}
      onChange={e => setDuration(Number(e.target.value))}/></label>
    {!possible && <small role="alert">اختر من ٦ إلى ٩٠ ثانية كاملة مع ثانية على الأقل لكل مشهد.</small>}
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
    {checked.success && <details>
      <summary>التعليق وتوصيات العرض</summary>
      <p>{checked.data.script || narrative(checked.data)}</p>
      <small>راجع النص في قسم الصوت. {shots.some(({shot}) => shot.text.split(/\s+/).length > shot.seconds * 3)
        ? 'بعض النصوص طويلة للمدّة المقترحة. اختصرها أو زد زمن قراءتها.' : 'تحقّق من تزامن الصوت مع بداية كل مشهد.'}</small>
    </details>}
    {!checked.success && <p role="alert">{source.trim() ? 'راجع العنوان وبيانات الفيديو.' : 'أدخل مصدر المادة قبل الاعتماد.'}</p>}
    <small>سيحلّ هذا الترتيب والبيانات المعروضة محل الحالي. يبقى نص التعليق المخصّص والصوت المرفق. راجع توقيتهما.</small>
    <div className="ag-row">
      <button type="button" className="ag-primary" disabled={!checked.success || !possible} onClick={() => checked.success && possible && apply(checked.data)}>اعتماد الخطة</button>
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
  const [presetIndex,setPresetIndex] = useState(0);
  const [paste,setPaste]=useState('');
  const [pasteError,setPasteError]=useState('');
  const reviewBox=useRef<HTMLDivElement>(null);
  const previewing=review?.base===p;
  useEffect(()=>{
    if (previewing) reviewBox.current?.scrollIntoView({block:'nearest'});
  },[review,previewing]);
  const preset = starters[presetIndex];
  const choosePreset = (index:number) => {
    setPresetIndex((index+starters.length)%starters.length);setReview(undefined);setReport('');
  };
  const stepLabels = preset.charts ? preset.charts.map(key=>sceneKinds[key]) : [];
  const missing = preset.charts && preset.charts[0]==='bars' && preset.charts.length===2 && p.rows.length!==2;
  const valid = projectSchema.shape.rows.safeParse(p.rows).success;
  const lastRow=useRef<HTMLInputElement>(null);
  function reviewPaste() {
    try {
      const rows=pastedTable(paste);
      setReview({base:p,draft:{...p,rows,source:'',sample:false,prompt:p.prompt.split('\n')[0]}});
      setReport('');setPasteError('');
    } catch (err) { setPasteError(err instanceof Error ? err.message : 'راجع ترتيب العمودين.'); }
  }
  async function ingest(file: File) {
    onRead(true);
    setLoading(true);
    setReport('');
    setReview(undefined);
    try {
      const rows = await readTable(file);
      const draft = { ...p, rows, source: file.name.slice(0, 94), sample: false, prompt: p.prompt.split('\n')[0] };
      if (/\.json$/i.test(file.name) || p.shots || !p.sample || p.source !== sample.source || JSON.stringify(p.rows) !== JSON.stringify(sample.rows)) {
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
      <details className="ag-starters">
        <summary data-ag-jump="presets"><LayoutTemplate size={16} aria-hidden="true"/><span>البدء بقالب مشروع</span><bdi>{starters.length}</bdi><ChevronLeft size={15}/></summary>
        <div className="min-w-0 space-y-2 pt-2">
          <label>نوع المشروع<select value={presetIndex} onChange={e => choosePreset(Number(e.target.value))}>
            {categories.map((label,group)=><optgroup key={label} label={label}>
              {starters.map((item,i) => category(i)===group && <option key={item.label} value={i}>{item.label} · {item.aspect}</option>)}
            </optgroup>)}
          </select></label>
          <div className="ag-preset-nav">
            <button type="button" aria-label="القالب السابق" onClick={()=>choosePreset(presetIndex-1)}><ChevronRight size={17}/></button>
            <span aria-live="polite">{preset.charts?<ChartColumn size={16}/>:<FileText size={16}/>}
              <bdi dir="ltr">{preset.aspect}</bdi> · {presetIndex+1} من {starters.length}</span>
            <button type="button" aria-label="القالب التالي" onClick={()=>choosePreset(presetIndex+1)}><ChevronLeft size={17}/></button>
          </div>
          <p>{preset.tip}</p>
          {preset.charts ? <>
            <div className="ag-preset-steps">{['افتتاح',...stepLabels].map(label=><span key={label}>{label}</span>)}</div>
            <button type="button" className="w-full" onClick={event=>revealEditor(event.currentTarget,'rows')}>تحرير الجدول · {p.rows.length} بنود</button>
            {missing && <small role="alert">يحتاج هذا القالب بندين فقط. عدّل الجدول أو اختر قالبًا آخر.</small>}
            {!valid && <small role="alert">أكمل القيم الناقصة في الجدول.</small>}
          </> : <>
            <button type="button" className="w-full" onClick={event=>revealEditor(event.currentTarget,'sources')}>اختيار مادة أو ملف نصي</button>
            <label>مسودة نص القالب<textarea rows={4} maxLength={6000} value={p.storyboard?.text || ''}
              placeholder={preset.kind==='quote'?'المتحدث | الاقتباس':preset.kind==='event'?'التاريخ | ما حدث':'اكتب فكرة كل مشهد في سطر'}
              onChange={e => update({storyboard:{kind:preset.kind!,source:p.storyboard?.source || '',text:e.target.value}})}/></label>
            <small>{p.storyboard?.source ? 'المرجع · '+p.storyboard.source : 'أدخل المرجع أثناء المراجعة.'} المسودة مشتركة مع «تحرير المشاهد».</small>
          </>}
          <button type="button" className="ag-primary w-full" disabled={preset.charts ? missing || !valid : !p.storyboard?.text.trim()} onClick={() => {
            setReview(undefined);
            try {
              if (preset.charts && !valid) throw Error('راجع الأرقام في جدول البيانات أولًا.');
              setReview({base:p,draft:starterPlan(p,preset)}); setReport('');
            } catch (e) { setReport(e instanceof Error ? e.message : 'راجع بيانات القالب.'); }
          }}>معاينة القالب</button>
        </div>
      </details>
      <label>وصف المقارنة
        <textarea rows={3} value={p.prompt} maxLength={1000} placeholder="اكتب الفكرة والمدة، ثم ضع كل بند وقيمته في سطر." onChange={e => update({ prompt: e.target.value })}/>
      </label>
      <details>
        <summary>كيف أكتب الفكرة؟</summary>
        <p>اطلب مقارنة أو ترتيبًا أو اتجاهًا، وحدّد المدة والمقاس. أضف اسمًا وقيمة أو نص مشهد في كل سطر. يعمل التحليل على جهازك.</p>
        <p>فيديو عمودي عن زيارات المركز لمدة ٣٠ ثانية، اعرض الاتجاه ثم الترتيب<br/>الأحد: ١٠<br/>الإثنين: ٢٠<br/>المصدر: سجل المركز</p>
      </details>
      <div className="ag-row">
        <button type="button" className="ag-primary" disabled={!p.prompt.trim()} onClick={() => {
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
        <label className="ag-file"><Paperclip size={16}/> Excel أو CSV أو JSON
          <input type="file" accept=".xlsx,.csv,.tsv,.txt,.json" aria-label="استيراد بيانات" onChange={e => {
            const file = e.target.files?.[0]; e.target.value = ''; if (file) void ingest(file);
          }}/>
        </label>
      </div>
      <details className="ag-paste">
        <summary><ClipboardPaste size={15}/> لصق جدول منسوخ</summary>
        <label>عمودان من جدول بيانات<textarea rows={3} maxLength={2000} value={paste}
          placeholder={'اليوم\t١٥٠\nأمس\t١٢٠'} onChange={e=>{setPaste(e.target.value);setPasteError('');setReview(undefined);}}/></label>
        <small>انسخ العمودين من Excel أو افصل الاسم والقيمة بفاصلة. اكتب المرجع في المراجعة.</small>
        <button type="button" className="w-full" disabled={!paste.trim()} onClick={reviewPaste}>مراجعة الجدول الملصق</button>
        {pasteError && <small role="alert">{pasteError}</small>}
      </details>
      <small>من ٢ إلى ٦ صفوف في الورقة الأولى. لردّ JSON استخدم حقلي <bdi>name</bdi> و<bdi>value</bdi>.</small>
      {(loading || report) && <p role="status">{loading ? 'جارٍ استيراد الأرقام…' : report}</p>}
      {review?.base === p && <div ref={reviewBox}><PlanReview key={JSON.stringify(review.draft,(k,v)=>k==='jpeg'?undefined:v)} draft={review.draft} cancel={() => setReview(undefined)}
        apply={next => {
          const textOnly = next.shots?.every(shot => !['bars','rank','trend','result','figure'].includes(shot.kind));
          update(next.storyboard && textOnly && !next.storyboard.source ? { ...next,storyboard:{...next.storyboard,source:next.source} } : next);
          setReview(undefined); setReport('اعتمدت الخطة. عدّل أي مشهد من «تحرير المشاهد».');
        }}/></div>}
      <label>عنوان الفيديو<input value={p.title} aria-invalid={!p.title.trim()} maxLength={72} onChange={e => update({ title: e.target.value })}/></label>
      {!p.title.trim() && <small role="alert">أدخل عنوان الفيديو ليظهر في الافتتاح.</small>}
      {p.tablePending && <p>هذا الجدول من المشروع السابق ولم يُستخدم في الاقتراح. راجعه قبل إضافة رسم بياني.
        <button type="button" onClick={()=>update({tablePending:undefined})}>اعتماد الجدول للرسم</button></p>}
      <div className="ag-row ag-data-title" tabIndex={-1} data-ag-jump="rows"><strong>مراجعة البيانات</strong>{p.sample && <small>مثال تدريبي</small>}<bdi dir="ltr">{p.rows.length}/6</bdi></div>
      <div className="ag-values ag-data-columns" aria-hidden="true"><span>اسم البند</span><span>القيمة</span></div>
      {p.rows.map((row, i) => <div className="ag-values" key={i}>
        <input aria-label={'اسم البند ' + (i + 1)} maxLength={32} value={row.name} placeholder={'البند '+(i+1)}
          ref={i===p.rows.length-1 ? lastRow : undefined} aria-invalid={!row.name.trim()}
          onChange={e => update({ rows: p.rows.map((r, k) => k === i ? { ...r, name: e.target.value } : r) })}/>
        <input aria-label={'قيمة البند ' + (i + 1)} inputMode="decimal" maxLength={24} value={row.value} placeholder="٠" dir="ltr"
          aria-invalid={!(amount(row.value)<=1e12)}
          onChange={e => update({ rows: p.rows.map((r, k) => k === i ? { ...r, value: e.target.value } : r) })}/>
        <button type="button" aria-label={'حذف البند ' + (i + 1)} disabled={p.rows.length <= 2}
          onClick={() => update({ rows: p.rows.filter((_, k) => k !== i) })}><Trash2 size={15}/></button>
      </div>)}
      {p.rows.length < 6 && <button type="button" onClick={() => {
        update({ rows: [...p.rows, { name: '', value: '' }] });
        requestAnimationFrame(()=>lastRow.current?.focus());
      }}><Plus size={16}/>إضافة بند</button>}
      {valid ? <output>{summary(p.rows)} · من الأول إلى الأخير</output> :
        <p role="alert">أكمل الخانات المحدّدة. استخدم أرقامًا غير سالبة حتى تريليون، دون وحدات أو علامة النسبة.</p>}
      <label>المصدر الظاهر في الفيديو<input value={p.source} aria-invalid={!p.source.trim()} maxLength={94} placeholder="اسم الجهة أو التقرير" onChange={e => update({ source: e.target.value })}/></label>
      {!p.source.trim() && <small role="alert">اكتب مصدر المعلومات قبل التصدير.</small>}
      <label className="ag-check"><input type="checkbox" checked={p.sample} onChange={e => update({sample: e.target.checked})}/>وسم البيانات بأنها تدريبية</label>
    </fieldset>
  </section>;
}
