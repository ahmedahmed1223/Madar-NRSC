import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { ografCanvasSizes, type OgrafTemplateDocument, type OgrafTemplateLayer } from '../../shared/ografTemplateDocument';
import { graphicPose } from '../../shared/ografMotion';

type Box = Pick<OgrafTemplateLayer, 'x' | 'y' | 'width' | 'height'>;
type Size = Pick<Box, 'width' | 'height'>;
const grid = 20;
const handles = {
  nw: 'أعلى اليسار', n: 'الأعلى', ne: 'أعلى اليمين', e: 'اليمين',
  se: 'أسفل اليمين', s: 'الأسفل', sw: 'أسفل اليسار', w: 'اليسار',
};
type Handle = keyof typeof handles;
type Action = Handle | 'move';

/** Input deltas are in full-resolution pixels, relative to the start of the gesture.
 * Clamp after snapping so even off-grid boundaries can be reached exactly. */
export function transformGraphic(box: Box, canvas: Size, action: Action, dx: number, dy: number, snap = false): Box | null {
  const { x, y, width, height } = box;
  const right = x + width;
  const bottom = y + height;
  if (![x, y, width, height].every(Number.isSafeInteger) || ![dx, dy].every(Number.isFinite) ||
      x < 0 || y < 0 || width < 1 || height < 1 || right > canvas.width || bottom > canvas.height) return null;

  const edge = (start: number, delta: number, min: number, max: number) => {
    if (Math.round(delta) === 0) return start;
    const step = snap ? grid : 1;
    return Math.min(max, Math.max(min, Math.round((start + delta) / step) * step));
  };
  if (action === 'move') return {
    x: edge(x, dx, 0, canvas.width - width), y: edge(y, dy, 0, canvas.height - height), width, height,
  };
  const left = action.includes('w') ? edge(x, dx, 0, right - 1) : x;
  const top = action.includes('n') ? edge(y, dy, 0, bottom - 1) : y;
  return {
    x: left, y: top,
    width: (action.includes('e') ? edge(right, dx, x + 1, canvas.width) : right) - left,
    height: (action.includes('s') ? edge(bottom, dy, y + 1, canvas.height) : bottom) - top,
  };
}

type Props = {
  backdrop?: boolean;
  hiddenLayers?: ReadonlySet<string>;
  document: OgrafTemplateDocument;
  timeMs?: number;
  values?: readonly { key: string; text: string }[];
  selected?: string;
  onMove?: (id: string, x: number, y: number) => void;
  onResize?: (id: string, box: Box) => void;
  showSafeArea?: boolean;
  snapToGrid?: boolean;
  animate?: boolean;
  transparent?: boolean;
};

export function GraphicsCanvas({ document, timeMs, values, selected, onMove, onResize, showSafeArea, snapToGrid, animate, transparent, backdrop, hiddenLayers }: Props) {
  const size = ografCanvasSizes[document.aspectRatio];
  const { width, height } = size;
  const drag = useRef<{ pointer: number; x: number; y: number; start: OgrafTemplateLayer; action: Action; size: Size } | null>(null);
  const time = timeMs ?? Math.min(...document.layers.map(layer => layer.startMs));
  const frame = !animate && onMove && onResize && document.layers.find(l => l.id === selected && !l.locked && !hiddenLayers?.has(l.id) && l.kind !== 'image' &&
    l.startMs <= time && time < l.endMs && transformGraphic(l, size, 'move', 0, 0));
  const apply = (layer: OgrafTemplateLayer, action: Action, next: Box | null) => {
    if (!next || (layer.x === next.x && layer.y === next.y && layer.width === next.width && layer.height === next.height)) return;
    if (action === 'move') onMove?.(layer.id, next.x, next.y);
    else onResize?.(layer.id, next);
  };
  const gesture = (layer: OgrafTemplateLayer, action: Action) => ({
    onPointerDown(e: PointerEvent<HTMLButtonElement>) {
      if (e.button !== 0 || !e.isPrimary) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, start: layer, action, size };
      if (action === 'move') onMove?.(layer.id, layer.x, layer.y);
    },
    onPointerMove(e: PointerEvent<HTMLButtonElement>) {
      const anchor = drag.current;
      if (!anchor || e.pointerId !== anchor.pointer || layer.id !== anchor.start.id ||
          action !== anchor.action || anchor.size !== size) return;
      const rect = e.currentTarget.parentElement!.getBoundingClientRect();
      apply(layer, action, transformGraphic(anchor.start, size, action,
        (e.clientX - anchor.x) * width / rect.width, (e.clientY - anchor.y) * height / rect.height,
        snapToGrid && !e.altKey));
    },
    onLostPointerCapture(e: PointerEvent<HTMLButtonElement>) {
      if (e.pointerId === drag.current?.pointer) drag.current = null;
    },
    onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (!dx && !dy) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 10 : 1;
      apply(layer, action, transformGraphic(layer, size, action, dx * step, dy * step));
    },
  });
  return <div className={'relative mx-auto overflow-hidden rounded-lg' + (transparent ? '' : ' bg-slate-900')} dir="ltr"
    aria-label={'معاينة ' + document.name} role={onMove ? 'group' : 'img'}
    style={{ containerType: 'inline-size', width: '100%', maxWidth: 'calc(' + (width / height) + ' * var(--studio-stage-limit, 52vh))', aspectRatio: width + ' / ' + height }}>
    {backdrop && <span aria-hidden="true" className="studio-rehearsal">بروفة</span>}
    {document.layers.map((layer, index) => {
      if (hiddenLayers?.has(layer.id) || layer.startMs > time || layer.endMs <= time || layer.kind === 'image' ||
          ![layer.x, layer.y, layer.width, layer.height, layer.startMs, layer.endMs].every(Number.isFinite)) return null;
      const pose = animate ? graphicPose(layer, time) : { x: layer.x, y: layer.y, opacity: (layer.opacity ?? 100) / 100, clip: 0 };
      const style: CSSProperties = {
        opacity: pose.opacity, clipPath: pose.clip ? 'inset(0 0 0 ' + pose.clip * 100 + '%)' : undefined,
        position: 'absolute', left: pose.x / width * 100 + '%', top: pose.y / height * 100 + '%',
        width: layer.width / width * 100 + '%', height: layer.height / height * 100 + '%',
        display: 'grid', alignItems: 'center', overflow: 'hidden', whiteSpace: 'nowrap', padding: 0, border: 0,
        outline: !animate && layer.id === selected && !frame ? '2px dashed #fbbf24' : undefined, outlineOffset: -2,
        ...(onMove ? { minBlockSize: 0, minInlineSize: 0 } : {}),
        ...(layer.kind === 'shape' ? { backgroundColor: layer.color } : layer.kind === 'logo' ? {} : {
          color: layer.color, fontSize: layer.fontSize / width * 100 + 'cqw', textAlign: layer.alignment, direction: layer.direction,
        }),
      };
      const text = layer.kind === 'text' ? values?.find(v => v.key === layer.field)?.text || layer.value :
        layer.kind === 'logo' ? <img src={'data:image/png;base64,' + layer.png} draggable={false} alt="شعار القالب" className="absolute inset-0 size-full object-contain" /> : '';
      if (!onMove || animate || layer.locked) return <span style={style} key={layer.id}>{text}</span>;
      return <button type="button" className="touch-none select-none cursor-move" key={layer.id} style={style}
        aria-label={'تحديد الطبقة ' + (index + 1)} aria-pressed={selected === layer.id}
        title="حرّك بالسحب أو بالأسهم. اضغط Shift مع الأسهم للتحريك ١٠ بكسلات."
        onClick={() => onMove(layer.id, layer.x, layer.y)} {...gesture(layer, 'move')}>{text}</button>;
    })}
    {onMove && snapToGrid && <span aria-hidden="true" className="pointer-events-none absolute inset-0"
      style={{ backgroundSize: grid / width * 100 + '% ' + grid / height * 100 + '%',
        backgroundImage: 'radial-gradient(circle at 1px 1px, #dbeafe80 1px, transparent 1px)' }} />}
    {onMove && showSafeArea && <>
      <span aria-hidden="true" className="pointer-events-none absolute inset-[5%] border border-white/50" />
      <span aria-hidden="true" className="pointer-events-none absolute inset-[10%] border border-dashed border-white/70" />
    </>}
    {frame && <>
      <span aria-hidden="true" className="pointer-events-none absolute border-2 border-amber-400 shadow-[0_0_0_1px_#0f172a80]"
        style={{ left: frame.x / width * 100 + '%', top: frame.y / height * 100 + '%',
          width: frame.width / width * 100 + '%', height: frame.height / height * 100 + '%' }} />
      {(Object.keys(handles) as Handle[]).map(handle => {
        const x = frame.x + (handle.includes('w') ? 0 : handle.includes('e') ? frame.width : frame.width / 2);
        const y = frame.y + (handle.includes('n') ? 0 : handle.includes('s') ? frame.height : frame.height / 2);
        const label = 'تغيير حجم الطبقة من ' + handles[handle];
        return <button key={handle} type="button" aria-label={label} title={label + ' بالسحب أو بالأسهم'}
          className="group absolute grid size-6 touch-none select-none place-items-center rounded border-0 bg-transparent p-0"
          style={{ minBlockSize: 0, minInlineSize: 0, cursor: handle + '-resize', transform: 'translate(-50%, -50%)',
            left: 'clamp(6px, ' + x / width * 100 + '%, 100% - 6px)', top: 'clamp(6px, ' + y / height * 100 + '%, 100% - 6px)' }}
          {...gesture(frame, handle)}>
          <span aria-hidden="true" className="pointer-events-none size-2.5 rounded-sm border border-slate-950 bg-amber-400 group-hover:bg-white group-focus-visible:bg-white" />
        </button>;
      })}
    </>}
  </div>;
}

export function GraphicsPreview({ document, values }: Pick<Props, 'document' | 'values'>) {
  const [time, setTime] = useState(() => Math.min(...document.layers.map(layer => layer.startMs)));
  return <div className="mx-auto max-w-xl space-y-1">
    <GraphicsCanvas document={document} timeMs={time} values={values} />
    <label className="flex items-center gap-2 text-sm">معاينة عند {(time / 1000).toFixed(2)} ث
      <input className="min-w-0 flex-1" dir="ltr" type="range" min={0} max={Math.max(...document.layers.map(layer => layer.endMs)) - 1}
        value={time} onChange={e => setTime(e.target.valueAsNumber)} />
    </label>
  </div>;
}
