import {useEffect,useRef,useState} from 'react';
import {arabicVoices,pronounce} from './pronunciation';
import {download} from './transport';

export function LocalVoice({script,dictionary,update,busy,setBusy}:{
  script:string; dictionary:string; update:(text:string)=>void; busy:boolean; setBusy:(busy:boolean)=>void;
}) {
  const [voices,setVoices] = useState<SpeechSynthesisVoice[]>();
  const [voice,setVoice] = useState('');
  const [rate,setRate] = useState(1);
  const [status,setStatus] = useState('');
  const [reading,setReading] = useState(false);
  const [open,setOpen] = useState(false);
  const stop = useRef<(() => void) | undefined>(undefined);
  let speech = '',error = '';
  try { speech = pronounce(script,dictionary); }
  catch (cause) { error = (cause as Error).message; }
  useEffect(() => {
    const synth = window.speechSynthesis;
    if (!open || !synth) return;
    const sync = () => {
      const list = arabicVoices(synth.getVoices());
      setVoices(list);
      setVoice(old => list.some(v => v.voiceURI === old) ? old : list[0]?.voiceURI || '');
    };
    const hidden = () => { if (document.hidden) stop.current?.(); };
    sync();
    synth.addEventListener('voiceschanged',sync);
    document.addEventListener('visibilitychange',hidden);
    return () => {
      synth.removeEventListener('voiceschanged',sync);
      document.removeEventListener('visibilitychange',hidden);
      stop.current?.();
    };
  },[open]);
  function listen() {
    const synth = window.speechSynthesis;
    if (busy || stop.current || !speech.trim() || !synth) return;
    if (synth.speaking || synth.pending) {setStatus('انتظر انتهاء القراءة الجارية.'); return;}
    const selected = arabicVoices(synth.getVoices()).find(item => item.voiceURI === voice);
    if (!selected) {setStatus('تحقّق من تثبيت صوت عربي محلي.'); return;}
    const line = new SpeechSynthesisUtterance(speech);
    line.lang = selected.lang;
    line.voice = selected;
    line.rate = rate;
    setBusy(true); setReading(true); setStatus('');
    const timer = window.setTimeout(() => stop.current?.(),180000);
    const finish = (failed=false) => {
      if (!stop.current) return;
      window.clearTimeout(timer);
      line.onend = null; line.onerror = null;
      stop.current = undefined;
      setReading(false); setBusy(false);
      if (failed) setStatus('تعذّرت القراءة المحلية. تحقّق من الصوت وطول النص.');
    };
    stop.current = () => {finish(); synth.cancel();};
    line.onend = () => finish();
    line.onerror = () => finish(true);
    try { synth.speak(line); } catch { finish(true); }
  }
  return <details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>قاموس النطق وتجربة صوت الجهاز</summary>
    <div className="min-w-0 space-y-2">
      <label>قاموس المشروع<textarea value={dictionary} disabled={busy} rows={3} maxLength={2400}
        onChange={e => update(e.target.value)} placeholder="مدار = مَدَار"/></label>
      <small>ضع كل اسم ونطقه في سطر. يحفظ المشروع القاموس، ويبقى النص الظاهر والصوت المسجّل كما هما.</small>
      {error ? <p role="alert">{error}</p> : <p className="max-h-40 overflow-auto [overflow-wrap:anywhere]">{speech}</p>}
      <button type="button" disabled={busy || !speech.trim()}
        onClick={() => download(new Blob([speech],{type:'text/plain;charset=utf-8'}),'narration.txt')}>تنزيل نص النطق</button>
      {!!voices?.length ? <>
        <label>الصوت المحلي<select disabled={busy} value={voice} onChange={e => setVoice(e.target.value)}>
          {voices.map(v => <option key={v.voiceURI} value={v.voiceURI}>{v.name} · {v.lang}</option>)}
        </select></label>
        <label>سرعة القراءة التجريبية<select disabled={busy} value={rate} onChange={e => setRate(+e.target.value)}>
          {[0.8,0.9,1,1.1,1.25].map(r => <option value={r} key={r}>{r}×</option>)}
        </select></label>
        <small>قراءة محلية للاستماع فقط. لإدراج التعليق في الفيديو سجّله أو اختر ملف الصوت.</small>
      </> : <small className="block">لم يتوفر صوت عربي محلي بعد. ثبّت صوتًا عربيًا على الجهاز أو نزّل النص للتسجيل.</small>}
      {reading ? <button type="button" onClick={() => stop.current?.()}>إيقاف القراءة</button> :
        !!voices?.length && <button type="button" disabled={busy || !speech.trim() || !voice} onClick={listen}>استماع محلي</button>}
      {status && <small role="status">{status}</small>}
    </div>
  </details>;
}
