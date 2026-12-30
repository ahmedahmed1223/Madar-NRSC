import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, ImagePlus, Layers, Lock, LockOpen, Maximize2, Minimize2, Mountain, Pencil, SlidersHorizontal } from 'lucide-react';
import { copyGraphicMotion, moveSelection, pasteGraphicLayers, pasteGraphicMotion, type Motion } from './graphicsStudioTools';
import { GraphicsDesignerTools, useDesignerTools, type DesignerTools, type StudioCommand } from './GraphicsDesignerTools';
import { GraphicsStudioTools, GraphicsKeyframes } from './GraphicsStudioInserts';
import './GraphicsStudioDesigner.css';
import type { GraphicEntrance, GraphicTextMode } from '../../shared/ografTemplateDocument';
import { ArrowDown, ArrowUp, Grid2X2, Scan, Undo2, Redo2, CopyPlus, AlignCenterHorizontal, AlignCenterVertical, Copy, Save, Square, Trash2, Type } from 'lucide-react';
import { ografCanvasSizes, type OgrafTemplateDocument, type OgrafTemplateLayer } from '../../shared/ografTemplateDocument';
import { GraphicsTimeline } from './GraphicsTimeline';
import { GraphicsCanvas } from './GraphicsCanvas';
import { readGraphicsClip } from './graphicsVideo';
import { GraphicsMaterial } from './GraphicsMaterial';
import { textureSource,withTexture,withoutTexture } from './graphicsMaterialTools';

type Doc = OgrafTemplateDocument;
type Layer = OgrafTemplateLayer;
const control = 'min-h-10 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900';
const action = 'inline-flex min-h-10 items-center justify-center gap-1 rounded-lg border border-slate-300 px-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';

export function lowerThird(): Doc {
  return { schemaVersion: 1, name: 'شارة تعريف', aspectRatio: '16:9', layers: [
    { id: 'band', kind: 'shape', color: '#075985', x: 128, y: 804, width: 1664, height: 152, startMs: 0, endMs: 10000 },
    { id: 'headline', kind: 'text', value: 'اسم الضيف', field: 'guest', fontSize: 68, color: '#ffffff',
      alignment: 'right', direction: 'rtl', x: 164, y: 804, width: 1592, height: 152, startMs: 0, endMs: 10000 },
  ] };
}

function fitDocument(doc: Doc, ratio: Doc['aspectRatio']): Doc {
  const source = ografCanvasSizes[doc.aspectRatio];
  const target = ografCanvasSizes[ratio];
  const scale = (n: number, axis: 'width' | 'height') => Math.round(n * target[axis] / source[axis]);
  return { ...doc, aspectRatio: ratio, layers: doc.layers.map(layer => {
    const x = Math.min(target.width - 1, scale(layer.x, 'width'));
    const y = Math.min(target.height - 1, scale(layer.y, 'height'));
    const width = Math.max(1, Math.min(target.width - x, scale(layer.width, 'width')));
    const height = Math.max(1, Math.min(target.height - y, scale(layer.height, 'height')));
    return { ...layer, x, y, width, height,
      frames: layer.frames?.map(f => ({ ...f, x: Math.min(target.width - width, scale(f.x, 'width')), y: Math.min(target.height - height, scale(f.y, 'height')) })),
      ...(layer.kind === 'text' ? { fontSize: Math.max(8, Math.min(240, scale(layer.fontSize, 'width'))) } : {}),
    };
  }) };
}

export function GraphicsTemplateEditor({ doc, onChange: publish, onSave, busy, dirty, onReviewSlot, onExpand, expanded, previewStatus, tools: shared }: {
  tools?: DesignerTools;
  doc: Doc; onChange: (doc: Doc) => void; onSave: (copy?: boolean) => void; busy: boolean; dirty: boolean;
  onReviewSlot?: (element: HTMLDivElement | null) => void;
  onExpand?: () => void; expanded?: boolean; previewStatus?: string;
}) {
  const [id, setId] = useState(doc.layers.at(-1)?.id);
  const [panel, setPanel] = useState<'fields' | 'design' | 'motion'>('fields');
  const [backdrop, setBackdrop] = useState(true);
  const [examples, setExamples] = useState<Record<string, string>>({});
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const fallback = useDesignerTools();
  const tools = shared ?? fallback;
  const sizes = [tools.settings.sizes[0], tools.settings.sizes[1]];
  const [toolMessage, setToolMessage] = useState('');
  const [time, setTime] = useState(doc.layers.at(-1)?.startMs ?? 0);
  const [safeArea, setSafeArea] = useState(true);
  const [snap, setSnap] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [simulate, setSimulate] = useState(false);
  const [reading, setReading] = useState(false);
  const clipPicker = useRef<HTMLInputElement>(null);
  const clipRead = useRef<AbortController | null>(null);
  useEffect(() => () => clipRead.current?.abort(), []);
  const [imageError, setImageError] = useState('');
  const textInput = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const current = useRef<Doc | null>(doc);
  useEffect(() => {
    current.current = busy ? null : doc;
    return () => { current.current = null; };
  }, [doc, busy]);
  const past = useRef<Doc[]>([]);
  const future = useRef<Doc[]>([]);
  const interaction = useRef(false);
  const grouped = useRef(false);
  const onChange = (next: Doc) => {
    if (busy) return;
    if (!grouped.current) past.current = [...past.current.slice(-59), doc];
    grouped.current = interaction.current;
    future.current = [];
    publish(next);
  };
  const restore = (redo: boolean) => {
    const source = redo ? future : past;
    const destination = redo ? past : future;
    const next = source.current.pop();
    if (!next) return;
    grouped.current = false;
    destination.current.push(doc);
    const selected = next.layers.find(l => l.id === id) ?? next.layers.at(-1);
    setId(selected?.id);
    setTime(selected?.startMs || 0);
    publish(next);
  };
  const stopGrouping = () => { interaction.current = false; grouped.current = false; };
  const index = doc.layers.findIndex(l => l.id === id);
  const layer = doc.layers[index];
  const source = layer && textureSource(doc,layer);
  const changeTexture = (png?:string,clipMs?:number) => {
    if (busy || reading || !layer || layer.locked) return;
    try {
      const result = png ? withTexture(doc,layer.id,png,clipMs) : withoutTexture(doc,layer.id);
      const selected = result.doc.layers.find(l => l.id === result.selected)!;
      stopGrouping();
      onChange(result.doc);
      setId(selected.id); setChecked(new Set());
      setPanel('design'); setTime(selected.startMs);
      setImageError('');
    } catch (error) { setImageError(error instanceof Error ? error.message : 'تعذّر تطبيق الخامة.'); }
  };
  const selection = new Set(doc.layers.filter(item => checked.has(item.id)).map(item => item.id));
  const targets = selection.size ? selection : new Set(id ? [id] : []);
  const selectLayers = (items: Layer[]) => {
    setChecked(new Set(items.map(l => l.id)));
    if (items.length) { setId(items.at(-1)?.id); setTime(items.at(-1)?.startMs ?? 0); }
  };
  const clock = layer?.kind === 'text' && (layer.textMode === 'clockLocal' || layer.textMode === 'clockUtc');
  const movingText = layer?.kind === 'text' && (layer.textMode === 'words' || layer.textMode === 'ticker');
  const motion = layer && (layer.entrance || layer.exit || layer.frames || movingText) ? copyGraphicMotion(layer) : undefined;
  const command = (action: StudioCommand, saved?: Motion) => {
    const { clipboard, setClipboard } = tools;
    try {
      if (action === 'copy') {
        const layers = doc.layers.filter(l => targets.has(l.id));
        if (!layers.length) throw new Error('حدّد الطبقات أولًا.');
        setClipboard({ ...clipboard, layers: { ...doc, layers } });
        setToolMessage('نُسخت الطبقات المحددة.');
      } else if (action === 'paste') {
        if (!clipboard.layers) throw new Error('انسخ طبقة أولًا.');
        const pasted = pasteGraphicLayers(doc, fitDocument(clipboard.layers, doc.aspectRatio).layers);
        onChange(pasted);
        selectLayers(pasted.layers.slice(doc.layers.length));
        setToolMessage('لُصقت الطبقات بحقول مستقلة.');
      } else if (action === 'copyMotion') {
        if (!motion) throw new Error('اختر طبقة متحرّكة.');
        setClipboard({ ...clipboard, motion });
        setToolMessage('نُسخت حركة الطبقة النشطة.');
      } else {
        const value = saved ?? clipboard.motion;
        if (!value || !targets.size) throw new Error('انسخ حركة وحدّد طبقة للصقها.');
        onChange(pasteGraphicMotion(doc, targets, value));
        setToolMessage('طُبّقت الحركة على التحديد.');
      }
    } catch (e) { setToolMessage(e instanceof Error ? e.message : 'تعذّر تنفيذ الإجراء.'); }
  };
  const { width, height } = ografCanvasSizes[doc.aspectRatio];
  const update = (patch: Partial<Layer>, target = id) => {
    if (doc.layers.find(l => l.id === target)?.locked) return;
    const layers = doc.layers.map(l => l.id === target ? { ...l, ...patch } as Layer : l);
    onChange({ ...doc, layers });
  };
  const add = (kind: 'text' | 'shape') => {
    const base = { id: 'l' + crypto.randomUUID(), x: 80, y: Math.round(height / 2), width: width - 160, height: 150,
      startMs: 0, endMs: Math.max(10000, ...doc.layers.map(l => l.endMs)) };
    const fresh: Layer = kind === 'shape' ? { ...base, kind, color: '#0e7490' }
      : { ...base, kind, value: 'نص جديد', fontSize: 60, color: '#ffffff', alignment: 'right', direction: 'rtl' };
    onChange({ ...doc, layers: [...doc.layers, fresh] });
    setPanel(kind === 'text' ? 'fields' : 'design');
    setId(fresh.id);
    setTime(0);
  };
  const addClip = async (file: File) => {
    const request = new AbortController();
    clipRead.current = request;
    setImageError('');
    setReading(true);
    try {
      const layer = await readGraphicsClip(file, request.signal);
      if (request.signal.aborted) return;
      if (current.current !== doc) throw new Error('تغيّر القالب. أعد اختيار الفيديو.');
      onChange({ ...doc, layers: [...doc.layers, layer] });
      setPanel('design');
      setId(layer.id);
      setTime(0);
    } catch (error) {
      if (!request.signal.aborted) setImageError(error instanceof Error ? error.message : 'تعذّر استيراد اللقطة.');
    } finally {
      if (!request.signal.aborted) { clipRead.current = null; setReading(false); }
    }
  };
  const addLogo = async (file: File) => {
    setImageError('');
    if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
      setImageError('اختر صورة PNG أو JPEG أو WebP حتى ٥ ميغابايت.');
      return;
    }
    setReading(true);
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      try {
        const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error();
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      } finally { bitmap.close(); }
      const png = canvas.toDataURL('image/png').split(',')[1];
      if (!png || atob(png).length > 262144) {
        setImageError('تجاوزت الصورة بعد التحويل ٢٥٦ كيلوبايت. اختر شعارًا بأبعاد أصغر.');
        return;
      }
      if (current.current !== doc) {
        setImageError('تغيّر القالب أثناء قراءة الصورة. أعد اختيار الشعار.');
        return;
      }
      const ratio = Math.min(1, 280 / Math.max(canvas.width, canvas.height));
      const logo: Layer = { kind: 'logo', id: 'l' + crypto.randomUUID(), png, x: 80, y: 80,
        width: Math.max(1, Math.round(canvas.width * ratio)), height: Math.max(1, Math.round(canvas.height * ratio)),
        startMs: 0, endMs: Math.max(10000, ...doc.layers.map(l => l.endMs)) };
      onChange({ ...doc, layers: [...doc.layers, logo] });
      setPanel('design');
      setId(logo.id);
      setTime(0);
    } catch { setImageError('تعذّرت قراءة صورة الشعار. جرّب ملفًا آخر.'); }
    finally { setReading(false); }
  };
  const reorder = (offset: number) => {
    const layers = [...doc.layers];
    layers.splice(index, 1);
    layers.splice(index + offset, 0, layer);
    onChange({ ...doc, layers });
  };
  const number = (label: string, key: 'x' | 'y' | 'width' | 'height' | 'startMs' | 'endMs' | 'fontSize', min: number, max: number) => {
    const value = key === 'fontSize' ? (layer.kind === 'text' ? layer.fontSize : 0) : layer[key];
    return <label className="min-w-0">{label}<input dir="ltr" type="number" className={control}
      min={Number.isFinite(min) ? min : undefined} max={Number.isFinite(max) ? max : undefined} value={Number.isFinite(value) ? value : ''}
      onChange={e => update({ [key]: e.target.valueAsNumber })} /></label>;
  };

  const duration = Math.max(1, ...doc.layers.map(l => Number.isFinite(l.endMs) ? l.endMs : 0));
  const texts = doc.layers.filter(item => item.kind === 'text');
  const fieldKeys = new Set(texts.map(item => item.field).filter(Boolean));
  const fieldLimit = fieldKeys.size >= 16;
  const imported = doc.layers.some(item => /^studio-\d+$/.test(item.id));
  const sharedField = layer?.kind === 'text' && layer.field && texts.some(item => item.id !== layer.id && item.field === layer.field);
  const changeField = (patch: Partial<Extract<Layer, {kind: 'text'}>>) => {
    if (layer?.kind !== 'text' || !layer.field) return;
    onChange({ ...doc, layers: doc.layers.map(item =>
      item.kind === 'text' && item.field === layer.field ? { ...item, ...patch } : item) });
  };
  const selectText = (item: typeof texts[number]) => {
    setPanel('fields');
    setId(item.id);
    setTime(item.startMs);
    requestAnimationFrame(() => textInput.current?.focus());
  };
  return <fieldset
    onPointerDownCapture={() => { interaction.current = true; grouped.current = false; }}
    onPointerUpCapture={stopGrouping} onPointerCancel={stopGrouping} onBlurCapture={stopGrouping}
    onKeyDown={e => {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); if (!busy && !reading && dirty) onSave(); return; }
      if (busy || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyC' || e.code === 'KeyV') &&
          !(e.target instanceof HTMLSelectElement) && !window.getSelection()?.toString()) {
        e.preventDefault(); e.stopPropagation();
        command(e.code === 'KeyC' ? (e.shiftKey ? 'copyMotion' : 'copy') : (e.shiftKey ? 'pasteMotion' : 'paste'));
      }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); restore(e.shiftKey); }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') { e.preventDefault(); restore(true); }
    }}
    className="studio-designer" dir="rtl" disabled={busy || reading}>
    <legend className="sr-only">تحرير القالب</legend>
    <div className="studio-titlebar">
      <div className="studio-title-controls">
      <label className="studio-name"><span className="sr-only">اسم القالب</span>
        <Pencil size={15} aria-hidden="true" />
        <input className={control} value={doc.name} maxLength={100} onChange={e => onChange({ ...doc, name: e.target.value })} />
      </label>
      <label><span className="sr-only">اللوحة</span><select className={control} value={doc.aspectRatio}
        onChange={e => onChange(fitDocument(doc, e.target.value as Doc['aspectRatio']))}>
        <option value="16:9">أفقي 16:9</option><option value="9:16">عمودي 9:16</option>
      </select></label>
      <button type="button" className={action} title="تراجع" aria-label="تراجع" disabled={!past.current.length} onClick={() => restore(false)}><Undo2 size={16}/></button>
      <button type="button" className={action} title="إعادة" aria-label="إعادة" disabled={!future.current.length} onClick={() => restore(true)}><Redo2 size={16}/></button>
      <button type="button" title="حفظ كنسخة" aria-label="حفظ كنسخة" className={action} onClick={() => onSave(true)}><Copy size={16} /></button>
      <div ref={onReviewSlot} className="studio-review-slot" />
      </div>
      <div className="studio-jumps">
        {([['center','اللوحة'],['stack','الطبقات'],['properties','الخصائص']] as const).map(([area,label]) =>
          <button type="button" key={area} className="studio-jump" aria-label={'انتقل إلى ' + label} onClick={e => {
            const target = e.currentTarget.closest('fieldset')?.querySelector<HTMLElement>('.studio-' + area);
            target?.focus({ preventScroll:true });
            target?.scrollIntoView({ block:'start' });
          }}>{label}</button>)}
        <button type="button" className={action + ' studio-save'}
          disabled={!dirty} onClick={() => onSave()}><Save size={16} />حفظ المسودة</button>
      </div>
    </div>
    <div className="studio-layout" style={{ '--stack-width': sizes[0] + '%', '--inspector-width': sizes[1] + '%' } as React.CSSProperties}>
      <section className="studio-stack" tabIndex={-1} aria-label="طبقات التصميم">
        <h3><Layers size={17} aria-hidden="true" />الطبقات <small>{doc.layers.length}</small></h3>
        <div className="studio-layer-list">
          {[...doc.layers].reverse().map((item, position) => {
            const name = item.kind === 'text' ? item.textMode === 'clockLocal' ? 'ساعة الجهاز'
              : item.textMode === 'clockUtc' ? 'ساعة UTC' : item.value || 'نص' : item.kind === 'shape' ? 'مستطيل' : item.kind==='logo' && item.id.startsWith('tex-') ? item.clipMs?'خامة متحركة':'خامة ثابتة' : 'شعار';
            const Icon = item.kind === 'text' ? Type : item.kind === 'shape' ? Square : ImagePlus;
            const visible = !hidden.has(item.id);
            return <div key={item.id} data-selected={item.id === id}>
              <input type="checkbox" aria-label={'تحديد متعدد ' + name} checked={selection.has(item.id)}
                onChange={event => {
                  const next = new Set(selection);
                  if (event.target.checked) next.add(item.id); else next.delete(item.id);
                  setChecked(next);
                }} />
              <button type="button" aria-pressed={item.id === id} onClick={() => {
                setId(item.id);
                setTime(Number.isFinite(item.startMs) ? item.startMs : 0);
                setPanel(item.kind === 'text' ? 'fields' : 'design');
              }}><Icon size={15} aria-hidden="true"/><bdi>{item.group && '◈ '}{name}</bdi></button>
              <button type="button" title="قفل الطبقة" aria-pressed={!!item.locked} aria-label={'قفل الطبقة ' + (doc.layers.length - position)}
                onClick={() => onChange({ ...doc, layers: doc.layers.map(l => l.id === item.id ? { ...l, locked: !l.locked || undefined } : l) })}>
                {item.locked ? <Lock size={14}/> : <LockOpen size={14}/>}
              </button>
              <button type="button" title="تغيير الرؤية في المعاينة فقط" aria-pressed={visible}
                aria-label={'إظهار الطبقة ' + (doc.layers.length - position) + ' في المعاينة فقط'} onClick={() => {
                  const next = new Set(hidden);
                  if (visible) next.add(item.id); else next.delete(item.id);
                  setHidden(next);
                }}>{visible ? <Eye size={15}/> : <EyeOff size={15}/>}</button>
            </div>;
          })}
        </div>
        <div role="group" aria-label="إضافة إلى التصميم" className="studio-add">
          <strong>أضف إلى التصميم</strong>
          <button className={action} type="button" disabled={doc.layers.length >= 48} onClick={() => add('text')}><Type size={16} />إضافة نص</button>
          <button className={action} type="button" disabled={doc.layers.length >= 48} onClick={() => add('shape')}><Square size={16} />إضافة مستطيل</button>
          <input type="file" hidden ref={picker} accept="image/png,image/jpeg,image/webp" onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void addLogo(file);
          }} />
          <button type="button" className={action} disabled={doc.layers.length >= 48} onClick={() => picker.current?.click()}>
            <ImagePlus size={16}/>{reading && !clipRead.current ? 'تجهيز الشعار…' : 'إضافة شعار'}
          </button>
          <input type="file" hidden ref={clipPicker} accept="video/mp4,video/webm" aria-label="ملف لقطة فيديو" onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void addClip(file);
          }} />
          <button type="button" className={action} disabled={doc.layers.length >= 48} onClick={() => clipPicker.current?.click()}
            title="أول ٤ ثوانٍ كحلقة مصغّرة من ١٦ إطارًا بلا صوت · MP4 أو WebM">
            {reading && clipRead.current ? 'تجهيز اللقطة…' : 'لقطة فيديو متكررة'}
          </button>
        </div>
        {doc.layers.some(layer => layer.kind === 'logo' && layer.clipMs) &&
          <p className="text-xs">تتكرر اللقطة بلا صوت من ١٦ إطارًا مصغّرًا لأوّل ٤ ثوانٍ كحد أقصى.</p>}
        {imageError && <p role="alert">{imageError}</p>}
        <div className="border-t border-current/15 px-2">
          <GraphicsMaterial layer={layer} onColor={layer ? color => {
            if (busy || reading || layer.locked || (layer.kind !== 'shape' && layer.kind !== 'text')) return;
            update({color});setPanel('design');setImageError('');
          } : undefined} onTexture={layer ? changeTexture : undefined} onMovingTexture={layer ? changeTexture : undefined}
            textureNotice="ستضاف الخامة بطبقة مستقلة مع توقيت الأصل وحركته. يبقى الأصل بعتامة صفر ويمكنك استعادته من خصائص الخامة."/>
        </div>
        <GraphicsStudioTools doc={doc} selection={selection} active={id} onChange={onChange} sizes={sizes}
          setSizes={next => tools.change({ sizes: [next[0], next[1]] })} select={selectLayers} />
        <GraphicsDesignerTools tools={tools} active={!!targets.size} command={command} motion={motion} message={toolMessage} />
    {imported && <details className="p-2">
      <summary className="min-h-11 cursor-pointer py-2 font-semibold">حقول المحرّر ({fieldKeys.size} من 16)</summary>
      <p className="mb-2 text-sm text-slate-700">{texts.length
        ? 'اختر نصًا لتعديل اسمه أو تحويله إلى حقل يملؤه المحرّر. يمكنك جعله اختياريًا من قيود الحقل.'
        : 'أضف طبقة نص لتحديد حقل يملؤه المحرّر في الخبر.'}</p>
      {texts.length > 0 && <div className="grid max-h-44 min-w-0 gap-1 overflow-y-auto">
        {texts.map(item => <button type="button" key={item.id} aria-pressed={id === item.id}
          className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-lg px-2 text-start hover:bg-slate-50 aria-pressed:bg-blue-50 aria-pressed:text-blue-900"
          onClick={() => selectText(item)}>
          <bdi className="min-w-0 truncate font-semibold">{item.value || 'نص بلا اسم'}</bdi>
          <span className="shrink-0 text-xs">{!item.field ? 'نص ثابت' : item.fieldRequired === false ? 'حقل اختياري' : 'حقل مطلوب'}</span>
        </button>)}
      </div>}
    </details>}
      </section>
      <div className="studio-center" tabIndex={-1}>
        <div role="group" aria-label="أدوات اللوحة" className="studio-canvas-tools">
          <button type="button" className={action} aria-label="خلفية البروفة" title="خلفية البروفة فقط" aria-pressed={backdrop} onClick={() => setBackdrop(!backdrop)}><Mountain size={16}/></button>
          <button type="button" className={action + ' ms-auto aria-pressed:bg-blue-100 aria-pressed:text-blue-900'} aria-pressed={safeArea} title="إظهار المساحة الآمنة" onClick={() => setSafeArea(!safeArea)}><Scan size={16}/>المساحة الآمنة</button>
          <button type="button" className={action + ' aria-pressed:bg-blue-100 aria-pressed:text-blue-900'} aria-pressed={snap} title="محاذاة مع الشبكة" onClick={() => setSnap(!snap)}><Grid2X2 size={16}/>الشبكة</button>
          <button type="button" className={action} aria-pressed={simulate} title="اعرض الحركة عند موضع المؤشر دون تحرير اللوحة"
            onClick={() => setSimulate(!simulate)}>محاكاة الحركة</button>
          <bdi dir="ltr">{width} × {height}</bdi>
          {onExpand && <button type="button" className={action} onClick={onExpand} title={expanded ? 'العودة إلى مساحة العمل' : 'ملء شاشة التصميم'}
            aria-label={expanded ? 'العودة إلى مساحة العمل' : 'ملء شاشة التصميم'}>{expanded ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button>}
        </div>
        <div className="studio-canvas" data-backdrop={backdrop}>
        <GraphicsCanvas backdrop={backdrop} hiddenLayers={hidden} guides={tools.settings} moving={selection}
          values={Object.entries(examples).map(([key, text]) => ({ key, text }))}
          animate={simulate || (playing && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)} showSafeArea={safeArea} snapToGrid={snap} onResize={(target, box) => update(box, target)} document={doc} timeMs={Math.min(time, duration - 1)} selected={id} onMove={(target, x, y) => {
          setId(target);
          const original = doc.layers.find(l => l.id === target);
          if (original?.x !== x || original?.y !== y) {
            const moved = moveSelection(doc, target, selection, x, y);
            if (moved !== doc) onChange(moved);
          }
        }} />
        </div>
        <GraphicsTimeline onPlaying={setPlaying} doc={doc} time={time} selectedId={id} busy={busy} onChange={onChange} onTime={setTime} onSelect={setId}
          fps={tools.settings.fps} onFps={fps => tools.change({ fps })} onStep={() => setSimulate(true)} />
      </div>
      <section className="studio-properties" tabIndex={-1} aria-label="خصائص الطبقة">
        <h3><SlidersHorizontal size={16} aria-hidden="true" />{layer?.kind === 'text' ? 'خصائص النص' : 'خصائص الطبقة'}</h3>
        {layer?.locked ? <p className="p-3">الطبقة مقفلة. افتح القفل من قائمة الطبقات للتعديل.</p> : layer && layer.kind !== 'image' ? <div className="studio-inspector">
        <div data-madar-tabs role="group" aria-label="أقسام الخصائص" className="studio-prop-tabs">
          {(['design', 'fields', 'motion'] as const).map(key => {
            const active = panel === 'fields' && layer.kind !== 'text' ? 'design' : panel;
            return <button key={key} type="button" disabled={key === 'fields' && layer.kind !== 'text'}
              aria-pressed={key === active} onClick={() => setPanel(key)}>
              {{ design: 'التصميم', fields: 'الحقول', motion: 'الحركة' }[key]}</button>;
          })}
        </div>
        {hidden.has(layer.id) && <p>هذه الطبقة مخفية في البروفة فقط.</p>}
        {source && <>
          <p>استعد العنصر الأصلي لتعديل محتواه مع الاحتفاظ بموضع الخامة وحركتها.</p>
          <button type="button" className={action} onClick={() => changeTexture()}>استعادة الأصل وإزالة الخامة</button>
        </>}
        {layer.kind === 'text' && panel === 'fields' && <>
          <label className="block">نمط النص<select className={control} value={layer.textMode ?? ''} onChange={e => {
            const textMode = (e.target.value || undefined) as GraphicTextMode | undefined;
            update({ textMode, textMs: undefined });
          }}>
            <option value="">نص عادي</option>
            <option value="words">كشف كلمة تلو الأخرى</option>
            <option value="ticker">شريط نصي متحرّك</option>
            <option value="clockLocal" disabled={!!layer.field}>ساعة الجهاز</option>
            <option value="clockUtc" disabled={!!layer.field}>ساعة UTC</option>
          </select></label>
          {layer.field && <p>لإضافة ساعة استخدم طبقة نص غير مرتبطة بحقل.</p>}
          {clock ? <p>تتبع الساعة وقت جهاز العرض. اختر UTC لعرض الوقت العالمي في جميع الأجهزة.</p> : <>
          {movingText && <>
            <label>{layer.textMode === 'words' ? 'مدّة كشف الكلمات' : 'مدّة دورة الشريط'} (مللي ثانية)
              <input className={control} type="number" min={160} max={120000} value={layer.textMs ?? ''}
                placeholder={layer.textMode === 'ticker' ? 'مدّة الطبقة' : '1500'}
                onChange={e => update({ textMs: e.target.value ? Number(e.target.value) : undefined })}/>
            </label>
            <p>شغّل محاكاة الحركة لمراجعة النص. {layer.textMode === 'ticker' && 'يتحرك الشريط العربي نحو اليمين، ويمكنك تبديل الاتجاه من التصميم.'}</p>
            {!!layer.textMs && layer.textMs > layer.endMs - layer.startMs && <p role="alert">ستنتهي الطبقة قبل اكتمال حركة النص.</p>}
          </>}
          <label className="block">{layer.field ? 'اسم الحقل' : 'نص الطبقة'}
            <input ref={textInput} className={control} value={layer.fieldLabel ?? layer.value} maxLength={layer.field ? 80 : 240} onChange={e => {
              const value = e.target.value;
              if (layer.fieldLabel !== undefined) changeField({ fieldLabel: value });
              else if (sharedField) changeField({ value });
              else update({ value });
            }} />
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={!!layer.field} disabled={!layer.field && (fieldLimit || layer.value.length > 80)} onChange={e => update({
              field: e.target.checked ? 'f' + crypto.randomUUID().replace(/-/g, '').slice(-30) : undefined,
              fieldLabel: undefined, fieldMin: undefined, fieldMax: undefined, fieldRequired: undefined,
            })} />حقل يملؤه المحرّر
          </label>
          {sharedField && <p>هذا الحقل مشترك. يتغيّر اسمه ومحتواه في جميع الطبقات المرتبطة به.</p>}
          {fieldLimit && <p>بلغت الحد الأقصى للحقول. حوّل حقلًا إلى نص ثابت قبل إضافة حقل جديد.</p>}
          {!layer.field && layer.value.length > 80 && <p>اختصر النص إلى 80 حرفًا أو أقل لتحويله إلى اسم حقل.</p>}
          {layer.field && <label className="block">نص المعاينة
            <input className={control} value={examples[layer.field] ?? ''} placeholder={layer.value} maxLength={240}
              onChange={event => setExamples({ ...examples, [layer.field!]: event.target.value })} />
          </label>}
          {layer.field && <details>
            <summary>قيود الحقل وربطه</summary>
            <label className="flex items-center gap-2"><input type="checkbox" checked={layer.fieldRequired ?? true}
              onChange={e => changeField({ fieldRequired: e.target.checked })} />حقل مطلوب</label>
            <label>النص البديل عند غياب القيمة<input className={control} maxLength={240} value={layer.fieldLabel !== undefined ? layer.value : ''}
              placeholder={layer.value} onChange={e => changeField({ fieldLabel: e.target.value ? layer.fieldLabel ?? layer.value : undefined,
                value: e.target.value || layer.fieldLabel || layer.value })}/></label>
            <div className="grid grid-cols-2 gap-1">{(['fieldMin', 'fieldMax'] as const).map(key =>
              <label key={key}>{key === 'fieldMin' ? 'أقل عدد أحرف' : 'أقصى عدد أحرف'}
                <input type="number" className={control} min={key === 'fieldMin' ? 0 : 1} max={240}
                  value={layer[key] ?? (key === 'fieldMin' ? 1 : 240)} onChange={e => changeField({ [key]: Number(e.target.value) })} />
              </label>)}</div>
            {fieldKeys.size > 1 && <label>ربط بحقل آخر<select className={control} value={layer.field} onChange={event => {
              const source = texts.find(text => text.field === event.target.value);
              if (source) update({ field: source.field, value: source.value, fieldLabel: source.fieldLabel,
                fieldMin: source.fieldMin, fieldMax: source.fieldMax, fieldRequired: source.fieldRequired });
            }}>{Array.from(fieldKeys).map(key => <option key={key} value={key}>{texts.find(t => t.field === key)?.fieldLabel ?? texts.find(t => t.field === key)?.value}</option>)}</select></label>}
          </details>}
          <p>{layer.field ? 'يملأ المحرّر هذا الحقل في المادة. يبقى نص المعاينة محليًا.' : 'تُستخدم القيمة نفسها في جميع استخدامات القالب.'}</p>
          </>}
        </>}
        {panel === 'motion' ? <div className="grid grid-cols-2 gap-2">
          <label>حركة الدخول<select className={control} value={layer.entrance ?? ''} onChange={e => update({
            entrance: (e.target.value || undefined) as GraphicEntrance | undefined,
            entranceMs: e.target.value ? layer.entranceMs ?? 320 : undefined,
          })}>
            <option value="">دون حركة</option><option value="fade">تلاشي تدريجي</option>
            <option value="slideRight">من اليمين</option><option value="slideUp">من الأسفل</option>
            <option value="reveal">كشف تدريجي</option>
          </select></label>
          {layer.entrance && <label>المدة (مللي ثانية)<input className={control} type="number" min={80} max={3000}
            value={layer.entranceMs ?? 320} onChange={e => update({ entranceMs: Number(e.target.value) })}/></label>}
          <label>حركة الخروج<select className={control} value={layer.exit ?? ''} onChange={e => update({
            exit: (e.target.value || undefined) as GraphicEntrance | undefined, exitMs: e.target.value ? layer.exitMs ?? 320 : undefined })}>
            <option value="">دون حركة</option><option value="fade">تلاشي تدريجي</option><option value="slideRight">إلى اليمين</option>
            <option value="slideUp">إلى الأعلى</option><option value="reveal">إغلاق تدريجي</option>
          </select></label>
          {layer.exit && <label>مدة الخروج (مللي ثانية)<input className={control} type="number" min={80} max={3000}
            value={layer.exitMs ?? 320} onChange={e => update({ exitMs: Number(e.target.value) })}/></label>}
          <label>تسارع الحركة<select className={control} value={layer.easing ?? 'easeOut'}
            onChange={e => update({ easing: e.target.value as Layer['easing'] })}>
            <option value="easeOut">تباطؤ</option><option value="linear">ثابت</option><option value="smooth">سلس</option>
          </select></label>
          <p>الثبات {Math.max(0, layer.endMs - layer.startMs - (layer.entranceMs ?? 0) - (layer.exitMs ?? 0))} مللي ثانية</p>
          <GraphicsKeyframes layer={layer} update={update} time={time} width={width} height={height} />
          {number('ظهور (مللي ثانية)', 'startMs', 0, layer.endMs - 1)}{number('اختفاء (مللي ثانية)', 'endMs', layer.startMs + 1, 86400000)}
        </div> : (panel === 'design' || layer.kind !== 'text') && <div className="grid grid-cols-2 gap-2">
          {layer.kind === 'text' && <>
            <label>المحاذاة<select className={control} value={layer.alignment} onChange={e => update({ alignment: e.target.value as 'left' | 'right' | 'center' })}>
              <option value="right">يمين</option><option value="center">وسط</option><option value="left">يسار</option>
            </select></label>
            <label>الاتجاه<select className={control} value={layer.direction} onChange={e => update({ direction: e.target.value as 'rtl' | 'ltr' })}>
              <option value="rtl">من اليمين</option><option value="ltr">من اليسار</option>
            </select></label>
          </>}
          {layer.kind !== 'logo' && <label>اللون<input type="color" className={control} value={layer.color} onChange={e => update({ color: e.target.value })} /></label>}
          {layer.kind === 'text' && number('حجم الخط', 'fontSize', 8, 240)}
          {layer.kind === 'text' && <label className="col-span-2 flex items-center gap-1">
            <input type="checkbox" checked={!!layer.autoFit} onChange={e => update({ autoFit: e.target.checked || undefined })} />
            {layer.textMode === 'ticker' ? 'تصغير الخط ليلائم ارتفاع الشريط' : 'تصغير الخط تلقائيًا ليلائم المساحة'}
          </label>}
          <label>الدوران °<input className={control} type="number" min={-720} max={720} value={layer.rotation ?? 0}
            onChange={e => update({ rotation: Number(e.target.value) || undefined })} /></label>
          <label>مقياس الطبقة ٪<input className={control} type="number" min={1} max={400} value={layer.scale ?? 100}
            onChange={e => update({ scale: Number(e.target.value) })} /></label>
          <label>العتامة %<input className={control} type="number" min={0} max={100} value={layer.opacity ?? 100}
            onChange={e => update({ opacity: Number(e.target.value) })} /></label>
          {number('من اليسار', 'x', 0, width - layer.width)}{number('من الأعلى', 'y', 0, height - layer.height)}
          {number('العرض', 'width', 1, width - layer.x)}{number('الارتفاع', 'height', 1, height - layer.y)}
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-1">
          <strong>ترتيب الطبقة</strong>
          <div className="flex gap-1">
            <button className={action} type="button" title="تقديم الطبقة" aria-label="تقديم الطبقة" disabled={index + 1 === doc.layers.length} onClick={() => reorder(1)}><ArrowUp size={16} /></button>
            <button className={action} type="button" title="تأخير الطبقة" aria-label="تأخير الطبقة" disabled={!index} onClick={() => reorder(-1)}><ArrowDown size={16} /></button>
            <button className={action} type="button" title="حذف الطبقة" aria-label="حذف الطبقة" onClick={() => {
              const layers = doc.layers.filter(item => item.id !== id);
              onChange({ ...doc, layers }); setId(layers.at(-1)?.id);
            }}><Trash2 size={16} className="text-rose-700" /></button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" className={action} disabled={doc.layers.length >= 48 || (layer.kind === 'text' && !!layer.field && fieldLimit)} onClick={() => {
            const clone = { ...layer, id: 'l' + crypto.randomUUID(), x: Math.min(width - layer.width, layer.x + 20), y: Math.min(height - layer.height, layer.y + 20) };
            if (clone.kind === 'text' && clone.field) clone.field = 'f' + clone.id.replace(/-/g, '').slice(-30);
            onChange({ ...doc, layers: [...doc.layers.slice(0, index + 1), clone, ...doc.layers.slice(index + 1)] });
            setId(clone.id);
            setTime(clone.startMs);
          }}><CopyPlus size={16}/>تكرار الطبقة</button>
          <button type="button" className={action} title="توسيط أفقي" aria-label="توسيط أفقي" onClick={() => update({ x: Math.round((width - layer.width) / 2) })}><AlignCenterHorizontal size={16}/></button>
          <button type="button" className={action} title="توسيط عمودي" aria-label="توسيط عمودي" onClick={() => update({ y: Math.round((height - layer.height) / 2) })}><AlignCenterVertical size={16}/></button>
        </div>
        </div> : <p className="p-3">اختر طبقة لتعديل خصائصها.</p>}
      </section>
    </div>
    <footer className="studio-foot"><span role="status">{previewStatus}</span><span>البروفة محلية · الخلفية وحالة الرؤية لا تُحفظان</span></footer>
  </fieldset>;
}
