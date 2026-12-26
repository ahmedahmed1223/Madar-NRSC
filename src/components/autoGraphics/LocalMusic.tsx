import { useEffect, useRef, useState } from 'react';
import { confirmDialog } from '../../services/dialogs';
import { bedName, textures, type BedSettings } from './instrumental';
import { decodeTrack } from './projectFile';
import type { Track } from './transport';

export function LocalMusic({current,busy,setBusy,use}:{
  current?:Track; busy:boolean; setBusy:(value:boolean)=>void; use:(track:Track)=>void;
}) {
  const [settings,setSettings] = useState<BedSettings>({texture:'report',bpm:100,variation:1});
  const [draft,setDraft] = useState<Track>();
  const [source,setSource] = useState('');
  const [running,setRunning] = useState(false);
  const [reviewed,setReviewed] = useState(false);
  const [error,setError] = useState('');
  const worker = useRef<Worker | null>(null);
  const preview = useRef<HTMLAudioElement>(null);
  const prior = useRef(current);
  prior.current = current;
  function cancel() {
    if (worker.current) {
      worker.current.terminate();
      worker.current = null;
      setRunning(false); setBusy(false);
    }
  }
  useEffect(() => () => {worker.current?.terminate();worker.current = null;},[]);
  useEffect(() => {
    if (!draft) {setSource('');return;}
    const url = URL.createObjectURL(draft.file);
    setSource(url);
    return () => URL.revokeObjectURL(url);
  },[draft]);
  useEffect(() => {if (busy) preview.current?.pause();},[busy]);
  function reset(patch:Partial<BedSettings>) {
    preview.current?.pause();
    setSettings({...settings,...patch});
    setDraft(undefined);setReviewed(false);setError('');
  }
  function generate() {
    if (busy || worker.current) return;
    reset({});
    let task:Worker;
    try {task = new Worker(new URL('./instrumentalWorker.ts',import.meta.url),{type:'module'});}
    catch {setError('تعذّر تشغيل المولّد المحلي.');return;}
    worker.current = task;
    setRunning(true);setBusy(true);
    const fail = () => {
      if (worker.current !== task) return;
      setError('تعذّر تجهيز الخلفية على هذا الجهاز.');
      cancel();
    };
    task.onerror = fail;
    task.onmessageerror = fail;
    task.onmessage = async ({data}:MessageEvent<ArrayBuffer>) => {
      if (worker.current !== task) return;
      try {
        const track = await decodeTrack(new File([data],bedName(settings),{type:'audio/wav'}));
        if (worker.current !== task) return;
        setDraft(track);
        cancel();
      } catch {fail();}
    };
    task.postMessage(settings);
  }
  async function accept() {
    if (!draft || busy || !reviewed) return;
    preview.current?.pause();
    if (!await confirmDialog({
      title:current ? 'استبدال الموسيقى الحالية؟' : 'إدراج الخلفية المراجعة؟',
      message:current ? 'سيحلّ المقطع الجديد محل «'+current.name+'» في هذا المشروع وحده. احفظ المقطع السابق إن كنت تحتاج إليه. راجع مرجع الحقوق.' :
        'سيتكرّر المقطع لتغطية الفيديو. راجع مستواه مع التعليق.',
      confirmLabel:current ? 'استبدال الموسيقى' : 'إدراج الخلفية',cancelLabel:'العودة',focusCancel:true,
    })) return;
    if (prior.current !== current || !preview.current) return;
    use(draft);
    reset({});
  }
  return <details onToggle={e => {
    if (!e.currentTarget.open) {preview.current?.pause();cancel();}
  }}>
    <summary>إنشاء خلفية موسيقية محلية</summary>
    <div className="min-w-0 space-y-2 py-2">
      <small>توليف آلي على جهازك دون رفع ملفات أو استهلاك رصيد. تتكرّر أربع موازير. استخدم الإعدادات نفسها لاستعادة المقطع.</small>
      <fieldset className="min-w-0 space-y-2" disabled={busy}>
        <label>طابع الخلفية<select value={settings.texture} onChange={e => reset({texture:e.target.value as BedSettings['texture']})}>
          {Object.entries(textures).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>الإيقاع · {settings.bpm} نبضة في الدقيقة<input type="range" min={72} max={138} value={settings.bpm}
          onChange={e => reset({bpm:+e.target.value})}/></label>
        <label>رقم التنويع<input type="number" value={settings.variation || ''} min={1} max={9999}
          onChange={e => reset({variation:Math.min(9999,Math.max(0,Math.floor(+e.target.value)))})}/></label>
        {!settings.variation && <small>اختر رقمًا من ١ إلى ٩٩٩٩ لتحضير المقطع.</small>}
        <div className="ag-row">
          <button type="button" onClick={() => reset({variation:settings.variation%9999+1})}>تنويع آخر</button>
          <button type="button" disabled={!settings.variation} onClick={generate}>تحضير مقطع للمراجعة</button>
        </div>
      </fieldset>
      {running && <div className="ag-row"><small role="status">جارٍ تحضير المقطع على جهازك…</small>
        <button type="button" onClick={cancel}>إلغاء التحضير</button></div>}
      {error && <small role="alert">{error}</small>}
      {draft && source && <>
        <small className="block">معاينة · {draft.buffer.duration.toFixed(1)} ثانية · {draft.name}</small>
        <audio ref={preview} aria-label="معاينة المقطع المحلي" src={source} preload="metadata" className="w-full" controls
          onPlay={e => {if (busy) e.currentTarget.pause();}}/>
        <label className="ag-check"><input type="checkbox" disabled={busy} checked={reviewed} onChange={e => setReviewed(e.target.checked)}/>
          راجعت المقطع وأوافق على استخدامه</label>
        <button type="button" disabled={busy || !reviewed} onClick={accept}>استخدام المقطع المراجع</button>
      </>}
    </div>
  </details>;
}
