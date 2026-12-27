import { useEffect,useRef,useState } from 'react';
import { Pipette } from 'lucide-react';
import type { OgrafTemplateLayer as Layer } from '../../shared/ografTemplateDocument';
import {canTexture,materialPng,paintMaterial,palette,pixelHex} from './graphicsMaterialTools';
import {readGraphicsClip} from './graphicsVideo';

const button = 'min-h-10 min-w-0 cursor-pointer rounded-md border border-current/30 px-2 py-1 text-xs disabled:opacity-50';
const clamp = (n:number,limit:number) => Math.min(limit-1,Math.max(0,Math.floor(n)));
type Props = {
  layer?:Layer; onColor?:(color:string)=>void; onTexture?:(png:string)=>void;
  onMovingTexture?:(png:string,clipMs:number)=>void;
  textureNotice?:string;
};

export async function graphicsSourceType(file:File) {
  if (!file.size || file.size > 100*1024*1024) throw Error('اختر صورة حتى ١٠ ميغابايت أو فيديو حتى ١٠٠ ميغابايت.');
  const bytes = new Uint8Array(await file.slice(0,32).arrayBuffer());
  const head = String.fromCharCode(...bytes);
  if ((file.type === 'video/mp4' && head.slice(4,8)==='ftyp') ||
      (file.type === 'video/webm' && head.startsWith('\x1a\x45\xdf\xa3'))) return 'video';
  if (file.size <= 10*1024*1024 && (
    (file.type === 'image/jpeg' && head.startsWith('\xff\xd8\xff')) ||
    (file.type === 'image/png' && head.startsWith('\x89PNG\r\n\x1a\n')) ||
    (file.type === 'image/webp' && head.startsWith('RIFF') && head.slice(8,12)==='WEBP')
  )) return 'image';
  throw Error('اختر صورة PNG أو JPEG أو WebP حتى ١٠ ميغابايت، أو فيديو MP4 أو WebM.');
}

function LoopPreview({png,clipMs}:{png:string;clipMs:number}) {
  const view = useRef<HTMLCanvasElement>(null);
  const [pause,setPause] = useState(false);
  useEffect(() => {
    if (pause) return;
    const frame=view.current!,image=new Image();
    let timer:number|undefined;
    image.onload=()=>{
      frame.width=image.width/4;frame.height=image.height/4;
      const g=frame.getContext('2d')!,begin=performance.now();
      const draw=()=>{
        const i=Math.floor((performance.now()-begin)*16/clipMs)%16;
        const {width,height}=frame;
        g.clearRect(0,0,width,height);
        g.drawImage(image,(i%4)*width,Math.floor(i/4)*height,width,height,0,0,width,height);
      };
      draw();timer=window.setInterval(draw,clipMs/16);
    };
    image.src='data:image/png;base64,'+png;
    return ()=>{image.onload=null;window.clearInterval(timer);};
  },[png,clipMs,pause]);
  return <>
    <canvas ref={view} role="img" aria-label="معاينة الخامة المتحركة" className="max-h-36 w-full rounded border bg-slate-500 object-contain"/>
    <button type="button" className={button} onClick={()=>setPause(!pause)}>{pause?'استئناف الخامة':'إيقاف الخامة مؤقتًا'}</button>
    <p>تتكرر ١٦ صورة مصغّرة خلال {(clipMs/1000).toFixed(2)} ث دون صوت. راجع وضوح الحروف والحواف.</p>
  </>;
}

export function GraphicsMaterial({layer,onColor,onTexture,onMovingTexture,textureNotice}:Props) {
  const [file,setFile] = useState('');
  const [url,setUrl] = useState('');
  const [ready,setReady] = useState(false);
  const [seeking,setSeeking] = useState(false);
  const [time,setTime] = useState<number>();
  const [notice,setNotice] = useState('');
  const [error,setError] = useState('');
  const [colours,setColours] = useState<string[]>([]);
  const [colour,setColour] = useState('');
  const [point,setPoint] = useState({x:.5,y:.5});
  const [zoom,setZoom] = useState(1);
  const [agreed,setAgreed] = useState(false);
  const [draft,setDraft] = useState<(ReturnType<typeof materialPng> & {target:string;clipMs?:number})>();
  const [processing,setProcessing] = useState(false);
  const clip = useRef<File | null>(null);
  const request = useRef<AbortController | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const serial = useRef(0);
  useEffect(() => () => {serial.current++;request.current?.abort();},[]);
  useEffect(() => () => {if (url) URL.revokeObjectURL(url);},[url]);
  const target = layer && (layer.kind === 'text' || layer.kind === 'shape') ? JSON.stringify(layer) : '';
  const preview = draft?.target === target ? draft : undefined;
  function cancel() {
    request.current?.abort();request.current=null;setProcessing(false);
  }
  useEffect(()=>{cancel();setDraft(undefined);setAgreed(false);},[target]);
  async function animate() {
    if (!canTexture(layer) || !clip.current || time === undefined || request.current) return;
    const controller = new AbortController();
    request.current=controller;
    setDraft(undefined);setError('');setProcessing(true);setAgreed(false);
    video.current?.pause();
    try {
      const result = await readGraphicsClip(clip.current,controller.signal,{
        width:layer.width,height:layer.height,start:time,
        paint:(frame,v) => paintMaterial(frame,v,layer,point.x,point.y,zoom),
      });
      if (!controller.signal.aborted) setDraft({png:result.png,clipMs:result.clipMs,width:result.width,height:result.height,target});
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'تعذّر إعداد الخامة المتحركة.');
    } finally {
      if (controller === request.current) {request.current=null;setProcessing(false);}
    }
  }
  const sample = (x:number,y:number) => {
    cancel();
    const c = canvas.current!;
    const i = clamp(x,c.width),j = clamp(y,c.height);
    setColour(pixelHex(c.getContext('2d')!.getImageData(i,j,1,1).data) ?? '');
    setPoint({x:(i+.5)/c.width,y:(j+.5)/c.height});
    setDraft(undefined);setNotice('');setError('');
  };
  function capture(input:ImageBitmap | HTMLVideoElement) {
    const c = canvas.current!;
    const [w,h] = 'videoWidth' in input ? [input.videoWidth,input.videoHeight] : [input.width,input.height];
    if (!w || !h || w*h>32000000 || Math.max(w,h)>8192) throw Error('اختر دقة أقل من ٣٢ مليون بكسل.');
    const scale = Math.min(1,1600/Math.max(w,h));
    c.width = Math.max(1,Math.round(w*scale));c.height = Math.max(1,Math.round(h*scale));
    const ctx = c.getContext('2d',{willReadFrequently:true})!;
    ctx.drawImage(input,0,0,c.width,c.height);
    const thumbnail = document.createElement('canvas');
    thumbnail.width=96;thumbnail.height=96;
    const small = thumbnail.getContext('2d')!;
    small.drawImage(c,0,0,96,96);
    const swatches = palette(small.getImageData(0,0,96,96).data);
    setColours(swatches);
    sample(c.width/2,c.height/2);
    setZoom(1);setReady(true);setAgreed(false);
  }
  function clear() {
    serial.current++;
    cancel();clip.current=null;
    setFile('');setUrl('');setTime(undefined);setReady(false);setSeeking(false);
    setDraft(undefined);setAgreed(false);setError('');setNotice('');setColours([]);setColour('');
    if (canvas.current) canvas.current.width = 1;
  }
  async function open(input:File) {
    clear();
    const key = serial.current;
    setFile(input.name);
    try {
      const kind = await graphicsSourceType(input);
      if (key !== serial.current) return;
      if (kind === 'video') {clip.current=input;setUrl(URL.createObjectURL(input));return;}
      const image = await createImageBitmap(input);
      try {if (key === serial.current) capture(image);}
      finally {image.close();}
    } catch (e) {
      if (key === serial.current) setError(e instanceof Error && /^[\u0600-\u06ff]/.test(e.message) ? e.message : 'تعذّر فتح الصورة.');
    }
  }
  function freeze() {
    const v = video.current;
    if (!v || v.seeking || v.readyState < 2) return;
    v.pause();
    try { capture(v);setTime(v.currentTime); }
    catch { setError('تعذّرت قراءة الإطار. استخدم مقطعًا بدقة أقل.'); }
  }
  const allowColour = !layer || (!layer.locked && (layer.kind === 'text' || layer.kind === 'shape'));
  const allowTexture = !layer || canTexture(layer);
  return <details className="studio-inserts min-w-0" onToggle={event=>{
    if (!event.currentTarget.open) {cancel();video.current?.pause();setDraft(undefined);}
  }}>
    <summary className="cursor-pointer py-2"><Pipette size={15} className="inline"/> ألوان وخامات من ملف</summary>
    <div className="grid min-w-0 grid-cols-1 gap-2 px-1 pb-2 text-xs leading-5 [overflow-wrap:anywhere]">
      <p>اختر صورة أو إطار فيديو من جهازك. يبقى الملف محليًا.</p>
      <label className={button+' relative block overflow-hidden text-center'}>اختيار صورة أو فيديو
        <input type="file" aria-label="مصدر الألوان والخامات" className="absolute inset-0 size-full cursor-pointer opacity-0"
          accept="image/png,image/jpeg,image/webp,video/mp4,video/webm" onChange={e => {
            const f=e.target.files?.[0];e.target.value='';if (f) void open(f);
          }}/>
      </label>
      {file && <div className="flex min-w-0 items-center gap-1"><bdi className="min-w-0 grow truncate" title={file}>{file}</bdi>
        <button type="button" className={button} onClick={clear}>إغلاق الملف</button></div>}
      {url && <>
        <video key={url} src={url} controls controlsList="nodownload noremoteplayback" disablePictureInPicture muted playsInline
          ref={video} aria-label="فيديو اختيار الإطار" className="max-h-44 w-full bg-black" preload="auto"
          onLoadedData={freeze} onSeeking={() => setSeeking(true)} onSeeked={() => setSeeking(false)}
          onError={() => setError('صيغة الفيديو غير مدعومة في هذا المتصفح.')}/>
        <button type="button" className={button} disabled={seeking} onClick={freeze}>التقاط الإطار الحالي</button>
        {time !== undefined && <p>الإطار المختار عند {time.toFixed(3)} ث</p>}
      </>}
      {ready && <p>حدّد لونًا على الصورة أو حرّك القطّارة بالأسهم. تُستخدم النقطة أيضًا مركزًا لقصّ الخامة.</p>}
      <button type="button" className="relative w-full cursor-crosshair overflow-hidden rounded" aria-label="قطّارة الألوان"
        style={{display:ready?'block':'none',padding:0,border:0}} onClick={e => {
          if (!e.detail) return;
          const c=canvas.current!,box=c.getBoundingClientRect();
          sample((e.clientX-box.left)*c.width/box.width,(e.clientY-box.top)*c.height/box.height);
        }} onKeyDown={e => {
          if (!ready || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) return;
          e.preventDefault(); e.stopPropagation();
          const c=canvas.current!,step=e.shiftKey?10:1;
          sample(point.x*c.width+(e.key==='ArrowRight'?step:e.key==='ArrowLeft'?-step:0),
            point.y*c.height+(e.key==='ArrowDown'?step:e.key==='ArrowUp'?-step:0));
        }}>
        <canvas ref={canvas} className="block h-auto w-full"/>
        <span className="pointer-events-none absolute size-3 rounded-full border-2 border-white ring-1 ring-black"
          style={{left:point.x*100+'%',top:point.y*100+'%',transform:'translate(-50%,-50%)'}}/>
      </button>
      {ready && <>
        <div className="grid grid-cols-3 gap-1" role="group" aria-label="لوحة ألوان المصدر">
          {colours.map(hex => <button type="button" key={hex} aria-pressed={hex === colour} aria-label={'اختيار '+hex} title={hex}
            className="min-h-9 rounded border border-slate-400 aria-pressed:ring-2 aria-pressed:ring-teal-400"
            style={{backgroundColor:hex}} onClick={() => {setColour(hex);setNotice('');}}/>)}
        </div>
        {colour ? <div className="flex flex-wrap items-center gap-1">
          <span className="size-6 rounded border" style={{backgroundColor:colour}}/><code dir="ltr">{colour}</code>
          <button type="button" className={button} onClick={async () => {
            try {await navigator.clipboard.writeText(colour);setNotice('نُسخ رمز اللون.');}
            catch {setNotice('حدّد رمز اللون وانسخه يدويًا.');}
          }}>نسخ اللون</button>
          {allowColour && onColor && <button type="button" className={button} onClick={() => onColor(colour)}>تطبيق اللون</button>}
        </div> : <p>البكسل شفّاف. اختر نقطة أخرى.</p>}
        {!allowColour && <p>اختر نصًا أو مستطيلًا غير مقفل لتطبيق اللون أو الخامة.</p>}
        {allowTexture ? <>
          <label>تقريب الخامة · {zoom.toFixed(1)}×<input className="block w-full" type="range" min="1" max="4" step=".1" value={zoom}
            onChange={e => {cancel();setZoom(+e.target.value);setDraft(undefined);}}/></label>
          <button type="button" className={button} disabled={processing} onClick={() => {
            try {
              const output = materialPng(canvas.current!,canTexture(layer) ? layer : undefined,point.x,point.y,zoom);
              setDraft({...output,target});setError('');setAgreed(false);
            } catch(e) {setError(e instanceof Error ? e.message : 'تعذّرت معاينة الخامة.');}
          }}>معاينة الخامة</button>
          {url && onMovingTexture && canTexture(layer) && <>
            <p>للخامة المتحرّكة التقط إطار البداية. تُستخدم حتى ٤ ثوانٍ من موضعه، لفيديو حتى ٥٠ ميغابايت بدقّة 4K كحد أقصى.</p>
            {processing ? <button type="button" className={button} onClick={cancel}>إلغاء تجهيز الخامة</button> :
              <button type="button" className={button} disabled={seeking} onClick={() => void animate()}>معاينة خامة متحركة</button>}
          </>}
          {preview && <>
            {preview.clipMs ? <LoopPreview png={preview.png} clipMs={preview.clipMs}/> : <>
            <img className="max-h-36 w-full rounded border bg-slate-500 object-contain"
              alt="معاينة الخامة المقصوصة" src={'data:image/png;base64,'+preview.png}/>
            <p>صورة PNG ثابتة <bdi>{preview.width} × {preview.height}</bdi>.</p></>}
            {layer?.kind==='text' && <p>تصبح الحروف داخل الصورة غير قابلة للتحرير.</p>}
            {textureNotice && <p>{textureNotice}</p>}
            <label className="flex items-start gap-1"><input type="checkbox" style={{width:16}} checked={agreed} onChange={e => setAgreed(e.target.checked)}/>أملك حق استخدام الصورة وتضمينها</label>
            <div className="flex flex-wrap gap-1">
              {preview.clipMs ? <button type="button" className={button} disabled={!agreed || !onMovingTexture}
                onClick={() => {onMovingTexture?.(preview.png,preview.clipMs!);setDraft(undefined);}}>تطبيق الخامة المتحركة</button> :
                onTexture && <button type="button" className={button} disabled={!agreed}
                onClick={() => {onTexture(preview.png);setDraft(undefined);}}>تطبيق الخامة</button>}
              {agreed && !preview.clipMs && <a className={button} href={'data:image/png;base64,'+preview.png} download="madar-texture.png">تنزيل PNG</a>}
            </div>
          </>}
        </> : allowColour && <p>للخامة اختر نصًا ثابتًا غير مرتبط بحقل أو مستطيلًا. تبقى الحقول والساعات والنصوص المتحرّكة قابلة للتلوين.</p>}
      </>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </details>;
}
