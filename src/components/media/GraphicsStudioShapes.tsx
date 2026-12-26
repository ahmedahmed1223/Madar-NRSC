import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { parseOgrafTemplateDocument, type OgrafTemplateDocument as Doc, type OgrafTemplateLayer as Layer } from '../../shared/ografTemplateDocument';

const shapes = { circle: 'دائرة', ring: 'حلقة', triangle: 'مثلث', pie: 'نسبة دائرية', path: 'مسار حر', qr: 'رمز QR', crop: 'قص الصورة', avatar: 'قناع دائري للصورة' };
type Shape = keyof typeof shapes;
type Props = { doc: Doc; selected?: Layer; color: string; append: (items: Layer[]) => void };

type Point = [number, number];
function drawPath(ctx: CanvasRenderingContext2D, points: Point[], color: string, size: number, fill: boolean) {
  ctx.clearRect(0, 0, 480, 480);
  if (!points.length) return;
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const point of points) ctx.lineTo(...point);
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineWidth = size;
  if (fill && points.length > 2) { ctx.closePath(); ctx.fill('evenodd'); }
  ctx.stroke();
}

export function GraphicsStudioShapes({ doc, selected, color, append }: Props) {
  const [kind, setKind] = useState<Shape>('circle');
  const [url, setUrl] = useState('');
  const [percent, setPercent] = useState(60);
  const [zoom, setZoom] = useState(100);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [points, setPoints] = useState<Point[]>([]);
  const [stroke, setStroke] = useState(10);
  const [fill, setFill] = useState(false);
  const sketch = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = sketch.current?.getContext('2d');
    if (ctx && kind === 'path') drawPath(ctx, points, color, stroke, fill);
  }, [points, color, stroke, fill, kind]);
  const trace = (e: PointerEvent<HTMLCanvasElement>) => {
    const canvas = e.currentTarget;
    if (working || !e.isPrimary || e.button > 0) return;
    if (e.type === 'pointerdown') canvas.setPointerCapture(e.pointerId);
    else if (!canvas.hasPointerCapture(e.pointerId)) return;
    const bounds = canvas.getBoundingClientRect();
    const clamp = (n: number) => Math.min(480, Math.max(0, Math.round(n * 480)));
    const point: Point = [clamp((e.clientX - bounds.left) / bounds.width), clamp((e.clientY - bounds.top) / bounds.height)];
    setPoints(current => {
      const prev = current.at(-1);
      if (current.length >= 2048 || (prev && Math.hypot(point[0] - prev[0], point[1] - prev[1]) < 2)) return current;
      return [...current, point];
    });
  };
  const current = useRef({ doc, selected });
  current.current = { doc, selected };
  const mount = useRef<HTMLDetailsElement>(null);
  const source = selected?.kind === 'logo' ? selected : null;
  const crop = kind === 'crop' || kind === 'avatar';
  const create = async () => {
    if (working) return;
    setWorking(true);
    setError('');
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 480;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('لا تتاح أدوات الرسم في المتصفح الحالي.');
      ctx.fillStyle = color;
      if (kind === 'qr') {
        const address = url.trim();
        if (!URL.canParse(address) || new URL(address).protocol !== 'https:' ||
            new URL(address).username || new URL(address).password) throw new Error('أدخل رابط HTTPS دون بيانات دخول.');
        // Encoding is entirely local. Never request, preview or follow the URL.
        const { default: QRCode } = await import('qrcode');
        await QRCode.toCanvas(canvas, address, { errorCorrectionLevel: 'M', margin: 4, scale: 5 });
      } else if (kind === 'path') {
        if (points.length < 2) throw new Error('ارسم مسارًا على اللوحة أولًا.');
        drawPath(ctx, points, color, stroke, fill);
      } else if (crop) {
        if (!source) throw new Error('حدّد طبقة صورة أولًا.');
        const image = new Image();
        image.src = 'data:image/png;base64,' + source.png;
        await image.decode();
        if (kind === 'avatar') { ctx.arc(240,240,240,0,2*Math.PI); ctx.clip(); }
        const side = Math.min(image.width, image.height) * 100 / zoom;
        ctx.drawImage(image, (image.width-side)/2, (image.height-side)/2, side, side, 0, 0, 480, 480);
      } else {
        if (kind === 'triangle') { ctx.moveTo(240,0); ctx.lineTo(480,480); ctx.lineTo(0,480); }
        else {
          if (kind === 'pie') ctx.moveTo(240,240);
          ctx.arc(240,240,240,-Math.PI/2, (kind === 'pie' ? percent / 50 : 2)*Math.PI - Math.PI/2);
          if (kind === 'ring') { ctx.moveTo(420,240); ctx.arc(240,240,180,0,2*Math.PI); }
        }
        ctx.fill('evenodd');
      }
      if (!mount.current) return;
      if (current.current.doc !== doc || current.current.selected !== selected) throw new Error('تغيّر التصميم. راجع الطبقة ثم أعد الإدراج.');
      const png = canvas.toDataURL('image/png').split(',')[1];
      if (!png || atob(png).length > 262144) throw new Error('تجاوزت الصورة ٢٥٦ كيلوبايت. اختر صورة أصغر.');
      const size = kind === 'qr' ? canvas.width : 240;
      const layer: Layer = { kind: 'logo', id: 'l' + crypto.randomUUID(), png, x: 80, y: 80, width: size, height: size,
        startMs: 0, endMs: Math.max(10000, ...doc.layers.map(l => l.endMs)) };
      parseOgrafTemplateDocument({ ...doc, layers: [...doc.layers,layer] });
      append([layer]);
      if (kind === 'path') setPoints([]);
      setUrl('');
    } catch (e) {
      const message = e instanceof Error ? e.message : '';
      setError(/^[\u0600-\u06ff]/.test(message) ? message : 'تعذّر إدراج الصورة. راجع الأبعاد وعدد الطبقات.');
    } finally { setWorking(false); }
  };
  return <details ref={mount}>
    <summary>أشكال وصور ورمز QR</summary>
    <label>نوع الرسم<select value={kind} disabled={working} onChange={e => { setKind(e.target.value as Shape); setError(''); }}>
      {Object.entries(shapes).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    {kind === 'qr' ? <label>رابط رمز QR<input type="url" dir="ltr" maxLength={480} value={url} disabled={working}
      placeholder="https://" onChange={e => setUrl(e.target.value)} /></label>
      : kind === 'path' ? <>
        <p>اسحب للرسم أو انقر لتحديد نقاط متصلة. يُحفظ الرسم صورة شفافة.</p>
        <canvas width={480} height={480} ref={sketch} aria-label="مساحة رسم المسار" onPointerDown={trace} onPointerMove={trace}
          className="aspect-square w-full cursor-crosshair touch-none border border-slate-400 bg-slate-600" />
        <label>سُمك الخط {stroke}<input type="range" min={2} max={60} value={stroke} onChange={e => setStroke(Number(e.target.value))}/></label>
        <label><input type="checkbox" checked={fill} onChange={e => setFill(e.target.checked)} /> إغلاق المسار وتعبئته</label>
        <button type="button" disabled={!points.length} onClick={() => setPoints(points.slice(0,-1))}>تراجع عن نقطة</button>
        <button type="button" disabled={!points.length} onClick={() => setPoints([])}>مسح المسار</button>
        {points.length === 2048 && <p>بلغ المسار الحدّ الأقصى للنقاط.</p>}
      </>
      : crop ? source ? <label>تكبير الصورة {zoom}٪<input type="range" min={100} max={400} value={zoom} disabled={working}
        onChange={e => setZoom(Number(e.target.value))} /></label> : <p>اختر صورة من الطبقات للقص. تبقى الصورة الأصلية محفوظة.</p>
      : <><p>يستخدم الرسم لون الأشكال المحدّد في الأدوات.</p>{kind === 'pie' && <label>النسبة {percent}٪
        <input type="range" min={1} max={100} value={percent} onChange={e => setPercent(Number(e.target.value))}/></label>}</>}
    <button type="button" disabled={working || (crop && !source)} onClick={() => void create()}>إدراج كطبقة صورة</button>
    {kind === 'qr' && <p>افحص الرمز بالهاتف بعد تحديد حجمه وقبل اعتماد القالب.</p>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
