import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { ografCanvasSizes, type OgrafTemplateDocument } from '../../shared/ografTemplateDocument';

type Props = {
  document: OgrafTemplateDocument;
  timeMs?: number;
  values?: readonly { key: string; text: string }[];
  selected?: string;
  onMove?: (id: string, x: number, y: number) => void;
};

export function GraphicsCanvas({ document, timeMs, values, selected, onMove }: Props) {
  const { width, height } = ografCanvasSizes[document.aspectRatio];
  const drag = useRef<{ pointer: number; x: number; y: number; left: number; top: number } | null>(null);
  const time = timeMs ?? Math.min(...document.layers.map(layer => layer.startMs));
  return <div className="relative mx-auto overflow-hidden rounded-lg bg-slate-900" dir="ltr"
    aria-label={'معاينة ' + document.name} role={onMove ? 'group' : 'img'}
    style={{ containerType: 'inline-size', width: '100%', maxWidth: (width / height * 52) + 'vh', aspectRatio: width + ' / ' + height }}>
    {document.layers.map((layer, index) => {
      if (layer.startMs > time || layer.endMs <= time || layer.kind === 'image' ||
          ![layer.x, layer.y, layer.width, layer.height, layer.startMs, layer.endMs].every(Number.isFinite)) return null;
      const style: CSSProperties = {
        position: 'absolute', left: layer.x / width * 100 + '%', top: layer.y / height * 100 + '%',
        width: layer.width / width * 100 + '%', height: layer.height / height * 100 + '%',
        display: 'grid', alignItems: 'center', overflow: 'hidden', whiteSpace: 'nowrap', padding: 0, border: 0,
        outline: layer.id === selected ? '2px dashed #fbbf24' : undefined, outlineOffset: -2,
        ...(layer.kind === 'shape' ? { backgroundColor: layer.color } : {
          color: layer.color, fontSize: layer.fontSize / width * 100 + 'cqw', textAlign: layer.alignment, direction: layer.direction,
        }),
      };
      const text = layer.kind === 'text' ? values?.find(v => v.key === layer.field)?.text || layer.value : '';
      if (!onMove) return <span style={style} key={layer.id}>{text}</span>;
      const move = (e: PointerEvent<HTMLButtonElement>) => {
        if (e.pointerId !== drag.current?.pointer) return;
        const rect = e.currentTarget.parentElement!.getBoundingClientRect();
        const left = drag.current.left + Math.round((e.clientX - drag.current.x) * width / rect.width);
        const top = drag.current.top + Math.round((e.clientY - drag.current.y) * height / rect.height);
        onMove(layer.id, Math.max(0, Math.min(width - layer.width, left)), Math.max(0, Math.min(height - layer.height, top)));
      };
      return <button type="button" className="touch-none select-none cursor-move" key={layer.id} style={style}
        aria-label={'تحديد الطبقة ' + (index + 1)} aria-pressed={selected === layer.id}
        onClick={() => onMove(layer.id, layer.x, layer.y)}
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, left: layer.x, top: layer.y };
          onMove(layer.id, layer.x, layer.y);
        }} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}>{text}</button>;
    })}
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
