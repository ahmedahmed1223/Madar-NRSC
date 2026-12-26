import { useEffect, useRef, useState } from 'react';
import { AudioLines, Download, Mic, Music, Square, Trash2, Upload } from 'lucide-react';
import { AiNarration } from './AiNarration';
import { LibrarySound } from './LibrarySound';
import { narrative, projectSchema, timeline, type Project } from './project';
import { decodeTrack } from './projectFile';
import { download, voiceDuration, type Track, type Tracks } from './transport';

export function AudioPanel({ p, tracks, update, change, busy, setBusy }: {
  p: Project; tracks: Tracks; update: (patch: Partial<Project>) => void;
  change: (key: keyof Tracks, track?: Track, script?: string) => void;
  busy: boolean; setBusy: (value: boolean) => void;
}) {
  const [error, setError] = useState('');
  const [recording, setRecording] = useState(false);
  const current = useRef<MediaRecorder | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      const recorder = current.current;
      if (recorder) {
        recorder.onstop = null;
        if (recorder.state !== 'inactive') recorder.stop();
        recorder.stream.getTracks().forEach(t => t.stop());
      }
    };
  }, []);
  async function importAudio(key: keyof Tracks, file: File, script?: string) {
    setError('');
    setBusy(true);
    try {
      const track = await decodeTrack(file);
      if (active.current) change(key, track, script);
    } catch { if (active.current) setError('اختر ملفًا صوتيًا صالحًا حتى ١٦ ميغابايت وخمس دقائق.'); }
    finally { if (active.current) setBusy(false); }
  }
  async function record() {
    if (busy) return;
    setBusy(true);
    setError('');
    let mic: MediaStream | undefined;
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      const stream = mic;
      if (!active.current) { stream.getTracks().forEach(t => t.stop()); return; }
      const recorder = new MediaRecorder(stream);
      current.current = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = event => chunks.push(event.data);
      recorder.onstop = () => {
        clearTimeout(timer);
        current.current = null;
        stream.getTracks().forEach(t => t.stop());
        setRecording(false);
        const ext = recorder.mimeType.includes('mp4') ? 'm4a' : recorder.mimeType.includes('ogg') ? 'ogg' : 'webm';
        void importAudio('voice', new File(chunks, 'تسجيل التعليق.' + ext, { type: recorder.mimeType }));
      };
      recorder.start();
      const timer = window.setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, p.duration * 1000);
      setRecording(true);
    } catch {
      mic?.getTracks().forEach(t => t.stop());
      setBusy(false);
      setError('تعذّر تشغيل الميكروفون. تحقق من الإذن أو اختر ملفًا.');
    }
  }
  function fileControl(key: keyof Tracks, label: string) {
    return <div className="ag-row">
      <label className="ag-file"><Upload size={15}/>{label}<input type="file" accept="audio/*" disabled={busy} aria-label={label}
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void importAudio(key, file); }}/></label>
      {tracks[key] && <><small>{tracks[key].name} · {tracks[key].buffer.duration.toFixed(1)} ث</small>
        {tracks[key]?.library ? <small>من المكتبة{tracks[key]?.library?.expiresAt && ' · تنتهي الحقوق ' + new Date(tracks[key]!.library!.expiresAt!).toLocaleString('ar')}</small> :
          <button type="button" aria-label={'تنزيل ' + label} disabled={busy} onClick={() => download(tracks[key]!.file, tracks[key]!.name)}><Download size={15}/></button>}
        <button type="button" aria-label={'إزالة ' + label} disabled={busy} onClick={() => change(key)}><Trash2 size={15}/></button></>}
    </div>;
  }
  return <section tabIndex={-1} className="ag-panel ag-audio">
    <h2><AudioLines size={18}/>الصوت والموسيقى</h2>
    <div className="ag-body">
      <label>نص التعليق
        <textarea rows={4} maxLength={1500} placeholder="نص للتسجيل" disabled={busy} value={p.script ||
          (projectSchema.shape.rows.safeParse(p.rows).success ? narrative(p) : '')} onChange={e => update({ script: e.target.value })}/>
      </label>
      {p.script && <button type="button" disabled={busy} onClick={() => update({ script: '' })}>إعادة صياغة من الأرقام</button>}
      <small>تعديل النص لا يغيّر الملف الصوتي. سجّل التعليق أو أضف ملفًا لإدراجه في الفيديو.</small>
      <LibrarySound busy={busy} setBusy={setBusy} change={change}/>
      <button type="button" disabled={busy && !recording} onClick={() => recording ? current.current?.stop() : void record()}>
        {recording ? <><Square size={16}/>إيقاف التسجيل</> : <><Mic size={16}/>تسجيل التعليق</>}
      </button>
      {fileControl('voice', 'ملف التعليق')}
      {tracks.voice && <label>مستوى التعليق · {p.voiceLevel ?? 100}٪<input type="range" value={p.voiceLevel ?? 100} onChange={e => update({ voiceLevel: +e.target.value })}/></label>}
      {tracks.voice && <label>سرعة التعليق · {voiceDuration(p,tracks.voice).toFixed(1)} ث
        <select value={p.voiceSpeed ?? 1} onChange={e => update({voiceSpeed:Number(e.target.value)})}>
          {[0.75,0.9,1,1.1,1.25].map(v => <option key={v} value={v}>{v}×</option>)}
        </select>
        <small>تتغيّر طبقة الصوت مع سرعة التشغيل.</small>
      </label>}
      {tracks.voice && <label>بدء التعليق عند الثانية
        <select value={p.voiceStart ?? 0} onChange={e => update({ voiceStart: Number(e.target.value) })}>
          {Array.from({ length: Math.max(1, Math.min(90, p.duration), (p.voiceStart ?? 0) + 1) }, (_, i) => {
            const scene = timeline(p).findIndex(item => item.start === i);
            return <option key={i} value={i}>{i} ث{scene >= 0 ? ' · بداية المشهد ' + (scene + 1) : ''}</option>;
          })}
        </select>
      </label>}
      {tracks.voice && (p.voiceStart ?? 0) >= p.duration
        ? <strong role="alert">اختر بداية للتعليق قبل نهاية الفيديو.</strong>
        : tracks.voice && (p.voiceStart ?? 0) + voiceDuration(p,tracks.voice) > p.duration && <strong>سيتوقف التعليق عند نهاية الفيديو.</strong>}
      {!busy && <AiNarration onUseAudio={(file, text) => void importAudio('voice', file, text)}/>}
      {error && <p role="alert">{error}</p>}
      <hr/>
      <strong className="ag-row"><Music size={16}/>الموسيقى</strong>
      {fileControl('music', 'ملف الموسيقى')}
      <small>استخدم مقطعًا مرخّصًا. يتكرّر المقطع القصير حتى نهاية الفيديو.</small>
      <label>المستوى · {p.volume}٪<input type="range" value={p.volume} onChange={e => update({ volume: +e.target.value })}/></label>
      <label className="ag-check"><input type="checkbox" checked={p.duck} onChange={e => update({ duck: e.target.checked })}/>خفض الموسيقى أثناء التعليق</label>
      <label className="ag-check"><input type="checkbox" checked={!!p.fade} onChange={e => update({ fade: e.target.checked })}/>تدرّج الموسيقى عند البداية والنهاية</label>
      <label>مرجع حقوق الصوت<textarea rows={2} maxLength={240} disabled={busy} value={p.audioCredit ?? ''}
        placeholder="صاحب الحق، نطاق الإذن ومدّته" onChange={e => update({audioCredit:e.target.value})}/>
        <small>يُحفظ في ملف المشروع فقط. راجع المرجع عند تبديل التسجيل.</small>
      </label>
    </div>
  </section>;
}
