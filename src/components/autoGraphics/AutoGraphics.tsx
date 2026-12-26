import { useState, useEffect, useRef, useMemo, type RefObject } from 'react';
import { Download, FolderOpen, Maximize, Pause, Play, RotateCcw, Save, SlidersHorizontal } from 'lucide-react';
import { sample, captionFor, projectSchema, sceneKinds, sizes, timeline, type Project } from './project';
import { Scenes } from './Scenes';
import { Frames } from './Frames';
import { VideoDelivery } from './VideoDelivery';
import { DataPanel } from './DataPanel';
import { AudioPanel } from './AudioPanel';
import { drawFrame } from './draw';
import { download, format, play, voiceDuration, type Tracks } from './transport';
import { AudioWave } from './AudioWave';
import { audioProject, readProject } from './projectFile';
import { mayUseAudio } from './libraryAudio';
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
  const sceneStrip = useRef<HTMLDivElement>(null);
  const [time, setTime] = useState(sample.duration / 2);
  const [tracks, setTracks] = useState<Tracks>({});
  const [savedTracks, setSavedTracks] = useState<Tracks>({});
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const locked = busy || reading || delivering;
  const [mode, setMode] = useState<'idle' | 'playing' | 'exporting'>('idle');
  const [notice, setNotice] = useState('');
  const cancel = useRef<ReturnType<typeof play> | null>(null);
  const parsed = useMemo(() => projectSchema.safeParse(project), [project]);
  const exporting = mode === 'exporting';
  const hasAudio = !!(tracks.voice || tracks.music);
  const usesMap = shots.some(s => s.shot.kind === 'map');
  const library = !!(tracks.voice?.library || tracks.music?.library);
  const [audioBlocked,setAudioBlocked] = useState(false);
  useEffect(() => {
    if (!library) { setAudioBlocked(false); return; }
    const validate = () => {
      const blocked = !mayUseAudio(tracks);
      setAudioBlocked(blocked);
      if (blocked) { cancel.current?.('توقّف التشغيل لتعذّر التحقق من حقوق الصوت.'); setRendered(undefined); setDelivering(false); }
    };
    validate();
    const timer = window.setInterval(validate,1000);
    return () => window.clearInterval(timer);
  }, [library,tracks]);
  const outside = !!tracks.voice && (project.voiceStart ?? 0) >= project.duration;
  const changed = project !== saved || tracks.voice !== savedTracks.voice || tracks.music !== savedTracks.music;
  const dirty = changed || locked || exporting;
  const position = Math.min(1, Math.max(0, time / Math.max(project.duration, 1)));
  const shotIndex = shots.findIndex(({ start, end }, i) => time >= start && (time < end || i === shots.length - 1));
  const narration = Math.min(project.duration, project.voiceStart ?? 0);
  useEffect(() => {
    const strip = sceneStrip.current;
    const current = strip?.children[shotIndex];
    if (!strip || !current || strip.scrollWidth <= strip.clientWidth) return;
    const bounds = strip.getBoundingClientRect();
    const item = current.getBoundingClientRect();
    // Scroll only the timeline so previewing on a phone never moves the page.
    if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left;
    else if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right;
  }, [shotIndex, shots.length]);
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
    if (!parsed.success || !canvas.current || locked || exporting || outside) return;
    if (!mayUseAudio(tracks,project.duration)) {
      setNotice('تعذّر تأكيد حقوق الصوت لكامل مدة الفيديو. راجع التسجيل أو استبدله.'); return;
    }
    stop();
    const p = parsed.data;
    setMode(render ? 'exporting' : 'playing');
    setNotice(render ? 'يُسجّل الفيديو الآن. أبقِ التبويب مفتوحًا حتى يبدأ التنزيل.' : '');
    cancel.current = play(canvas.current, p, tracks, render || time >= p.duration ? 0 : time, render, setTime, (err, blob) => {
      cancel.current = null;
      setMode('idle');
      if (blob) {
        if (!mayUseAudio(tracks)) { setNotice('تغيّرت صلاحية تسجيل المكتبة أثناء التصدير. راجع التسجيل.'); return; }
        const name = p.title.replace(/[\\/:*?"<>|]/g, '-') + (blob.type === 'video/mp4' ? '.mp4' : '.webm');
        setRendered({ project: p, file: new File([blob], name, { type: blob.type }) });
        download(blob,name);
      }
      setNotice(err || (blob ? 'اكتمل التصدير وبدأ تنزيل الفيديو.' : ''));
    });
  }
  async function open(file: File) {
    if (dirty && !await confirmDialog({ title: 'استبدال الفيديو الحالي؟', message: 'سيحلّ المشروع المختار ومساراته الصوتية محل التعديلات الحالية.',
      confirmLabel: 'فتح المشروع', cancelLabel: 'إلغاء', danger: true, focusCancel: true })) return;
    stop();
    setBusy(true);
    try {
      const { project: next, tracks: audio } = await readProject(file);
      setRendered(undefined);
      setTracks(audio);
      setSavedTracks(audio);
      setProject(next);
      setSaved(next);
      setTime(next.duration / 2);
      setNotice(audio.voice || audio.music ? 'فُتح المشروع مع الصوت.' : 'فُتح المشروع. أعد إرفاق الصوت عند الحاجة.');
    } catch { setNotice('تعذّر فتح المشروع أو قراءة صوته. بقي المشروع الحالي دون تغيير.'); }
    finally { setBusy(false); }
  }
  return <div dir="rtl" className="ag-work">
    <div className="ag-row ag-head">
      <h1>الجرافيك الآلي</h1>
      <small>مشروع محلي · {changed ? 'تغييرات غير محفوظة' : project.sample ? 'مثال تدريبي' : 'نسخة محلية'}</small>
      <label className="ag-file"><FolderOpen size={16}/>فتح<input aria-label="فتح مشروع" type="file" accept=".json,.madarav" disabled={exporting || locked}
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void open(file); }}/></label>
      <button type="button" disabled={exporting || locked || !parsed.success} onClick={() => {
        download(new Blob([JSON.stringify(project)], { type: 'application/json' }), project.title + '.madar.json');
        setSaved(project); setSavedTracks({}); setNotice('بدأ تنزيل المشروع بالنصوص والبيانات دون الصوت.');
      }}><Save size={16}/>{hasAudio ? 'حفظ دون الصوت' : 'حفظ المشروع'}</button>
      {hasAudio && !library && <button type="button" disabled={exporting || locked || !parsed.success} onClick={() => {
        try {
          download(audioProject(project, tracks), project.title.replace(/[\\/:*?"<>|]/g, '-') + '.madarav');
          setNotice('بدأ تنزيل المشروع مع الصوت. تأكّد من اكتمال التنزيل قبل المغادرة.');
          setSaved(project); setSavedTracks(tracks);
        } catch { setNotice('تعذّر تجميع الصوت. نزّل المسارات منفصلة واحفظ المشروع دون الصوت.'); }
      }}><Save size={16}/>حفظ مع الصوت</button>}
      {exporting ? <button type="button" onClick={() => { stop(); setNotice('أُلغي التصدير.'); }}>إلغاء التصدير</button> :
        <button type="button" className="ag-primary" disabled={!parsed.success || outside || locked || !mime || audioBlocked} onClick={() => start(true)}>
          <Download size={16}/>تصدير الفيديو {mime?.includes('mp4') ? 'MP4' : 'WebM'}
        </button>}
    </div>
    {!mime && <p role="alert">هذا المتصفح لا يدعم تسجيل الفيديو. احفظ المشروع وافتحه في متصفح حديث.</p>}
    {library && <small className="block">تسجيل المكتبة مخصّص للمعاينة والفيديو. احفظ المشروع دون الصوت وأعد اختيار التسجيل عند فتحه.</small>}
    {project.map && <div className="ag-row"><small>يشمل ملف المشروع صورة الخريطة من {project.map.credit}.</small>
      {!usesMap && <button type="button" disabled={locked || exporting} onClick={() => update({map:undefined,
        shots:project.shots?.map(s => ({...s,markers:undefined}))})}>إزالة الخريطة ونقاطها من المشروع</button>}
    </div>}
    {audioBlocked && <p role="alert">تعذّر التحقق من حقوق التسجيل. تحقّق من الاتصال أو أزل تسجيل المكتبة.</p>}
    {outside && <p role="alert">وقت التعليق يتجاوز مدة الفيديو. عدّل بدايته من قسم الصوت قبل تشغيل الفيديو أو تصديره.</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="ag-jump" role="group" aria-label="الانتقال داخل الجرافيك الآلي">
      {['المعاينة', 'البيانات', 'الصوت'].map((label, i) => <button key={label} type="button" onClick={event => {
        const panel = event.currentTarget.closest('.ag-work')?.querySelector<HTMLElement>(['.ag-middle', '.ag-data', '.ag-audio'][i]);
        panel?.scrollIntoView({ block: 'start' });
        panel?.focus({ preventScroll: true });
      }}>{label}</button>)}
    </div>
    {rendered && <fieldset disabled={busy || reading || mode !== 'idle'}>
      <VideoDelivery key={rendered.file.lastModified} {...rendered} setBusy={setDelivering} permitted={() => mayUseAudio(tracks)}/>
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
            {!parsed.success && <span role="alert">{usesMap && !project.map ? 'أرفق صورة الخريطة من تحرير المشاهد.' : 'أكمل العنوان والمصدر والبيانات وحدد مدة بين ٦ و٩٠ ثانية.'}</span>}
          </div>
          <div className="ag-row ag-player" dir="ltr">
            <button className="ag-primary" type="button" aria-label={mode === 'playing' ? 'إيقاف مؤقت' : 'تشغيل الفيديو'}
              disabled={!parsed.success || outside || busy || audioBlocked} onClick={() => mode === 'playing' ? stop() : start(false)}>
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
            <div ref={sceneStrip} className="ag-cuts" style={{gridTemplateColumns: shots.map(s => 'minmax(66px,' + s.shot.seconds + 'fr)').join(' ')}}>
              {shots.map(({ shot, start, end }, i) => <button key={i} type="button"
                aria-pressed={shotIndex === i}
                onClick={() => seek((start+end)/2)}>{sceneKinds[shot.kind]}<br/>{shot.seconds} ث</button>)}
            </div>
            <div className="ag-track ag-voice" dir="rtl">{tracks.voice ? 'التعليق · ' + tracks.voice.name : 'دون تعليق صوتي'}
              {tracks.voice && project.duration > 0 && <AudioWave track={tracks.voice} start={narration}
                length={voiceDuration(project,tracks.voice)} duration={project.duration}/>}
            </div>
            <div className="ag-track ag-voice" dir="rtl">{tracks.music ? 'الموسيقى · ' + tracks.music.name : 'دون موسيقى'}
              {tracks.music && project.duration > 0 && <AudioWave track={tracks.music} start={0}
                length={tracks.music.buffer.duration} duration={project.duration} loop/>}
            </div>
            {project.captions && parsed.success && shots[shotIndex] && <div className="ag-track" dir="rtl">
              الترجمة · {captionFor(parsed.data,shots[shotIndex].shot)}
            </div>}
            <i style={{ left: position * 100 + '%', top: 60, bottom: 0, height: 'auto' }}/>
          </div>
          <Scenes p={project} update={update} seek={seek} time={time} onRead={value => { if (value) stop(); setReading(value); }}/>
          </fieldset>
          {parsed.success && <Frames p={parsed.data} time={time} busy={locked} toggle={flag => { if (flag) stop(); setBusy(flag); }}/>}
          <details className="ag-options">
            <summary><SlidersHorizontal size={16}/> تخصيص المشاهد والألوان</summary>
            <fieldset className="ag-body" disabled={busy}>
              <label>ألوان العرض<select value={project.style} onChange={e => update({ style: e.target.value as Project['style'] })}>
                <option value="sea">بحري</option><option value="plum">برقوقي</option><option value="blue">أزرق وذهبي</option></select></label>
              <label>حركة المشاهد<select value={project.motion ?? 'normal'} onChange={e => update({motion:e.target.value as Project['motion']})}>
                <option value="normal">عادية</option><option value="gentle">هادئة</option><option value="still">دون حركة</option></select></label>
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
    <small>ملف JSON يحفظ المشروع دون الصوت. يجمع «حفظ مع الصوت» المشروع ومرفقاته في ملف محلي واحد. لا تشاركه دون إذن أصحاب المواد.</small>
  </div>;
}
