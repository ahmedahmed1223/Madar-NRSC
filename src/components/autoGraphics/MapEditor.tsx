import { useEffect, useRef, useState } from 'react';
import { mapCanvas, prepareMap, type MapImage } from './mapImage';
import type { Shot } from './project';
import { coordinate, mapBounds, mapPoint, type Bounds } from './mapCoordinates';

type Markers = NonNullable<Shot['markers']>;
export function MapEditor({ image, markers, attach, edit, onRead, bounds, setBounds }: {
  bounds?:Bounds; setBounds:(bounds:Bounds)=>void;
  image?:MapImage; markers:Markers; attach:(image:MapImage) => void; edit:(points:Markers) => void; onRead:(busy:boolean)=>void;
}) {
  const [credit,setCredit] = useState('');
  const [label,setLabel] = useState('');
  const [allowed,setAllowed] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    const source = image && mapCanvas(image);
    if (!source || !canvas.current) return;
    const view = canvas.current;
    view.width = source.width;
    view.height = source.height;
    const g = view.getContext('2d')!;
    g.drawImage(source,0,0);
    const radius = view.width / 48;
    markers.forEach(({x,y},i) => {
      g.beginPath(); g.arc(x*view.width,y*view.height,radius,0,Math.PI*2);
      g.fillStyle = '#006e7e'; g.fill();
      g.fillStyle = 'white'; g.textAlign = 'center'; g.font = 'bold ' + radius*1.35 + 'px sans-serif';
      g.fillText(String(i+1),x*view.width,y*view.height+radius*.45);
    });
  },[image,markers]);
  async function read(file:File) {
    if (!allowed || !credit.trim() || busy) return;
    onRead(true); setBusy(true); setError('');
    try {
      const map = await prepareMap(file,credit);
      if (active.current) attach(map);
    } catch { if (active.current) setError('اختر صورة PNG أو JPEG أصغر من ٦ ميغابايت و١٦ مليون بكسل. قلّل حجمها إذا تعذّر ضغطها.'); }
    finally { onRead(false); if (active.current) setBusy(false); }
  }
  if (!image) return <fieldset disabled={busy} className="space-y-2">
    <label>مصدر صورة الخريطة<input value={credit} maxLength={72} onChange={e => setCredit(e.target.value)}/></label>
    <label className="ag-check"><input type="checkbox" checked={allowed} onChange={e => setAllowed(e.target.checked)}/>
      راجعت دقة الخريطة وأملك حق استخدامها وتضمينها في المشروع</label>
    <label className="ag-file">إرفاق خريطة محلية<input type="file" disabled={!credit.trim() || !allowed} accept="image/jpeg,image/png"
      onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void read(file); }}/></label>
    <small>تُحفظ صورة مضغوطة واحدة لكل المشروع. لكل مشهد نقاطه الخاصة.</small>
    {busy && <small role="status">جارٍ تجهيز الصورة…</small>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
  const add = (x:number,y:number) => {
    if (!label.trim() || markers.length >= 8) return;
    edit([...markers,{x:Math.max(0,Math.min(1,x)),y:Math.max(0,Math.min(1,y)),label:label.trim()}]);
    setLabel('');
  };
  return <div className="space-y-2">
    <small>الخريطة من {image.credit}. اكتب اسم النقطة ثم حدّد موضعها على الصورة. الحد ٨ نقاط.</small>
    <label>اسم النقطة<input maxLength={28} value={label} disabled={markers.length >= 8} onChange={e => setLabel(e.target.value)}/></label>
    <CoordinatePicker bounds={bounds} save={setBounds} add={add} disabled={!label.trim() || markers.length >= 8}/>
    <button type="button" className="w-full" aria-label="إضافة نقطة إلى الخريطة" disabled={!label.trim() || markers.length >= 8}
      onClick={e => {
        const box = canvas.current!.getBoundingClientRect();
        if (!e.detail) add(.5,.5);
        else add((e.clientX-box.left)/box.width,(e.clientY-box.top)/box.height);
      }}>
      <canvas ref={canvas} className="block h-auto w-full min-w-0 cursor-crosshair"/>
    </button>
    {markers.map((m,i) => <div key={i} className="ag-row">
      <label className="grow">النقطة {i+1}<input maxLength={28} value={m.label} onChange={e =>
        edit(markers.map((item,j) => i === j ? {...item,label:e.target.value} : item))}/></label>
      {(['x','y'] as const).map(axis => <label key={axis} className="w-20">{axis === 'x' ? 'أفقي ٪' : 'رأسي ٪'}
        <input type="number" min={0} max={100} step={0.1} value={+(m[axis]*100).toFixed(1)} onChange={e =>
          edit(markers.map((item,j) => i === j ? {...item,[axis]:Math.min(1,Math.max(0,Number(e.target.value)/100))} : item))}/>
      </label>)}
      <button type="button" onClick={() => edit(markers.filter((_,j) => j !== i))}>إزالة النقطة {i+1}</button>
    </div>)}
  </div>;
}

function CoordinatePicker({bounds,save,add,disabled}:{
  bounds?:Bounds; save:(bounds:Bounds)=>void; add:(x:number,y:number)=>void; disabled:boolean;
}) {
  const [projection,setProjection] = useState<Bounds['projection']>(bounds?.projection ?? 'flat');
  const [fields,setFields] = useState({north:bounds?.north.toString() ?? '',south:bounds?.south.toString() ?? '',
    east:bounds?.east.toString() ?? '',west:bounds?.west.toString() ?? '',lat:'',lon:''});
  const checked = mapBounds.safeParse({projection,north:coordinate(fields.north),south:coordinate(fields.south),
    west:coordinate(fields.west),east:coordinate(fields.east)});
  const saved = checked.success && bounds && (Object.keys(bounds) as (keyof Bounds)[]).every(key => checked.data[key] === bounds[key]);
  const point = saved && mapPoint(bounds,coordinate(fields.lat),coordinate(fields.lon));
  const input = (key:keyof typeof fields,title:string) => <label>{title}<input dir="ltr" value={fields[key]} maxLength={16}
    onChange={e => setFields({...fields,[key]:e.target.value})}/></label>;
  return <details>
    <summary>إضافة بالإحداثيات الجغرافية</summary>
    <div className="space-y-2">
      <small>أدخل حدود الصورة بالدرجات العشرية، والشمال في الأعلى. استخدم صورة دون هوامش ولا تعبر خطّ التاريخ. تبقى النقاط السابقة في مواضعها عند تعديل الحدود.</small>
      <label>إسقاط الخريطة<select value={projection} onChange={e => setProjection(e.target.value as Bounds['projection'])}>
        <option value="flat">خطوط طول وعرض متساوية التباعد</option>
        <option value="mercator">مركاتور الويب</option>
      </select></label>
      <div className="ag-pair">{input('north','الحد الشمالي')}{input('south','الحد الجنوبي')}
        {input('east','الحد الشرقي')}{input('west','الحد الغربي')}</div>
      <button type="button" disabled={!checked.success || !!saved} onClick={() => checked.success && save(checked.data)}>
        {saved ? 'حدود الصورة محفوظة' : 'اعتماد حدود الصورة'}</button>
      {saved && <>
        <div className="ag-pair">{input('lat','خط العرض')}{input('lon','خط الطول')}</div>
        {fields.lat && fields.lon && !point && <small role="alert">تحقّق من الإحداثيات وحدود الصورة.</small>}
        <button type="button" disabled={!point || disabled} onClick={() => {
          if (point) {add(point.x,point.y); setFields({...fields,lat:'',lon:''});}
        }}>تثبيت النقطة بالإحداثيات</button>
      </>}
    </div>
  </details>;
}
