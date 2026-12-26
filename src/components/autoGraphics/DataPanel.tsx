import { useState } from 'react';
import { Paperclip, Plus, Sparkles, Trash2, WandSparkles } from 'lucide-react';
import { fromBrief, projectSchema, readTable, summary, type Project } from './project';

export function DataPanel({ p, update, locked, onRead }: {
  p: Project; update: (patch: Partial<Project>) => void; locked: boolean; onRead: (value: boolean) => void;
}) {
  const [report, setReport] = useState('');
  const [loading, setLoading] = useState(false);
  const valid = projectSchema.shape.rows.safeParse(p.rows).success;
  async function ingest(file: File) {
    onRead(true);
    setLoading(true);
    setReport('');
    try {
      const rows = await readTable(file);
      update({ rows, source: file.name.slice(0, 94), sample: false, prompt: p.prompt.split('\n')[0] });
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
        <p>اكتب العنوان بين « » والمدة بالثواني. لإعادة بناء الأرقام أضف كل اسم وقيمته في سطر مثل شباط: ١٨٠٠. يعمل التحليل على جهازك.</p>
      </details>
      <div className="ag-row">
        <button type="button" className="ag-primary" onClick={() => {
          try {
            const next = fromBrief(p);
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
