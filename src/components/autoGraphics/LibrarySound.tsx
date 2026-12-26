import { useEffect, useRef, useState } from 'react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { matchesQuery } from '../../shared/search';
import { audioPath } from './sourcePolicy';
import { audioScope, importLibraryAudio } from './libraryAudio';
import type { Track, Tracks } from './transport';

type Props = {
  busy:boolean; setBusy: (value:boolean) => void;
  change: (key:keyof Tracks, track: Track) => void;
};

export function LibrarySound({ busy, setBusy, change }: Props) {
  const [open,setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>صوت من مكتبة مدار</summary>
    {open && <Picker busy={busy} setBusy={setBusy} change={change}/>}
  </details>;
}

function Picker({busy,setBusy,change}: Props) {
  useLiveData(['media','settings','roles','users'], 15000);
  const [query,setQuery] = useState('');
  const [choice,setChoice] = useState('');
  const [version,setVersion] = useState<number>();
  const [error,setError] = useState('');
  const [target,setTarget] = useState<keyof Tracks>('voice');
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => {
    if (task.current) { task.current.abort(); setBusy(false); }
  }, []);
  const scope = audioScope();
  if (!scope) return <small>تحقّق من اتصال مدار وصلاحية استخدام المكتبة.</small>;
  const files = apiService.getMedia().filter(row => audioPath(row) && !dataStore.hasPendingWrite('media',row.id) &&
    matchesQuery(query,row.title,row.fileName,row.tags)).slice(0,60);
  const selected = files.find(row => row.id === choice);
  const load = async () => {
    const row = selected && dataStore.confirmedRow('media',selected.id);
    if (!selected || busy || task.current) return;
    if (!row || row.v !== version) { setError('تغيّر التسجيل أو حقوق استخدامه. أعد الاختيار.'); setChoice(''); return; }
    const controller = new AbortController();
    task.current = controller;
    setBusy(true); setError('');
    try {
      const track = await importLibraryAudio({ id:selected.id, version:row.v, scope, expiresAt:selected.rights?.expiresAt },controller.signal);
      if (!controller.signal.aborted) { change(target,track); setChoice(''); }
    } catch {
      if (!controller.signal.aborted) setError('تعذّر إدراج التسجيل. تحقّق من حقوقه والاتصال وصيغة الصوت.');
    } finally {
      if (!controller.signal.aborted) { task.current = null; setBusy(false); }
    }
  };
  return <fieldset className="min-w-0 space-y-2" disabled={busy}>
    <small>التسجيلات المتاحة بحقوق موثّقة ومتعدّدة الاستخدام حتى ١٦ ميغابايت وخمس دقائق. تأكّد من إذن النشر الرقمي.</small>
    <label>بحث في الصوت<input type="search" value={query} onChange={e => { setQuery(e.target.value); setChoice(''); }}/></label>
    <label>تسجيل المكتبة<select value={selected?.id || ''} onChange={e => {
      setChoice(e.target.value); setVersion(dataStore.confirmedRow('media',e.target.value)?.v); setError('');
    }}>
      <option value="">{files.length ? 'اختر تسجيلًا' : 'لا توجد تسجيلات مطابقة'}</option>
      {files.map(row => <option key={row.id} value={row.id}>{row.title || row.fileName}</option>)}
    </select></label>
    {selected && <>
      <small className="block">{selected.rights?.origin === 'STATION' ? 'المؤسسة' : selected.rights?.origin === 'AGENCY' ? 'وكالة' : 'حقوق موثّقة'}
        {selected.rights?.expiresAt && ' · تنتهي ' + new Date(selected.rights.expiresAt).toLocaleString('ar')}
      </small>
      {selected.rights?.note && <p className="[overflow-wrap:anywhere]">{selected.rights.note}</p>}
      <label>استخدام التسجيل<select value={target} onChange={e => setTarget(e.target.value as keyof Tracks)}>
        <option value="voice">التعليق</option><option value="music">الموسيقى</option>
      </select></label>
      <small>يستبدل المسار الحالي. يُدمج الصوت في الفيديو، ويحتاج إلى إعادة الاختيار عند فتح المشروع.</small>
      <button type="button" onClick={() => void load()}>راجعت حقوق الاستخدام · إدراج</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}
