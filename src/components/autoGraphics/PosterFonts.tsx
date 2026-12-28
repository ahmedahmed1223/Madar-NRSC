import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { fontStacks } from './appearance';
import { matchPosterFont } from './matchPosterFont';

const standard = [
  {name:'مدار',family:fontStacks.madar},
  {name:'تقليدي',family:fontStacks.serif},
  {name:'كلاسيكي',family:fontStacks.classic},
  {name:'عريض',family:'Arial, sans-serif'},
];
export function PosterFonts({reference,value,change}:{
  reference?:HTMLCanvasElement;value:string;change:(family:string)=>void;
}) {
  const [extra,add]=useState<{name:string;family:string}[]>([]);
  const faces=useRef(new Set<FontFace>());
  const active=useRef(true);
  const [notice,set]=useState('');
  const [text,edit]=useState('');
  const [loading,wait]=useState(false);
  const preview=useRef<HTMLCanvasElement>(null);
  const start=useRef<number[]|undefined>(undefined);
  const selection=useRef<number[]|undefined>(undefined);
  const fonts=[...standard,...extra];
  useEffect(()=>{
    const list=faces.current;
    active.current=true;
    return ()=>{active.current=false;for(const face of list) document.fonts.delete(face);list.clear();};
  },[]);
  useEffect(()=>{
    selection.current=undefined;start.current=undefined;edit('');set('');
    const view=preview.current;
    if(!view||!reference) return;
    view.width=reference.width;view.height=reference.height;
    view.getContext('2d')?.drawImage(reference,0,0);
  },[reference]);

  async function load(file:File) {
    if(file.size>8*1024*1024 || !/\.(woff2?|ttf|otf)$/i.test(file.name)) {
      set('اختر ملف خط صالحًا حتى ٨ ميغابايت.');return;
    }
    wait(true);set('');
    try {
      const family='MadarPost'+crypto.randomUUID().replaceAll('-','');
      const face=await new FontFace(family,await file.arrayBuffer()).load();
      if(!active.current) return;
      document.fonts.add(face);
      faces.current.add(face);
      add(old=>[...old,{name:file.name,family}]);change(family);
    } catch {set('تعذّر فتح ملف الخط. اختر خطًا عربيًا صالحًا.');}
    finally {wait(false);}
  }
  function drag(e:PointerEvent<HTMLCanvasElement>) {
    const view=e.currentTarget;
    const r=view.getBoundingClientRect();
    const x=Math.min(view.width,Math.max(0,(e.clientX-r.left)*view.width/r.width));
    const y=Math.min(view.height,Math.max(0,(e.clientY-r.top)*view.height/r.height));
    if(e.type==='pointerdown') {
      view.setPointerCapture(e.pointerId);start.current=[x,y];set('');
    }
    if(!start.current||!reference) return;
    const [a,b]=start.current;
    const w=Math.abs(a-x),h=Math.abs(b-y);
    const ctx=view.getContext('2d')!;
    ctx.drawImage(reference,0,0);
    selection.current=undefined;
    if(w>5 && h>5) {
      const l=Math.min(a,x),t=Math.min(b,y);
      selection.current=[l,t,w,h];
      ctx.strokeStyle='#00c5ad';ctx.lineWidth=view.width/100;ctx.strokeRect(l,t,w,h);
    }
    if(e.type==='pointerup'||e.type==='pointercancel') start.current=undefined;
  }
  async function suggest() {
    if(!reference) return;
    try {
      await document.fonts.ready;
      if(!active.current || preview.current?.width!==reference.width) return;
      const [x,y,w,h]=selection.current ?? [0,0,reference.width,reference.height];
      const crop=document.createElement('canvas');
      crop.width=w;crop.height=h;
      crop.getContext('2d')!.drawImage(reference,x,y,w,h,0,0,w,h);
      const best=fonts[matchPosterFont(crop,text.trim(),fonts.map(f=>f.family))];
      change(best.family);set('أقرب تطابق تقريبي · '+best.name);
    } catch(e) {set(e instanceof Error ? e.message : 'حدّد سطرًا أوضح.');}
  }
  return <>
    <div className="ag-row">
      <label>خط المنشور<select value={value} onChange={e=>{change(e.target.value);set('');}}>
        {fonts.map(f=><option key={f.family} value={f.family}>{f.name}</option>)}
      </select></label>
      <label className="ag-file">تحميل خط خاص<input type="file" accept=".ttf,.otf,.woff,.woff2" disabled={loading||extra.length>=6}
        onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file) void load(file);}}/></label>
    </div>
    {reference && <details className="ag-match">
      <summary>مطابقة الخط</summary>
      <small>حدّد بالسحب سطرًا واضحًا أو أرفق صورة مقصوصة لسطر واحد. نقارن محليًا مع الخطوط المتاحة.</small>
      <canvas ref={preview} aria-label="تحديد سطر المرجع" onPointerDown={drag} onPointerMove={drag} onPointerUp={drag} onPointerCancel={drag}/>
      <label>السطر كما يظهر في الصورة<input maxLength={80} value={text} onChange={e=>edit(e.target.value)}/></label>
      <button type="button" disabled={!text.trim()} onClick={suggest}>اقتراح أقرب خط</button>
    </details>}
    {notice && <small role="status">{notice}</small>}
  </>;
}
