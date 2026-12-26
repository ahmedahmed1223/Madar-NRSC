import { useEffect, useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import type { GraphicEntrance } from '../../shared/ografTemplateDocument';
import { ArrowDown, ArrowUp, Grid2X2, Scan, Undo2, Redo2, CopyPlus, AlignCenterHorizontal, AlignCenterVertical, Copy, Save, Square, Trash2, Type } from 'lucide-react';
import { ografCanvasSizes, type OgrafTemplateDocument, type OgrafTemplateLayer } from '../../shared/ografTemplateDocument';
import { GraphicsTimeline } from './GraphicsTimeline';
import { GraphicsCanvas } from './GraphicsCanvas';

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
    return { ...layer, x, y,
      width: Math.max(1, Math.min(target.width - x, scale(layer.width, 'width'))),
      height: Math.max(1, Math.min(target.height - y, scale(layer.height, 'height'))),
      ...(layer.kind === 'text' ? { fontSize: Math.max(8, Math.min(240, scale(layer.fontSize, 'width'))) } : {}),
    };
  }) };
}

export function GraphicsTemplateEditor({ doc, onChange: publish, onSave, busy, dirty }: {
  doc: Doc; onChange: (doc: Doc) => void; onSave: (copy?: boolean) => void; busy: boolean; dirty: boolean;
}) {
  const [id, setId] = useState(doc.layers.at(-1)?.id);
  const [time, setTime] = useState(doc.layers.at(-1)?.startMs ?? 0);
  const [safeArea, setSafeArea] = useState(true);
  const [snap, setSnap] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [reading, setReading] = useState(false);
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
  const { width, height } = ografCanvasSizes[doc.aspectRatio];
  const update = (patch: Partial<Layer>, target = id) => {
    const layers = doc.layers.map(l => l.id === target ? { ...l, ...patch } as Layer : l);
    onChange({ ...doc, layers });
  };
  const add = (kind: 'text' | 'shape') => {
    const base = { id: 'l' + crypto.randomUUID(), x: 80, y: Math.round(height / 2), width: width - 160, height: 150,
      startMs: 0, endMs: Math.max(10000, ...doc.layers.map(l => l.endMs)) };
    const fresh: Layer = kind === 'shape' ? { ...base, kind, color: '#0e7490' }
      : { ...base, kind, value: 'نص جديد', fontSize: 60, color: '#ffffff', alignment: 'right', direction: 'rtl' };
    onChange({ ...doc, layers: [...doc.layers, fresh] });
    setId(fresh.id);
    setTime(0);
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
  const selectText = (item: typeof texts[number]) => {
    setId(item.id);
    setTime(item.startMs);
    requestAnimationFrame(() => textInput.current?.focus());
  };
  return <fieldset
    onPointerDownCapture={() => { interaction.current = true; grouped.current = false; }}
    onPointerUpCapture={stopGrouping} onPointerCancel={stopGrouping} onBlurCapture={stopGrouping}
    onKeyDown={e => {
      if (busy || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); restore(e.shiftKey); }
    }}
    className="min-w-0 space-y-3 border-t border-slate-200 pt-3 text-sm" disabled={busy || reading}>
    <legend className="sr-only">تحرير القالب</legend>
    <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 grow basis-48">اسم القالب
        <input className={control} value={doc.name} maxLength={100} onChange={e => onChange({ ...doc, name: e.target.value })} />
      </label>
      <label>اللوحة<select className={control} value={doc.aspectRatio}
        onChange={e => onChange(fitDocument(doc, e.target.value as Doc['aspectRatio']))}>
        <option value="16:9">أفقي 16:9</option><option value="9:16">عمودي 9:16</option>
      </select></label>
      <button type="button" className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue-700 px-3 font-bold text-white disabled:opacity-50"
        disabled={!dirty} onClick={() => onSave()}><Save size={16} />حفظ المسودة</button>
      <button type="button" className={action} onClick={() => onSave(true)}><Copy size={16} />حفظ كنسخة</button>
    </div>
    {imported && <details open className="border-y border-slate-200 py-1">
      <summary className="min-h-11 cursor-pointer py-2 font-semibold">حقول المحرّر ({fieldKeys.size} من 16)</summary>
      <p className="mb-2 text-sm text-slate-700">{texts.length
        ? 'اختر نصًا لتعديل اسمه أو تحويله إلى حقل مطلوب يملؤه المحرّر في الخبر. تبقى النصوص الثابتة كما صمّمتها.'
        : 'أضف طبقة نص لتحديد حقل يملؤه المحرّر في الخبر.'}</p>
      {texts.length > 0 && <div className="grid max-h-44 min-w-0 gap-1 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
        {texts.map(item => <button type="button" key={item.id} aria-pressed={id === item.id}
          className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-lg px-2 text-start hover:bg-slate-50 aria-pressed:bg-blue-50 aria-pressed:text-blue-900"
          onClick={() => selectText(item)}>
          <bdi className="min-w-0 truncate font-semibold">{item.value || 'نص بلا اسم'}</bdi>
          <span className="shrink-0 text-xs">{item.field ? 'حقل مطلوب' : 'نص ثابت'}</span>
        </button>)}
      </div>}
    </details>}
    <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="min-w-0 space-y-2">
        <div role="group" aria-label="أدوات اللوحة" className="flex flex-wrap items-center gap-1">
          <button type="button" className={action} title="تراجع" aria-label="تراجع" disabled={!past.current.length} onClick={() => restore(false)}><Undo2 size={16}/></button>
          <button type="button" className={action} title="إعادة" aria-label="إعادة" disabled={!future.current.length} onClick={() => restore(true)}><Redo2 size={16}/></button>
          <button className={action} type="button" disabled={doc.layers.length >= 48} onClick={() => add('text')}><Type size={16} />إضافة نص</button>
          <button className={action} type="button" disabled={doc.layers.length >= 48} onClick={() => add('shape')}><Square size={16} />إضافة مستطيل</button>
          <input type="file" hidden ref={picker} accept="image/png,image/jpeg,image/webp" onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void addLogo(file);
          }} />
          <button type="button" className={action} disabled={doc.layers.length >= 48} onClick={() => picker.current?.click()}>
            <ImagePlus size={16}/>{reading ? 'تجهيز الشعار…' : 'إضافة شعار'}
          </button>
          <button type="button" className={action + ' ms-auto aria-pressed:bg-blue-100 aria-pressed:text-blue-900'} aria-pressed={safeArea} title="إظهار المساحة الآمنة" onClick={() => setSafeArea(!safeArea)}><Scan size={16}/>المساحة الآمنة</button>
          <button type="button" className={action + ' aria-pressed:bg-blue-100 aria-pressed:text-blue-900'} aria-pressed={snap} title="محاذاة مع الشبكة" onClick={() => setSnap(!snap)}><Grid2X2 size={16}/>الشبكة</button>
        </div>
        {imageError && <p role="alert" className="text-rose-700 dark:text-rose-300">{imageError}</p>}
        <GraphicsCanvas animate={playing && !window.matchMedia('(prefers-reduced-motion: reduce)').matches} showSafeArea={safeArea} snapToGrid={snap} onResize={(target, box) => update(box, target)} document={doc} timeMs={Math.min(time, duration - 1)} selected={id} onMove={(target, x, y) => {
          setId(target);
          const original = doc.layers.find(l => l.id === target);
          if (original?.x !== x || original?.y !== y) update({ x, y }, target);
        }} />
        <GraphicsTimeline onPlaying={setPlaying} doc={doc} time={time} selectedId={id} busy={busy} onChange={onChange} onTime={setTime} onSelect={setId} />
      </div>
      {layer && layer.kind !== 'image' && <div className="min-w-0 space-y-2 rounded-lg bg-slate-50 p-2">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <strong>خصائص الطبقة</strong>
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
        {layer.kind === 'text' && <>
          <label className="block">{layer.field ? 'اسم الحقل' : 'نص الطبقة'}
            <input ref={textInput} className={control} value={layer.value} maxLength={layer.field ? 80 : 240} onChange={e => {
              const value = e.target.value;
              if (sharedField) onChange({ ...doc, layers: doc.layers.map(item =>
                item.kind === 'text' && item.field === layer.field ? { ...item, value } : item) });
              else update({ value });
            }} />
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={!!layer.field} disabled={!layer.field && (fieldLimit || layer.value.length > 80)} onChange={e => update({
              field: e.target.checked ? 'f' + crypto.randomUUID().replace(/-/g, '').slice(-30) : undefined,
            })} />حقل يملؤه المحرّر
          </label>
          {sharedField && <p className="text-xs text-slate-700">هذا الحقل مشترك. يتغيّر اسمه ومحتواه في جميع الطبقات المرتبطة به.</p>}
          {fieldLimit && <p className="text-xs text-slate-700">بلغت الحد الأقصى للحقول. حوّل حقلًا إلى نص ثابت قبل إضافة حقل جديد.</p>}
          {!layer.field && layer.value.length > 80 && <p className="text-xs text-slate-700">اختصر النص إلى 80 حرفًا أو أقل لتحويله إلى اسم حقل.</p>}
          <div className="grid grid-cols-2 gap-2">
            <label>المحاذاة<select className={control} value={layer.alignment} onChange={e => update({ alignment: e.target.value as 'left' | 'right' | 'center' })}>
              <option value="right">يمين</option><option value="center">وسط</option><option value="left">يسار</option>
            </select></label>
            <label>الاتجاه<select className={control} value={layer.direction} onChange={e => update({ direction: e.target.value as 'rtl' | 'ltr' })}>
              <option value="rtl">من اليمين</option><option value="ltr">من اليسار</option>
            </select></label>
          </div>
        </>}
        <div className="grid grid-cols-2 gap-2">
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
          {layer.kind !== 'logo' && <label>اللون<input type="color" className={control} value={layer.color} onChange={e => update({ color: e.target.value })} /></label>}
          {layer.kind === 'text' && number('حجم الخط', 'fontSize', 8, 240)}
          {number('من اليسار', 'x', 0, width - layer.width)}{number('من الأعلى', 'y', 0, height - layer.height)}
          {number('العرض', 'width', 1, width - layer.x)}{number('الارتفاع', 'height', 1, height - layer.y)}
          {number('ظهور (مللي ثانية)', 'startMs', 0, layer.endMs - 1)}{number('اختفاء (مللي ثانية)', 'endMs', layer.startMs + 1, 86400000)}
        </div>
      </div>}
    </div>
  </fieldset>;
}
