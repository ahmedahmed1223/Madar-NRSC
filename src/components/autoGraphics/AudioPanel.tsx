import { useEffect, useRef, useState } from 'react';
import { AudioLines, Download, FileAudio, Mic, Music, ShieldCheck, Square, Trash2, Upload } from 'lucide-react';
import { AiNarration } from './AiNarration';
import { LibrarySound } from './LibrarySound';
import { LocalVoice } from './LocalVoice';
import { LocalMusic } from './LocalMusic';
import { narrative, projectSchema, timeline, type Project } from './project';
import { decodeTrack } from './projectFile';
import { download, voiceDuration, type Track, type Tracks } from './transport';
import './audioDelivery.css';

export function AudioPanel({ p, tracks, update, change, busy, setBusy, opened, idle }: {
  opened:number; idle:boolean;
  p: Project; tracks: Tracks; update: (patch: Partial<Project>) => void;
  change: (key: keyof Tracks, track?: Track, script?: string) => void;
  busy: boolean; setBusy: (value: boolean) => void;
}) {
  const [error, setError] = useState('');
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [activity, setActivity] = useState('');
  const [feedbackTrack, setFeedbackTrack] = useState<keyof Tracks>('voice');
  const stopTimer = useRef<number | undefined>(undefined);
  const canRecord = typeof MediaRecorder !== 'undefined' && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  const current = useRef<MediaRecorder | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      window.clearTimeout(stopTimer.current);
      const recorder = current.current;
      if (recorder) {
        recorder.onstop = null;
        if (recorder.state !== 'inactive') recorder.stop();
        recorder.stream.getTracks().forEach(t => t.stop());
      }
    };
  }, []);
  useEffect(() => {
    if (!recording) return;
    const start = performance.now();
    const interval = window.setInterval(() => setElapsed(Math.floor((performance.now() - start) / 1000)), 250);
    return () => window.clearInterval(interval);
  }, [recording]);
  useEffect(() => setError(''), [opened]);
  async function importAudio(key: keyof Tracks, file: File, script?: string) {
    setFeedbackTrack(key);
    setError('');
    setActivity(key === 'voice' ? 'جارٍ تجهيز التعليق…' : 'جارٍ تجهيز الموسيقى…');
    setBusy(true);
    try {
      const track = await decodeTrack(file);
      if (active.current) change(key, track, script);
    } catch { if (active.current) setError('اختر ملفًا صوتيًا صالحًا حتى ١٦ ميغابايت وخمس دقائق.'); }
    finally { if (active.current) { setActivity(''); setBusy(false); } }
  }
  async function record() {
    if (busy || !canRecord) return;
    setFeedbackTrack('voice');
    setBusy(true);
    setError('');
    setActivity('بانتظار إذن الميكروفون…');
    let mic: MediaStream | undefined;
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      const stream = mic;
      if (!active.current) { stream.getTracks().forEach(t => t.stop()); return; }
      const recorder = new MediaRecorder(stream);
      current.current = recorder;
      const chunks: Blob[] = [];
      let failed = false;
      recorder.onerror = () => { failed = true; };
      recorder.ondataavailable = event => chunks.push(event.data);
      recorder.onstop = () => {
        window.clearTimeout(stopTimer.current);
        current.current = null;
        stream.getTracks().forEach(t => t.stop());
        setRecording(false);
        if (failed || !chunks.some(chunk => chunk.size)) {
          setActivity('');
          setError('لم يكتمل التسجيل. أعد المحاولة أو أضف ملف التعليق.');
          setBusy(false);
          return;
        }
        const ext = recorder.mimeType.includes('mp4') ? 'm4a' : recorder.mimeType.includes('ogg') ? 'ogg' : 'webm';
        void importAudio('voice', new File(chunks, 'تسجيل التعليق.' + ext, { type: recorder.mimeType }));
      };
      recorder.start();
      stopTimer.current = window.setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, p.duration * 1000);
      setElapsed(0);
      setActivity('');
      setRecording(true);
    } catch {
      mic?.getTracks().forEach(t => t.stop());
      current.current = null;
      if (!active.current) return;
      setActivity('');
      setBusy(false);
      setError('تعذّر تشغيل الميكروفون. تحقق من الإذن أو اختر ملفًا.');
    }
  }
  function upload(key: keyof Tracks, label: string) {
    return <label className="ag-file" title={tracks[key] ? 'استبدال ' + label : label}>
      <Upload size={15} aria-hidden/>{label}
      <input type="file" accept="audio/*" disabled={busy} aria-label={label}
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void importAudio(key, file); }}/>
    </label>;
  }
  function trackInfo(key: keyof Tracks, label: string) {
    const track = tracks[key];
    if (!track) return null;
    return <div className="ag-sound-file">
      <FileAudio size={17} aria-hidden/>
      <div>
        <bdi dir="auto" title={track.name}>{track.name}</bdi>
        <small>{track.buffer.duration.toFixed(1)} ث{track.library && ' · من المكتبة'}
          {track.library?.expiresAt && ' · تنتهي الحقوق ' + new Date(track.library.expiresAt).toLocaleString('ar')}</small>
      </div>
      {!track.library && <button type="button" aria-label={'تنزيل ' + label} title={'تنزيل ' + label} disabled={busy}
        onClick={() => download(track.file, track.name)}><Download size={15}/></button>}
      <button type="button" aria-label={'إزالة ' + label} title={'إزالة ' + label} disabled={busy}
        onClick={() => change(key)}><Trash2 size={15}/></button>
    </div>;
  }
  const script = p.script || (projectSchema.shape.rows.safeParse(p.rows).success ? narrative(p) : '');
  const count = Number(!!tracks.voice) + Number(!!tracks.music);
  const length = tracks.voice ? voiceDuration(p, tracks.voice) : 0;
  const start = p.voiceStart ?? 0;
  const scenes = timeline(p);
  const feedback = activity ? <small role="status">{activity}</small> : error ? <small role="alert">{error}</small> : null;
  return <section tabIndex={-1} className="ag-panel ag-audio">
    <h2><AudioLines size={18}/>الصوت والموسيقى
      <small>{count === 2 ? 'مساران' : count === 1 ? 'مسار واحد' : 'دون صوت'}</small>
    </h2>
    <div className="ag-body ag-sound-body">
      <section className="ag-sound-group" aria-label="التعليق الصوتي">
        <h3><Mic size={16} aria-hidden/>التعليق الصوتي <small>{p.duration} ث للفيديو</small></h3>
        <label><span className="ag-sound-meta">نص التعليق <small dir="ltr">{script.length} / 1500</small></span>
          <textarea aria-label="نص التعليق" rows={4} maxLength={1500} placeholder="اكتب النص الذي ستقرؤه أثناء التسجيل" disabled={busy}
            value={script} onChange={e => update({ script: e.target.value })}/>
        </label>
        <div className="ag-sound-actions">
          <button type="button" className={recording ? 'ag-record-stop' : 'ag-primary'} disabled={!canRecord || (busy && !recording)}
            onClick={() => {
              if (!recording) void record();
              else if (current.current?.state === 'recording') current.current.stop();
            }}>
            {recording ? <><Square size={15} fill="currentColor"/>إيقاف التسجيل</> : <><Mic size={15}/>تسجيل التعليق</>}
          </button>
          {upload('voice', 'ملف التعليق')}
        </div>
        {recording && <div className="ag-record-meter">
          <span role="timer">تسجيل التعليق · {Math.min(elapsed, p.duration)} من {p.duration} ث</span>
          <progress max={p.duration} value={Math.min(elapsed, p.duration)} aria-label="وقت التسجيل"/>
        </div>}
        {!canRecord && <small>الميكروفون غير متاح في هذا المتصفح. يمكنك رفع ملف التعليق.</small>}
        {feedbackTrack === 'voice' && feedback}
        {trackInfo('voice', 'ملف التعليق')}
        <small>{tracks.voice ? 'تعديل النص يبقي التسجيل الحالي. سجّل مجددًا لمطابقة التغييرات.' :
          'لإدراج التعليق في الفيديو، سجّله أو اختر ملفًا صوتيًا.'}</small>
        {p.script && <button type="button" disabled={busy} onClick={() => update({ script: '' })}>إعادة صياغة من الأرقام</button>}
        {tracks.voice && <fieldset disabled={busy} className="ag-sound-mix">
          <label>مستوى التعليق · {p.voiceLevel ?? 100}٪<input type="range" value={p.voiceLevel ?? 100}
            onChange={e => update({ voiceLevel: +e.target.value })}/></label>
          <div className="ag-sound-timing">
            <label>سرعة التعليق · {length.toFixed(1)} ث
              <select value={p.voiceSpeed ?? 1} onChange={e => update({ voiceSpeed: Number(e.target.value) })}>
                {[0.75,0.9,1,1.1,1.25].map(v => <option key={v} value={v}>{v}×</option>)}
              </select>
            </label>
            <label>بدء التعليق عند الثانية
              <select value={start} onChange={e => update({ voiceStart: Number(e.target.value) })}>
                {Array.from({ length: Math.max(1, Math.min(90, p.duration), start + 1) }, (_, i) => {
                  const scene = scenes.findIndex(item => item.start === i);
                  return <option key={i} value={i}>{i} ث{scene >= 0 ? ' · بداية المشهد ' + (scene + 1) : ''}</option>;
                })}
              </select>
            </label>
          </div>
          <small>تتغيّر طبقة الصوت مع سرعة التشغيل.</small>
          {start >= p.duration ? <strong role="alert">اختر بداية للتعليق قبل نهاية الفيديو.</strong>
            : start + length > p.duration && <strong>سيتوقف التعليق عند نهاية الفيديو.</strong>}
        </fieldset>}
        <div className="ag-sound-options">
          <LocalVoice script={script} dictionary={p.dictionary ?? ''} update={dictionary => update({dictionary})} busy={busy} setBusy={setBusy}/>
          {!busy && <AiNarration onUseAudio={(file, text) => void importAudio('voice', file, text)}/>}
          <LibrarySound busy={busy} setBusy={setBusy} change={change}/>
        </div>
      </section>
      <section className="ag-sound-group" aria-label="الموسيقى">
        <h3><Music size={16} aria-hidden/>الموسيقى</h3>
        {upload('music', 'ملف الموسيقى')}
        {feedbackTrack === 'music' && feedback}
        {trackInfo('music', 'ملف الموسيقى')}
        <div className="ag-sound-options">
          <LocalMusic key={opened} current={tracks.music} busy={busy || !idle} setBusy={setBusy} use={track => change('music',track)}/>
        </div>
        {!idle && !busy && <small>أوقف تشغيل الفيديو لتجهيز مقطع محلي.</small>}
        <small>استخدم مقطعًا مرخّصًا. يتكرّر المقطع القصير حتى نهاية الفيديو.</small>
        <fieldset className="ag-sound-mix" disabled={busy}>
          <label>المستوى · {p.volume}٪<input type="range" value={p.volume} onChange={e => update({ volume: +e.target.value })}/></label>
          <label className="ag-check"><input type="checkbox" checked={p.duck} onChange={e => update({ duck: e.target.checked })}/>خفض الموسيقى أثناء التعليق</label>
          <label className="ag-check"><input type="checkbox" checked={!!p.fade} onChange={e => update({ fade: e.target.checked })}/>تدرّج الموسيقى عند البداية والنهاية</label>
        </fieldset>
      </section>
      <section className="ag-sound-group">
        <label><span className="ag-sound-credit"><ShieldCheck size={16} aria-hidden/>مرجع حقوق الصوت</span>
          <textarea rows={2} maxLength={240} disabled={busy} value={p.audioCredit ?? ''}
            placeholder="صاحب الحق، نطاق الإذن ومدّته" onChange={e => update({audioCredit:e.target.value})}/>
          <small>يظهر في المشروع وحزمة الأرشفة. راجع المرجع عند تبديل التسجيل.</small>
        </label>
      </section>
    </div>
  </section>;
}
