import { useState, useEffect, useRef, useMemo, type RefObject } from 'react';
import { Undo2, Redo2, Sparkles, ClipboardCheck, PanelsTopLeft, Clapperboard, ChevronLeft, ChevronRight, FolderOpen, Download, Maximize2, Pause, Play, RotateCcw, Save, SquareDashed, SlidersHorizontal } from 'lucide-react';
import { sample, captionFor, projectSchema, sceneKinds, sizes, timeline, type Project } from './project';
import { StoryboardAssistant } from './StoryboardAssistant';
import { Image as Picture } from 'lucide-react';
import { PosterStudio } from './PosterStudio';
import { FreeStudio } from './FreeStudio';
import { videoReview } from './storyboardPlan';
import { slideStyleLabels, slideStyles, type SlidePreset } from './slideStyle';
import { Scenes } from './Scenes';
import { SceneOrganizer } from './SceneOrganizer';
import { Frames } from './Frames';
import { VideoDelivery } from './VideoDelivery';
import { DataPanel } from './DataPanel';
import { AudioPanel } from './AudioPanel';
import { drawFrame } from './draw';
import { colorWarning, videoPalette } from './appearance';
import { download, play, voiceDuration, type Tracks } from './transport';
import { AudioWave } from './AudioWave';
import { audioProject, readProject } from './projectFile';
import { mayUseAudio } from './libraryAudio';
import './autoGraphics.css';
import './visualStudio.css';
import { confirmDialog } from '../../services/dialogs';
import { isEditingTarget, matchesShortcutKey } from '../../shared/keyboard';

const clock = (t: number) => new Date(t * 1000).toISOString().slice(14, 22);
type HistoryEntry = { project: Project; time: number };
export default function AutoGraphics({ graphicsLeave, userId }: { userId:string; graphicsLeave: RefObject<(() => Promise<boolean>) | null> }) {
  const [project, setProject] = useState(sample);
  const [photos,setPhotos] = useState(false);
  const [posterDirty,setPosterDirty] = useState(false);
  const [free,setFree] = useState(false);
  const [freeDirty,setFreeDirty] = useState(false);
  const [freeBusy,setFreeBusy] = useState(false);
  const [opened,setOpened] = useState(0);
  const preference='madar.video.layout.'+userId;
  const [advanced,setAdvanced]=useState(()=>{try{return localStorage.getItem(preference)==='advanced';}catch{return false;}});
  const [assistant,setAssistant]=useState<number|'all'>();
  const [assistantDirty, setAssistantDirty] = useState(false);
  const [generating,setGenerating]=useState(false);
  const [review,setReview]=useState(false);
  const [scale,setScale]=useState(1);
  const [guides, setGuides] = useState(false);
  const palette = videoPalette(project);
  const contrast = useMemo(() => colorWarning(project), [project]);
  const problems=useMemo(()=>videoReview(project),[project]);
  const undo=useRef<HistoryEntry[]>([]);
  const redo=useRef<HistoryEntry[]>([]);
  const lastEdit=useRef({key:'',at:0});
  const workspace=useRef<HTMLDivElement>(null);
  function changeMode(next:boolean) {
    setAdvanced(next);
    try{localStorage.setItem(preference,next?'advanced':'simple');}catch{/* session only */}
  }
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
  const locked = busy || reading || delivering || generating;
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
  const dirty = changed || locked || exporting || assistantDirty;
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
  }, [shotIndex, shots.length, scale, advanced]);
  const [fps, setFps] = useState<25 | 30>(25);
  const canRender = 'VideoEncoder' in window && (!hasAudio || 'AudioEncoder' in window);
  function trimBoundary(change:number) {
    const adjusted=shots.map(t=>({...t.shot}));
    const left=adjusted[shotIndex], right=adjusted[shotIndex+1];
    if (!left || !right || left.seconds+change<1 || right.seconds-change<1) return;
    left.seconds+=change; right.seconds-=change;
    update({shots:adjusted});seek(shots[shotIndex].start+left.seconds/2);
  }
  function stop() {
    cancel.current?.();
    cancel.current = null;
    setMode('idle');
  }
  function seek(t: number) {
    stop();
    setTime(t);
  }
  function clearAssistant() {
    setAssistant(undefined);
    setAssistantDirty(false);
  }
  async function closeAssistant() {
    if (generating) return;
    if (assistantDirty && !await confirmDialog({ title: 'تجاهل مسودة مساعد الشرائح؟',
      message: 'لم تُطبّق المسودة على الفيديو. سيؤدي الإغلاق إلى فقدان النص والمقترحات في المساعد.',
      confirmLabel: 'تجاهل المسودة', cancelLabel: 'البقاء هنا', danger: true, focusCancel: true })) return;
    clearAssistant();
  }
  function remember(key='') {
    const at=Date.now();
    if (!key || key!==lastEdit.current.key || at-lastEdit.current.at>650 || project===saved) {
      undo.current=[...undo.current.slice(-19), { project, time }];
    }
    lastEdit.current={key,at};redo.current=[];
  }
  function restore(forward:boolean) {
    if (locked || exporting) return;
    const previous=(forward ? redo : undo).current.pop();
    if (!previous) return;
    (forward ? undo : redo).current.push({ project, time });
    lastEdit.current={key:'',at:0};
    stop();setRendered(undefined);setTime(previous.time);
    setProject(previous.project);setOpened(x=>x+1);setNotice('');
    if (!assistantDirty) clearAssistant();
  }
  function update(patch: Partial<Project>, historyKey?: string) {
    const [first,...more]=Object.keys(patch);
    remember(historyKey ?? (more.length||first==='shots'?'':first));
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
    if (!dirty && !posterDirty && !freeDirty) return;
    graphicsLeave.current = () => delivering ? Promise.resolve(false) : posterDirty || freeDirty ? confirmDialog({
      title:'مغادرة الجرافيك الآلي؟',message:'ستفقد مسوداتك وأي تغييرات غير محفوظة في الفيديو والصور. نزّل عملك قبل المغادرة.',
      confirmLabel:'مغادرة',cancelLabel:'البقاء هنا',danger:true,focusCancel:true,
    }) : confirmDialog({ title: 'مغادرة الفيديو؟',
      message: assistantDirty ? 'ستفقد مسودة المساعد وأي تعديلات وصوت محلي لم تحفظها.' : 'ستفقد التعديلات والصوت المحلي غير المحفوظ.',
      confirmLabel: 'مغادرة الفيديو', cancelLabel: 'البقاء هنا', danger: true, focusCancel: true });
    const guard = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener('beforeunload', guard);
    return () => { graphicsLeave.current = null; window.removeEventListener('beforeunload', guard); };
  }, [graphicsLeave, dirty, posterDirty, freeDirty, delivering, assistantDirty]);
  async function applyFree(next:Project){
    if(locked || exporting || freeBusy)return;
    if((changed||assistantDirty||!project.sample)&&!await confirmDialog({
      title:'فتح المشاهد في محرّر الفيديو؟',
      message:'ستحل المشاهد محل الفيديو الحالي ومسودة مساعده. يمكنك التراجع عن تغيير المشاهد. تبقى مسارات الصوت المرفقة.',
      confirmLabel:'فتح للتحرير',focusCancel:true,
    }))return;
    remember();stop();clearAssistant();setRendered(undefined);setTime(0);
    setProject(next);setOpened(v=>v+1);setFree(false);
    setNotice(hasAudio?'راجع توافق الصوت المرفق مع المشاهد الجديدة.':'راجع المشاهد ثم احفظ المشروع أو صدّر الفيديو.');
  }
  function start(render: boolean) {
    if (!parsed.success || !canvas.current || locked || exporting || outside) return;
    if (!mayUseAudio(tracks,project.duration)) {
      setNotice('تعذّر تأكيد حقوق الصوت لكامل مدة الفيديو. راجع التسجيل أو استبدله.'); return;
    }
    stop();
    const p = parsed.data;
    setMode(render ? 'exporting' : 'playing');
    if (render) { setTime(0); setRendered(undefined); }
    setNotice(render ? 'جارٍ تصدير الفيديو محليًا. أبقِ التبويب مفتوحًا حتى يبدأ التنزيل.' : '');
    cancel.current = play(canvas.current, p, tracks, render || time >= p.duration ? 0 : time, render ? fps : undefined, setTime, (err, blob) => {
      cancel.current = null;
      setMode('idle');
      if (blob) {
        if (!mayUseAudio(tracks)) { setNotice('تغيّرت صلاحية تسجيل المكتبة أثناء التصدير. راجع التسجيل.'); return; }
        const name = p.title.replace(/[\\/:*?"<>|]/g, '-') + (blob.type === 'video/mp4' ? '.mp4' : '.webm');
        setRendered({ project: p, file: new File([blob], name, { type: blob.type }) });
        try { download(blob,name); }
        catch { setNotice('اكتمل الفيديو وتعذّر بدء التنزيل. جرّب تنزيله من خيارات التسليم.'); return; }
      }
      setNotice(err || (blob ? 'اكتمل التصدير بمعدل ' + fps + ' إطارًا في الثانية. تحقّق من التنزيل على جهازك.' : ''));
    });
  }
  async function open(file: File) {
    if (dirty && !await confirmDialog({ title: 'استبدال الفيديو الحالي؟',
      message: 'سيحلّ المشروع المختار ومساراته الصوتية محل التعديلات الحالية.' + (assistantDirty ? ' ستفقد مسودة المساعد أيضًا.' : ''),
      confirmLabel: 'فتح المشروع', cancelLabel: 'إلغاء', danger: true, focusCancel: true })) return;
    stop();
    setBusy(true);
    try {
      const { project: next, tracks: audio } = await readProject(file);
      setRendered(undefined);
      setTracks(audio);
      setSavedTracks(audio);
      undo.current=[];redo.current=[];clearAssistant();setProject(next);
      setOpened(id => id+1);
      setSaved(next);
      setTime(next.duration / 2);
      setNotice(audio.voice || audio.music ? 'فُتح المشروع مع الصوت.' : 'فُتح المشروع. أعد إرفاق الصوت عند الحاجة.');
    } catch { setNotice('تعذّر فتح المشروع أو قراءة صوته. بقي المشروع الحالي دون تغيير.'); }
    finally { setBusy(false); }
  }
  return <div ref={workspace} dir="rtl" className={'ag-work '+(advanced?'ag-advanced':'ag-simple')} onKeyDown={event => {
    if (free || photos || locked || exporting || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey ||
        isEditingTarget(event.target) || document.querySelector('[role=dialog], [role=alertdialog], dialog[open]')) return;
    if (event.ctrlKey || event.metaKey) {
      const z = matchesShortcutKey(event.nativeEvent, 'z');
      if (!z && (event.shiftKey || !matchesShortcutKey(event.nativeEvent, 'y'))) return;
      event.preventDefault();
      if (!event.repeat) restore(!z || event.shiftKey);
      return;
    }
    const strip = sceneStrip.current;
    if (event.shiftKey || !strip || !(event.target instanceof HTMLButtonElement) || event.target.parentElement !== strip) return;
    const i = Array.from(strip.children).indexOf(event.target);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? shots.length - 1 :
      event.key === 'ArrowRight' ? i + 1 : event.key === 'ArrowLeft' ? i - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    if (shots[next]) {
      seek((shots[next].start + shots[next].end) / 2);
      (strip.children[next] as HTMLButtonElement).focus({ preventScroll: true });
    }
  }}>
    <div className="ag-row ag-head">
      <h1>الجرافيك الآلي</h1>
      <div data-madar-tabs className="ag-switch" role="group" aria-label="نوع التصميم">
        <button type="button" aria-pressed={!photos&&!free} disabled={freeBusy} onClick={()=>{setPhotos(false);setFree(false);}}><Clapperboard size={16}/>الفيديو</button>
        <button type="button" aria-pressed={photos} disabled={freeBusy||locked||exporting} onClick={()=>{stop();setPhotos(true);setFree(false);}}><Picture size={16}/>الصور</button>
        <button type="button" aria-pressed={free} disabled={locked||exporting} onClick={()=>{stop();setFree(true);setPhotos(false);}}><Sparkles size={16}/>الوضع الحر</button>
      </div>
    </div>
    {(photos || posterDirty) && <div hidden={!photos}><PosterStudio onDirty={setPosterDirty} userId={userId}/></div>}
    {(free||freeDirty)&&<div hidden={!free}><FreeStudio userId={userId} onBusy={setFreeBusy} onDirty={setFreeDirty}
      visible={free} apply={next=>void applyFree(next)}/></div>}
    <div hidden={photos||free}>
    <div className="ag-row ag-head">
      <span className="ag-tagline">حوّل خبرًا أو أرقامًا أو صورًا إلى فيديو</span>
      <small><span>مشروع محلي · </span>{changed ? 'تغييرات غير محفوظة' : project.sample ? 'مثال تدريبي' : 'نسخة محلية'}</small>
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
      <div className="ag-row">
        <select aria-label="معدل إطارات التصدير" title="معدل ثابت بالإطارات في الثانية" dir="ltr" style={{ width: 'auto' }}
          value={fps} disabled={locked || exporting} onChange={e => { setFps(e.target.value === '30' ? 30 : 25); setRendered(undefined); setNotice(''); }}>
          <option value="25">25 fps</option><option value="30">30 fps</option>
        </select>
        {exporting ? <button type="button" onClick={() => { stop(); setNotice('أُلغي التصدير.'); }}>إلغاء التصدير · {Math.floor(position * 100)}٪</button> :
          <button type="button" className="ag-primary" disabled={!parsed.success || outside || locked || !canRender || audioBlocked} onClick={() => start(true)}>
            <Download size={16}/>تصدير الفيديو <bdi dir="ltr">MP4 / WebM</bdi>
          </button>}
      </div>
    </div>
    <div className="ag-tools">
      <div data-madar-tabs className="ag-switch" role="group" aria-label="مساحة العمل">
        <button type="button" aria-pressed={!advanced} onClick={()=>changeMode(false)}><PanelsTopLeft size={16}/>بسيط</button>
        <button type="button" aria-pressed={advanced} onClick={()=>changeMode(true)}><Clapperboard size={16}/>متقدّم</button>
      </div>
      <div className="ag-actions">
        <button type="button" title="تراجع عن آخر تعديل للمشاهد والبيانات · Ctrl+Z" aria-keyshortcuts="Control+z Meta+z" aria-label="تراجع" disabled={!undo.current.length||locked||exporting} onClick={()=>restore(false)}><Undo2 size={17}/></button>
        <button type="button" title="إعادة التعديل · Ctrl+Shift+Z" aria-keyshortcuts="Control+Shift+z Meta+Shift+z Control+y" aria-label="إعادة التعديل" disabled={!redo.current.length||locked||exporting} onClick={()=>restore(true)}><Redo2 size={17}/></button>
      </div>
      <button type="button" title="فحص الفيديو" aria-label="فحص الفيديو" aria-expanded={review} onClick={()=>setReview(!review)}><ClipboardCheck size={16}/><span>فحص الفيديو</span>{problems.length?' '+problems.length:''}</button>
      <button title="مساعد الشرائح" aria-label="مساعد الشرائح" className="ag-assist" type="button" disabled={locked||exporting} aria-expanded={assistant!==undefined}
        onClick={()=>{stop();if (assistant === undefined) setAssistant('all'); else void closeAssistant();}}><Sparkles size={16}/><span>مساعد الشرائح</span><b className="ag-assist-short">مساعد</b></button>
    </div>
    {review && <section aria-label="فحص الفيديو" className="ag-panel ag-body ag-review">
      <strong>{problems.length ? 'قبل التسليم' : 'اكتمل فحص النص والمدة'}</strong>
      {problems.map(w=><p key={w}>{w}</p>)}
      <small>راجع صحة المصدر وحقوق الصور والصوت يدويًا. يعرض الفحص مؤشرات للقراءة والتوقيت.</small>
    </section>}
    {assistant!==undefined && <StoryboardAssistant key={assistant} project={project} pending={value=>{if(value)stop();setGenerating(value);}}
      onDraft={() => setAssistantDirty(true)} close={()=>void closeAssistant()} index={assistant==='all'?undefined:assistant} apply={p=>{
        remember();stop();setRendered(undefined);setProject(p);setTime(assistant==='all'?0:time);
        setOpened(v=>v+1);clearAssistant();setNotice('طُبّق اقتراحك على المشروع المحلي. راجع المعاينة ثم احفظ النسخة.');
        workspace.current?.querySelector<HTMLElement>('.ag-middle')?.focus();
      }}/>}
    {!canRender && <p role="alert">هذا المتصفح لا يدعم التصدير بمعدل ثابت لهذا المشروع. احفظ المشروع وافتحه في متصفح حديث عبر اتصال آمن.</p>}
    {library && <small className="block">تسجيل المكتبة مخصّص للمعاينة والفيديو. احفظ المشروع دون الصوت وأعد اختيار التسجيل عند فتحه.</small>}
    {project.map && <div className="ag-row"><small>يشمل ملف المشروع صورة الخريطة من {project.map.credit}.</small>
      {!usesMap && <button type="button" disabled={locked || exporting} onClick={() => update({map:undefined,bounds:undefined,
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
    <fieldset className="ag-layout" disabled={exporting || reading || delivering || generating}>
      <DataPanel p={project} update={update} locked={busy} onRead={value => { if (value) stop(); setReading(value); }}/>
      <div className="ag-middle" data-aspect={project.aspect ?? '16:9'} tabIndex={-1}>
        <fieldset disabled={busy} className="ag-panel">
          <h2 className="ag-preview-heading"><span>معاينة الفيديو <small dir="ltr">{width} × {height}</small></span>
            <select dir="ltr" aria-label="أبعاد الفيديو" value={project.aspect ?? '16:9'}
              onChange={e => update({ aspect: e.target.value as Project['aspect'] })}>
              {Object.keys(sizes).map(size => <option key={size}>{size}</option>)}
            </select>
            <button type="button" aria-label="حدود الأمان" title="حدود الأمان للمعاينة فقط" aria-pressed={guides} onClick={() => setGuides(value => !value)}><SquareDashed size={16}/></button>
            {document.fullscreenEnabled && <button type="button" aria-label="تكبير المعاينة" title="تكبير المعاينة" onClick={() => void canvas.current?.parentElement?.requestFullscreen().catch(() => setNotice('تعذّر تكبير المعاينة.'))}><Maximize2 size={16}/></button>}
          </h2>
          <div className="ag-screen">
            <canvas width={width} height={height} style={{aspectRatio: width + '/' + height}} ref={canvas} aria-label="معاينة الإنفوجرافيك"/>
            {guides && parsed.success && <svg aria-hidden="true" className="ag-safe" viewBox={'0 0 ' + width + ' ' + height} fill="none">
              <rect x={width * .05} y={height * .05} width={width * .9} height={height * .9} stroke="#fff" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
              <rect x={width * .1} y={height * .1} width={width * .8} height={height * .8} stroke="#ffd767" vectorEffect="non-scaling-stroke" />
            </svg>}
            {!parsed.success && <span role="alert">{project.tablePending && shots.some(s=>['bars','rank','trend','result'].includes(s.shot.kind)) ? 'راجع جدول الأرقام واعتمده قبل رسمه.' : usesMap && !project.map ? 'أرفق صورة الخريطة من تحرير المشاهد.' : 'أكمل العنوان والمصدر والبيانات وحدد مدة بين ٦ و٩٠ ثانية.'}</span>}
          </div>
          {guides && <small className="ag-shortcuts">هوامش إرشادية للصورة ٥٪ وللنص ١٠٪. لا تظهر الخطوط في التصدير.</small>}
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
          <div className="ag-strip-tools">
            <button type="button" aria-label="الشريحة السابقة" disabled={shotIndex<=0} onClick={()=>seek(shots[shotIndex-1].start)}><ChevronRight size={16}/></button>
            <button type="button" aria-label="الشريحة التالية" disabled={shotIndex<0||shotIndex>=shots.length-1} onClick={()=>seek(shots[shotIndex+1].start)}><ChevronLeft size={16}/></button>
            <strong>شريحة {Math.max(0,shotIndex+1)} من {shots.length}</strong>
            <button type="button" disabled={locked||assistant!==undefined||shotIndex<0} onClick={()=>{stop();setAssistant(shotIndex);}}><Sparkles size={15}/>اقتراح بديل</button>
          </div>
          {advanced && <div className="ag-strip-tools ag-precision" aria-label="ضبط المونتاج">
            <button type="button" aria-label="رجوع ٤٠ مللي ثانية" onClick={()=>seek(Math.max(0,time-.04))}>−٤٠ ملث</button>
            <button type="button" aria-label="تقدّم ٤٠ مللي ثانية" onClick={()=>seek(Math.min(project.duration,time+.04))}>+٤٠ ملث</button>
            <label>تكبير الشريط<select aria-label="تكبير الشريط" value={scale} onChange={e=>setScale(+e.target.value)}>
              {[1,2,4].map(n=><option key={n} value={n}>{n}×</option>)}</select></label>
            <span>نقطة القطع</span>
            <button type="button" aria-label="تقديم القطع ثانية" disabled={!shots[shotIndex+1]||shots[shotIndex].shot.seconds<=1}
              onClick={()=>trimBoundary(-1)}>−١ ث</button>
            <button type="button" aria-label="تأخير القطع ثانية" disabled={!shots[shotIndex+1]||shots[shotIndex+1].shot.seconds<=1}
              onClick={()=>trimBoundary(1)}>+١ ث</button>
          </div>}
          <div className="ag-tracks" dir="ltr">
            <div ref={sceneStrip} className="ag-cuts" role="group" aria-label="شريط توقيت المشاهد" aria-keyshortcuts="ArrowRight ArrowLeft Home End" style={{gridTemplateColumns: shots.map(s => advanced && scale>1 ? Math.max(68,Math.round(s.shot.seconds*scale*26))+'px' : 'minmax(66px,' + s.shot.seconds + 'fr)').join(' ')}}>
              {shots.map(({ shot, start, end }, i) => <button key={i} type="button"
                aria-pressed={shotIndex === i} title={(shot.heading || sceneKinds[shot.kind]) + ' · ' + clock(start)}
                onClick={() => seek((start+end)/2)}><span dir="rtl">{shot.heading || sceneKinds[shot.kind]}</span><small>{shot.seconds} ث</small></button>)}
            </div>
            <div className="ag-track ag-voice" hidden={!advanced&&!tracks.voice} dir="rtl">{tracks.voice ? 'التعليق · ' + tracks.voice.name : 'دون تعليق صوتي'}
              {tracks.voice && project.duration > 0 && <AudioWave track={tracks.voice} start={narration}
                length={voiceDuration(project,tracks.voice)} duration={project.duration}/>}
            </div>
            <div className="ag-track ag-voice" hidden={!advanced&&!tracks.music} dir="rtl">{tracks.music ? 'الموسيقى · ' + tracks.music.name : 'دون موسيقى'}
              {tracks.music && project.duration > 0 && <AudioWave track={tracks.music} start={0}
                length={tracks.music.buffer.duration} duration={project.duration} loop/>}
            </div>
            {project.captions && parsed.success && shots[shotIndex] && <div className="ag-track" dir="rtl">
              الترجمة · {captionFor(parsed.data,shots[shotIndex].shot)}
            </div>}
            <i style={{ left: position * 100 + '%', top: 60, bottom: 0, height: 'auto' }}/>
          </div>
          {advanced && <small className="ag-shortcuts">على شريط المشاهد، استخدم السهمين للتنقّل و<bdi>Home</bdi> و<bdi>End</bdi> للطرفين.</small>}
          <SceneOrganizer project={project} items={shots} current={shotIndex} seek={seek}
            apply={({ shots, duration, time }) => { update({ shots, duration }); seek(time); }} />
          <Scenes opened={opened} p={project} update={update} seek={seek} time={time} onRead={value => { if (value) stop(); setReading(value); }}/>
          </fieldset>
          {parsed.success && <Frames p={parsed.data} time={time} busy={locked} toggle={flag => { if (flag) stop(); setBusy(flag); }}/>}
          <details className="ag-options">
            <summary><SlidersHorizontal size={16}/> تخصيص المشاهد والألوان</summary>
            <fieldset className="ag-body" disabled={busy}>
              <label>أسلوب العرض<select value={project.slideStyle??''} onChange={e=>update({slideStyle:(e.target.value || undefined) as SlidePreset|undefined})}>
                <option value="">التصميم الأصلي</option>{slideStyles.map(k=><option key={k} value={k}>{slideStyleLabels[k]}</option>)}</select></label>
              <div className="ag-pair">
                <label>ألوان العرض<select value={project.style} onChange={e => update({ style: e.target.value as Project['style'], colors: undefined })}>
                  <option value="sea">بحري</option><option value="plum">برقوقي</option><option value="blue">أزرق وذهبي</option></select></label>
                <label>خط الفيديو<select value={project.typeface ?? 'classic'} onChange={e => update({ typeface: e.target.value as Project['typeface'] })}>
                  <option value="classic">كلاسيكي</option><option value="madar">خط مدار العربي</option><option value="serif">نسخ تقليدي</option>
                </select></label>
              </div>
              <div className="ag-pair">
                {(['accent', 'secondary'] as const).map(key => {
                  const label = key === 'accent' ? 'اللون البارز' : 'اللون الثانوي';
                  return <label key={key}>{label}<span className="ag-color">
                    <input type="color" aria-label={label} value={palette[key]}
                      onChange={e => update({ colors: { ...project.colors, [key]: e.target.value } }, 'color.' + key)} />
                    <bdi dir="ltr">{palette[key]}</bdi>
                  </span></label>;
                })}
              </div>
              {contrast && <p role="alert">{contrast}</p>}
              {project.colors && <button type="button" onClick={() => update({ colors: undefined })}>استعادة ألوان النمط</button>}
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
      <AudioPanel p={project} tracks={tracks} update={update} busy={busy} opened={opened} idle={mode === 'idle'} setBusy={value => { if (value) stop(); setBusy(value); }}
        change={(key, track, script) => { stop(); setRendered(undefined); setTracks(old => ({ ...old, [key]: track })); if (script) update({ script }); }}/>
    </fieldset>
    <small>ملف JSON يحفظ المشروع دون الصوت. يجمع «حفظ مع الصوت» المشروع ومرفقاته في ملف محلي واحد. لا تشاركه دون إذن أصحاب المواد.</small>
    </div>
  </div>;
}
