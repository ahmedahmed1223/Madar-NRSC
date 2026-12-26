import { useState, useEffect, useRef, useMemo, type RefObject } from 'react';
import { Download, FolderOpen, Maximize, Pause, Play, RotateCcw, Save, SlidersHorizontal } from 'lucide-react';
import { sample, projectSchema, sceneKinds, sizes, timeline, type Project } from './project';
import { Scenes } from './Scenes';
import { Frames } from './Frames';
import { VideoDelivery } from './VideoDelivery';
import { DataPanel } from './DataPanel';
import { AudioPanel } from './AudioPanel';
import { drawFrame } from './draw';
import { download, format, play, type Tracks } from './transport';
import './autoGraphics.css';
import { confirmDialog } from '../../services/dialogs';

const clock = (t: number) => new Date(t * 1000).toISOString().slice(14, 22);
export default function AutoGraphics({ graphicsLeave }: { graphicsLeave: RefObject<(() => Promise<boolean>) | null> }) {
  const [project, setProject] = useState(sample);
  const [rendered, setRendered] = useState<{ project: Project; file: File }>();
  const [delivering,setDelivering] = useState(false);
  const [width,height] = sizes[project.aspect ?? '16:9'];
  const shots = useMemo(() => timeline(project), [project]);
  const [saved, setSaved] = useState(sample);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [time, setTime] = useState(sample.duration / 2);
  const [tracks, setTracks] = useState<Tracks>({});
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const locked = busy || reading || delivering;
  const [mode, setMode] = useState<'idle' | 'playing' | 'exporting'>('idle');
  const [notice, setNotice] = useState('');
  const cancel = useRef<ReturnType<typeof play> | null>(null);
  const parsed = useMemo(() => projectSchema.safeParse(project), [project]);
  const exporting = mode === 'exporting';
  const dirty = project !== saved || !!tracks.voice || !!tracks.music || locked || exporting;
  const position = time / Math.max(project.duration, 1);
  const mime = format();
  function stop() {
    cancel.current?.();
    cancel.current = null;
    setMode('idle');
  }
  function seek(t: number) {
    stop();
    setTime(t);
  }
  function update(patch: Partial<Project>) {
    stop();
    setRendered(undefined);
    setNotice('');
    if (patch.duration !== undefined) setTime(Math.max(0, patch.duration) * position);
    setProject(old => ({ ...old, ...patch }));
  }
  useEffect(() => {
    if (!canvas.current || mode !== 'idle') return;
    if (parsed.success) drawFrame(canvas.current, parsed.data, time);
    else canvas.current.getContext('2d')?.clearRect(0, 0, canvas.current.width, canvas.current.height);
  }, [parsed, time, mode]);
  useEffect(() => {
    const hide = () => { if (document.hidden) cancel.current?.('توقّف التشغيل عند مغادرة التبويب. أعد التشغيل من هنا.'); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); cancel.current?.(); };
  }, []);
  useEffect(() => {
    if (!dirty) return;
    graphicsLeave.current = () => delivering ? Promise.resolve(false) : confirmDialog({ title: 'مغادرة الفيديو؟', message: 'ستفقد التعديلات والصوت المحلي غير المحفوظ.',
      confirmLabel: 'مغادرة الفيديو', cancelLabel: 'البقاء هنا', danger: true, focusCancel: true });
    const guard = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener('beforeunload', guard);
    return () => { graphicsLeave.current = null; window.removeEventListener('beforeunload', guard); };
  }, [graphicsLeave, dirty, delivering]);
  function start(render: boolean) {
    if (!parsed.success || !canvas.current || locked || exporting) return;
    stop();
    const p = parsed.data;
    setMode(render ? 'exporting' : 'playing');
    setNotice(render ? 'يُسجّل الفيديو الآن. أبقِ التبويب مفتوحًا حتى يبدأ التنزيل.' : '');
    cancel.current = play(canvas.current, p, tracks, render || time >= p.duration ? 0 : time, render, setTime, (err, blob) => {
      cancel.current = null;
      setMode('idle');
      if (blob) {
        const name = p.title.replace(/[\\/:*?"<>|]/g, '-') + (blob.type === 'video/mp4' ? '.mp4' : '.webm');
        setRendered({ project: p, file: new File([blob], name, { type: blob.type }) });
        download(blob,name);
      }
      setNotice(err || (blob ? 'اكتمل التصدير وبدأ تنزيل الفيديو.' : ''));
    });
  }
  async function open(file: File) {
    if (dirty && !await confirmDialog({ title: 'استبدال الفيديو الحالي؟', message: 'سيُفتح المشروع المختار وتُزال المسارات الصوتية المحلية.',
      confirmLabel: 'فتح المشروع', cancelLabel: 'إلغاء', danger: true, focusCancel: true })) return;
    stop();
    setBusy(true);
    try {
      if (file.size > 64_000) throw Error();
      const next = projectSchema.parse(JSON.parse(await file.text()));
      setRendered(undefined);
      setTracks({});
      setProject(next);
      setSaved(next);
      setTime(next.duration / 2);
      setNotice('فُتح المشروع. أعد إرفاق الصوت عند الحاجة.');
    } catch { setNotice('تعذّر فتح الملف. اختر مشروع جرافيك محفوظًا من مدار.'); }
    finally { setBusy(false); }
  }
  return <div dir="rtl" className="ag-work">
    <div className="ag-row ag-head">
      <h1>الجرافيك الآلي</h1>
      <small>مشروع محلي · {project === saved ? project.sample ? 'مثال تدريبي' : 'نسخة محفوظة' : 'تغييرات غير محفوظة'}</small>
      <label className="ag-file"><FolderOpen size={16}/>فتح<input aria-label="فتح مشروع" type="file" accept=".json" disabled={exporting || locked}
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void open(file); }}/></label>
      <button type="button" disabled={exporting || locked || !parsed.success} onClick={() => {
        download(new Blob([JSON.stringify(project)], { type: 'application/json' }), project.title + '.madar.json');
        setSaved(project); setNotice('بدأ تنزيل المشروع بالنصوص والبيانات. احفظ الملفات الصوتية منفصلة.');
      }}><Save size={16}/>حفظ المشروع</button>
      {exporting ? <button type="button" onClick={() => { stop(); setNotice('أُلغي التصدير.'); }}>إلغاء التصدير</button> :
        <button type="button" className="ag-primary" disabled={!parsed.success || locked || !mime} onClick={() => start(true)}>
          <Download size={16}/>تصدير الفيديو {mime?.includes('mp4') ? 'MP4' : 'WebM'}
        </button>}
    </div>
    {!mime && <p role="alert">هذا المتصفح لا يدعم تسجيل الفيديو. احفظ المشروع وافتحه في متصفح حديث.</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="ag-jump" role="group" aria-label="الانتقال داخل الجرافيك الآلي">
      {['المعاينة', 'البيانات', 'الصوت'].map((label, i) => <button key={label} type="button" onClick={event => {
        const panel = event.currentTarget.closest('.ag-work')?.querySelector<HTMLElement>(['.ag-middle', '.ag-data', '.ag-audio'][i]);
        panel?.scrollIntoView({ block: 'start' });
        panel?.focus({ preventScroll: true });
      }}>{label}</button>)}
    </div>
    {rendered && <fieldset disabled={busy || reading || mode !== 'idle'}>
      <VideoDelivery key={rendered.file.lastModified} {...rendered} setBusy={setDelivering}/>
    </fieldset>}
    <fieldset className="ag-layout" disabled={exporting || reading || delivering}>
      <DataPanel p={project} update={update} locked={busy} onRead={value => { if (value) stop(); setReading(value); }}/>
      <div className="ag-middle" tabIndex={-1}>
        <fieldset disabled={busy} className="ag-panel">
          <h2>معاينة الفيديو <small dir="ltr">{width} × {height}</small>
            <select dir="ltr" aria-label="أبعاد الفيديو" value={project.aspect ?? '16:9'}
              onChange={e => update({ aspect: e.target.value as Project['aspect'] })}>
              {Object.keys(sizes).map(size => <option key={size}>{size}</option>)}
            </select>
            {document.fullscreenEnabled && <button type="button" aria-label="تكبير المعاينة" onClick={() => void canvas.current?.requestFullscreen().catch(() => setNotice('تعذّر تكبير المعاينة.'))}><Maximize size={16}/></button>}
          </h2>
          <div className="ag-screen">
            <canvas width={width} height={height} style={{aspectRatio: width + '/' + height}} ref={canvas} aria-label="معاينة الإنفوجرافيك"/>
            {!parsed.success && <span role="alert">أكمل العنوان والمصدر والبيانات وحدد مدة بين ٦ و٩٠ ثانية.</span>}
          </div>
          <div className="ag-row ag-player" dir="ltr">
            <button className="ag-primary" type="button" aria-label={mode === 'playing' ? 'إيقاف مؤقت' : 'تشغيل الفيديو'}
              disabled={!parsed.success || busy} onClick={() => mode === 'playing' ? stop() : start(false)}>
              {mode === 'playing' ? <Pause size={17}/> : <Play size={17}/>}
            </button>
            <button type="button" aria-label="عودة للبداية" onClick={() => seek(0)}><RotateCcw size={16}/></button>
            <time>{clock(time)}</time>
            <input aria-label="موضع التشغيل" type="range" step="0.01" min={0} max={project.duration || 1} value={time} onChange={e => seek(+e.target.value)}/>
            <time>{clock(project.duration)}</time>
          </div>
        </fieldset>
        <section className="ag-panel">
          <fieldset disabled={busy}>
          <h2>المشاهد والصوت <small>المدة بالثواني</small>
            <input aria-label="مدة الفيديو بالثواني" type="number" readOnly={!!project.shots} min={6} max={90} value={project.duration || ''}
              onChange={e => update({ duration: Math.max(0, Math.min(90, +e.target.value)) })}/>
          </h2>
          <div className="ag-tracks" dir="ltr">
            <div className="ag-cuts" style={{gridTemplateColumns: shots.map(s => 'minmax(66px,' + s.shot.seconds + 'fr)').join(' ')}}>
              {shots.map(({ shot, start, end }, i) => <button key={i} type="button"
                aria-pressed={time >= start && (time < end || i === shots.length - 1)}
                onClick={() => seek((start+end)/2)}>{sceneKinds[shot.kind]}<br/>{shot.seconds} ث</button>)}
            </div>
            <div className="ag-track" dir="rtl">{tracks.voice ? 'التعليق · ' + tracks.voice.name : 'دون تعليق صوتي'}</div>
            <div className="ag-track" dir="rtl">{tracks.music ? 'الموسيقى · ' + tracks.music.name : 'دون موسيقى'}</div>
            <i style={{ left: position * 100 + '%', top: 60, bottom: 0, height: 'auto' }}/>
          </div>
          <Scenes p={project} update={update} seek={seek} time={time}/>
          </fieldset>
          {parsed.success && <Frames p={parsed.data} time={time} busy={locked} toggle={flag => { if (flag) stop(); setBusy(flag); }}/>}
          <details className="ag-options">
            <summary><SlidersHorizontal size={16}/> تخصيص المشاهد والألوان</summary>
            <fieldset className="ag-body" disabled={busy}>
              <label>ألوان العرض<select value={project.style} onChange={e => update({ style: e.target.value as Project['style'] })}>
                <option value="sea">بحري</option><option value="plum">برقوقي</option><option value="blue">أزرق وذهبي</option></select></label>
              {!project.shots && <>
                <label>سطر الافتتاح<input maxLength={60} value={project.intro} onChange={e => update({ intro: e.target.value })}/></label>
                <label>سطر الختام<input maxLength={60} value={project.outro} onChange={e => update({ outro: e.target.value })}/></label>
              </>}
            </fieldset>
          </details>
        </section>
      </div>
      <AudioPanel p={project} tracks={tracks} update={update} busy={busy} setBusy={value => { if (value) stop(); setBusy(value); }}
        change={(key, track, script) => { stop(); setRendered(undefined); setTracks(old => ({ ...old, [key]: track })); if (script) update({ script }); }}/>
    </fieldset>
    <small>تنزيل المشروع يحفظ الأرقام والنصوص والإعدادات فقط. يُدمج الصوت في الفيديو عند تصديره.</small>
  </div>;
}
