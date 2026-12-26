import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileUp } from 'lucide-react';
import { readSourceFile, type SourceFragment } from './fileSources';
import { matchesQuery } from '../../shared/search';
import { revealEditor } from './DataPanel';

export function SourceFiles({choose,onRead}:{
  choose:(text:string,origin:string)=>Promise<void>; onRead:(busy:boolean)=>void;
}) {
  const [rows,setRows] = useState<SourceFragment[]>([]);
  const [selected,setSelected] = useState(0);
  const [notice,setNotice] = useState('');
  const [name,setName] = useState('');
  const [query,setQuery]=useState('');
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(),[]);
  async function read(file:File) {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    onRead(true);
    setNotice('جارٍ قراءة الملف على جهازك…');
    setRows([]); setSelected(0);setName(file.name);setQuery('');
    try {
      const result = await readSourceFile(file,controller.signal);
      if (controller.signal.aborted) return;
      setRows(result); setNotice('');
    } catch (e) {
      if (!controller.signal.aborted) setNotice(e instanceof Error && /^[\u0600-\u06ff]/.test(e.message) ? e.message : 'راجع صيغة الملف وترميزه.');
    } finally { task.current = null; onRead(false); }
  }
  const matches = useMemo(()=>query.trim()?rows.filter(r=>matchesQuery(query,r.label,r.copy)):rows,[query,rows]);
  const entry = matches[selected];
  return <div className="ag-source-file min-w-0 space-y-2" tabIndex={-1} data-ag-jump="sources">
    <label className="ag-file"><FileUp size={16}/>اختيار ملف نصي أو تفريغ أو موجز
      <input type="file" aria-label="استيراد مصدر النص" accept=".pdf,.rss,.atom,.xml,.txt,.srt,.vtt,.json"
        onChange={e => {const file=e.target.files?.[0]; e.target.value=''; if (file) void read(file);}}/>
    </label>
    {!rows.length && <small className="block">PDF نصي حتى ٢٠ صفحة و٥ ميغابايت، أو RSS وAtom وTXT وSRT وVTT وتفريغ JSON حتى ميغابايت. يبقى الملف على الجهاز.</small>}
    {notice && <small role={task.current?'status':'alert'}>{notice}</small>}
    {!!rows.length && <>
      <div className="ag-row"><strong className="min-w-0 flex-1 truncate" dir="auto" title={name}>{name}</strong>
        <button type="button" onClick={()=>{setRows([]);setQuery('');setName('');}}>إغلاق الملف</button>
      </div>
      {rows.length>1 && <label>بحث في المقتطفات<input type="search" value={query} placeholder="كلمة من العنوان أو النص" onChange={e=>{setQuery(e.target.value);setSelected(0);}}/></label>}
      {!matches.length && <div className="ag-source-empty">لا توجد مقتطفات بهذه العبارة.
        <button type="button" onClick={()=>setQuery('')}>عرض الملف كاملًا</button></div>}
    </>}
    {entry && <>
      <label>اختر مقتطفًا<select value={selected} onChange={e => setSelected(+e.target.value)}>
        {matches.map((row,i) => <option key={i} value={i}>{i+1}. {row.label}</option>)}
      </select></label>
      {matches.length>1 && <div className="ag-preset-nav">
        <button type="button" aria-label="المقتطف السابق" disabled={!selected} onClick={()=>setSelected(selected-1)}><ChevronRight size={17}/></button>
        <span aria-live="polite">{selected+1} من {matches.length}</span>
        <button type="button" aria-label="المقتطف التالي" disabled={selected===matches.length-1} onClick={()=>setSelected(selected+1)}><ChevronLeft size={17}/></button>
      </div>}
      <p key={selected} dir="auto" className="ag-fragment max-h-44 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{entry.copy}</p>
      <small>راجع اتجاه النص والأرقام والمصدر وحق استخدامه. تُنسخ الكلمات دون توقيت الملف.</small>
      <div className="ag-row">
        <button type="button" className="ag-primary" onClick={() => void choose(entry.copy,entry.label)}>نسخ المقتطف إلى المسودة</button>
      </div>
    </>}
    <button type="button" onClick={e=>revealEditor(e.currentTarget,'presets')}>العودة إلى قوالب المشروع</button>
  </div>;
}
