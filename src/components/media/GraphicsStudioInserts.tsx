import { useState } from 'react';
import { GraphicsStudioShapes } from './GraphicsStudioShapes';
import type { OgrafTemplateDocument as Doc, OgrafTemplateLayer as Layer } from '../../shared/ografTemplateDocument';
import { applyMotion, arrangeLayers, dataGraphic, motionStyles, type Arrangement } from './graphicsStudioTools';

const arrangements = { right: 'يمين', left: 'يسار', top: 'أعلى', bottom: 'أسفل', across: 'توزيع أفقي', down: 'توزيع عمودي' };
const palettes = { بحري: ['#007c86','#ffffff'], ليلي: ['#13283e','#f6ca56'], عاجل: ['#b91c1c','#ffffff'] };

export function GraphicsStudioTools({ doc, selection, active, onChange, select, sizes, setSizes }: {
  doc: Doc; selection: Set<string>; active?: string; onChange: (doc: Doc) => void; select: (items: Layer[]) => void;
  sizes: number[]; setSizes: (sizes: number[]) => void;
}) {
  const [mode, setMode] = useState<'chart' | 'counter' | 'table'>('chart');
  const [table, setTable] = useState('');
  const [series, setSeries] = useState('');
  const [count, setCount] = useState('');
  const [accent, setAccent] = useState('#007c86');
  const [ink, setInk] = useState('#ffffff');
  const [error, setError] = useState('');
  const targets = selection.size ? selection : new Set(active ? [active] : []);
  const chosen = doc.layers.filter(l => targets.has(l.id));
  const locked = chosen.some(l => l.locked);
  const patch = (change: (layer: Layer) => Layer) => onChange({ ...doc,
    layers: doc.layers.map(layer => targets.has(layer.id) && !layer.locked ? change(layer) : layer) });
  const run = (operation: () => void) => {
    setError('');
    try { operation(); } catch (e) { setError(e instanceof Error ? e.message : 'تعذّر تنفيذ الإجراء.'); }
  };
  const append = (items: Layer[]) => {
    if (items.length + doc.layers.length > 48) throw new Error('يتجاوز المجموع حد ٤٨ طبقة. احذف بعض الطبقات أولًا.');
    onChange({ ...doc, layers: [...doc.layers, ...items] });
    select(items);
  };
  return <div className="studio-inserts">
    {selection.size > 0 && <div className="studio-selection">
      <button type="button" onClick={() => select([])}>إلغاء التحديد ({selection.size})</button>
      <button type="button" disabled={locked || chosen.length < 2} onClick={() => {
        const group = 'g' + crypto.randomUUID();
        patch(layer => ({ ...layer, group }));
      }}>تجميع</button>
      <button type="button" disabled={locked || !chosen.some(l => l.group)} onClick={() => patch(l => ({ ...l, group: undefined }))}>فك التجميع</button>
      <button type="button" disabled={locked} onClick={() => run(() => {
        const group = 'g' + crypto.randomUUID();
        append(chosen.map(layer => ({ ...layer, id: 'l' + crypto.randomUUID(), group: chosen.length > 1 ? group : undefined })));
      })}>نسخ التحديد</button>
      <select aria-label="محاذاة التحديد" value="" disabled={locked || chosen.length < 2} onChange={event => {
        const result = arrangeLayers(doc, targets, event.target.value as Arrangement);
        if (result === doc) setError('المساحة غير كافية للتوزيع دون تداخل.');
        else { setError(''); onChange(result); }
      }}>
        <option value="" disabled>محاذاة وتوزيع</option>
        {Object.entries(arrangements).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </select>
    </div>}
    <details>
      <summary>مخطط أو عدّاد أو جدول</summary>
      <select aria-label="نوع عنصر البيانات" value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
        <option value="chart">مخطط أعمدة أفقي</option><option value="counter">عدّاد تصاعدي</option>
        <option value="table">جدول بيانات</option>
      </select>
      {mode === 'chart' ? <label>اسم وقيمة لكل سطر<textarea rows={4} value={series} maxLength={540}
        placeholder={'شمال، ١٢\nجنوب، ٢٤'} onChange={e => setSeries(e.target.value)} /></label>
        : mode === 'table' ? <label>صفوف الجدول<textarea rows={5} value={table} maxLength={3320}
          placeholder={'المنطقة | النتيجة\nالشمال | ٤٢'} onChange={e => setTable(e.target.value)} />
          الصق الخلايا من جدول أو افصلها بعلامة | أو فاصلة. الصف الأول للعناوين.</label>
        : <label>قيمة العدّاد<input type="text" inputMode="numeric" value={count} maxLength={9} onChange={e => setCount(e.target.value)} /></label>}
      <label>اللون<input type="color" value={accent} onChange={e => setAccent(e.target.value)} /></label>
      <button type="button" onClick={() => run(() => append(dataGraphic(doc.aspectRatio, mode, mode === 'chart' ? series : mode === 'table' ? table : count, accent)))}>
        إضافة كطبقات قابلة للتحرير
      </button>
    </details>
    <details>
      <summary>هوية وحركة التحديد</summary>
      <p>{selection.size ? 'يطبّق على الطبقات المحددة' : 'يطبّق على الطبقة النشطة'}</p>
      <select aria-label="نمط الحركة" value="" disabled={locked || !chosen.length} onChange={e => {
        const style = e.target.value as keyof typeof motionStyles;
        run(() => onChange(applyMotion(doc, targets, style)));
      }}>
        <option value="" disabled>اختر حركة جاهزة</option>
        {Object.keys(motionStyles).map(key => <option key={key}>{key}</option>)}
      </select>
      <div className="flex flex-wrap gap-1">{Object.entries(palettes).map(([name, colors]) =>
        <button type="button" key={name} onClick={() => { setAccent(colors[0]); setInk(colors[1]); }}>
          <span style={{ color: colors[0] }}>●</span> {name}
        </button>)}</div>
      <label>لون الأشكال<input type="color" value={accent} onChange={e => setAccent(e.target.value)} /></label>
      <label>لون النصوص<input type="color" value={ink} onChange={e => setInk(e.target.value)} /></label>
      <button type="button" disabled={locked || !chosen.length} onClick={() => patch(l => l.kind === 'text' || l.kind === 'shape'
        ? { ...l, color: l.kind === 'text' ? ink : accent } : l)}>تطبيق الألوان</button>
    </details>
    <GraphicsStudioShapes doc={doc} selected={chosen.length === 1 ? chosen[0] : undefined} color={accent} append={append} />
    <details className="studio-panel-sizes">
      <summary>عرض اللوحات</summary>
      {sizes.map((value, i) => <label key={i}>{i ? 'الخصائص' : 'الطبقات'} {value}٪
        <input type="range" min={i ? 18 : 14} max={i ? 32 : 27} value={value}
          onChange={e => setSizes(sizes.map((v, n) => n === i ? Number(e.target.value) : v))} /></label>)}
    </details>
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function GraphicsKeyframes({ layer, update, time, width, height }: {
  layer: Layer; update: (patch: Partial<Layer>) => void; time: number; width: number; height: number;
}) {
  const frames = layer.frames ?? [];
  let scale = layer.scale ?? 100;
  let rotation = layer.rotation ?? 0;
  const at = Math.max(1, Math.min(100, Math.round((time - layer.startMs) * 100 / (layer.endMs - layer.startMs))));
  return <div className="col-span-2 space-y-2">
    <button type="button" className="w-full" disabled={frames.length >= 12 || frames.some(f => f.at === at)}
      onClick={() => update({ frames: [...frames, { at, x: layer.x, y: layer.y, opacity: layer.opacity ?? 100 }].sort((a,b) => a.at - b.at) })}>
      إضافة نقطة حركة عند {at}٪
    </button>
    {frames.map(frame => {
      scale = frame.scale ?? scale;
      rotation = frame.rotation ?? rotation;
      return <div key={frame.at} className="grid grid-cols-3 gap-1">
      <button type="button" className="col-span-3" onClick={() => update({ frames: frames.length === 1 ? undefined : frames.filter(f => f !== frame) })}>
        حذف النقطة {frame.at}٪
      </button>
      {(['x', 'y', 'opacity'] as const).map(key => <label key={key}>{{ x: 'أفقي', y: 'رأسي', opacity: 'عتامة' }[key]}
        <input type="number" className="w-full min-w-0" min={0} max={key === 'x' ? width - layer.width : key === 'y' ? height - layer.height : 100}
          value={frame[key]} onChange={e => update({ frames: frames.map(f => f === frame ? { ...f, [key]: Number(e.target.value) } : f) })}/>
      </label>)}
      {(['rotation', 'scale'] as const).map(key => <label key={key} className={key === 'rotation' ? 'col-span-2' : ''}>
        {key === 'rotation' ? 'دوران النقطة °' : 'حجم ٪'}
        <input type="number" className="w-full min-w-0" min={key === 'rotation' ? -720 : 1} max={key === 'rotation' ? 720 : 400}
          value={key === 'rotation' ? rotation : scale}
          onChange={e => update({ frames: frames.map(f => f === frame ? { ...f, [key]: Number(e.target.value) } : f) })}/>
      </label>)}
    </div>;
    })}
  </div>;
}
