import { useRef, useState } from 'react';
import { parseOgrafTemplateDocument, type OgrafTemplateDocument as Doc, type OgrafTemplateLayer as Layer } from '../../shared/ografTemplateDocument';

const shapes = { circle: 'دائرة', ring: 'حلقة', triangle: 'مثلث', pie: 'نسبة دائرية', qr: 'رمز QR', crop: 'قص الصورة', avatar: 'قناع دائري للصورة' };
type Shape = keyof typeof shapes;
type Props = { doc: Doc; selected?: Layer; color: string; append: (items: Layer[]) => void };

export function GraphicsStudioShapes({ doc, selected, color, append }: Props) {
  const [kind, setKind] = useState<Shape>('circle');
  const [url, setUrl] = useState('');
  const [percent, setPercent] = useState(60);
  const [zoom, setZoom] = useState(100);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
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
      : crop ? source ? <label>تكبير الصورة {zoom}٪<input type="range" min={100} max={400} value={zoom} disabled={working}
        onChange={e => setZoom(Number(e.target.value))} /></label> : <p>اختر صورة من الطبقات للقص. تبقى الصورة الأصلية محفوظة.</p>
      : <><p>يستخدم الرسم لون الأشكال المحدّد في الأدوات.</p>{kind === 'pie' && <label>النسبة {percent}٪
        <input type="range" min={1} max={100} value={percent} onChange={e => setPercent(Number(e.target.value))}/></label>}</>}
    <button type="button" disabled={working || (crop && !source)} onClick={() => void create()}>إدراج كطبقة صورة</button>
    {kind === 'qr' && <p>افحص الرمز بالهاتف بعد تحديد حجمه وقبل اعتماد القالب.</p>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
