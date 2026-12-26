import { useState } from 'react';
import { ImagePlus } from 'lucide-react';
import { preparePhoto, type Photo } from './photo';

type Props = { onRead:(busy:boolean)=>void; attach:(photo:Photo)=>void; photo?:Photo };

export function PhotoPicker({ onRead,attach,photo }:Props) {
  const [credit,setCredit] = useState('');
  const [rights,setRights] = useState(false);
  const [error,setError] = useState('');
  async function choose(file:File) {
    if (!rights || !credit.trim()) return;
    onRead(true);
    setError('');
    try {
      const image = await preparePhoto(file,credit);
      attach({x:.5,y:.5,position:'bottom',motion:'in',...photo,image});
      setRights(false);
      setCredit('');
    } catch {
      setError('تعذّر فتح الصورة. اختر JPEG أو PNG حتى ٨ ميغابايت و١٦ مليون بكسل.');
    } finally { onRead(false); }
  }
  return <div className="ag-body">
    <label>مصدر الصورة<input value={credit} maxLength={72} placeholder="اسم المصوّر أو الجهة" onChange={e=>setCredit(e.target.value)}/></label>
    <label className="ag-check"><input type="checkbox" checked={rights} onChange={e=>setRights(e.target.checked)}/>لدي حق استخدام الصورة</label>
    <small>يبقى الأصل على جهازك. تُحفظ نسخة مضغوطة داخل المشروع ويظهر المصدر في الفيديو.</small>
    <label className="ag-file"><ImagePlus size={15}/>{photo ? 'استبدال الصورة' : 'اختيار صورة محلية'}
      <input aria-label="ملف صورة المشهد" type="file" disabled={!rights || !credit.trim()} accept="image/png,image/jpeg"
        onChange={e=>{ const file=e.target.files?.[0]; e.target.value=''; if (file) void choose(file); }}/>
    </label>
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function PhotoEditor({photo,onRead,attach,still}:Props & {photo:Photo;still:boolean}) {
  const { image,x,y } = photo;
  return <>
    <div className="ag-pair">
      <label>حركة الصورة<select value={photo.motion} onChange={e=>attach({...photo,motion:e.target.value as Photo['motion']})}>
        <option value="in">تقريب تدريجي</option><option value="out">ابتعاد تدريجي</option>
        <option value="left">تحريك إلى اليسار</option><option value="right">تحريك إلى اليمين</option>
        <option value="still">صورة ثابتة</option>
      </select></label>
      <label>موضع العنوان<select value={photo.position} onChange={e=>attach({...photo,position:e.target.value as Photo['position']})}>
        <option value="top">أعلى</option><option value="middle">وسط</option><option value="bottom">أسفل</option>
      </select></label>
    </div>
    {still && <small>حركة المشروع متوقفة. غيّر إعداد الحركة العام لمشاهدة التحريك.</small>}
    <small>اضغط على الصورة لتحديد مركز القص أو اضبطه بالمنزلقات.</small>
    <div style={{position:'relative',width:'fit-content',maxWidth:'100%',marginInline:'auto'}}>
      <img src={'data:image/jpeg;base64,'+image.jpeg} alt={'نقطة التركيز على صورة '+image.credit}
        style={{display:'block',maxWidth:'100%',maxHeight:160,cursor:'crosshair'}} draggable={false}
        onClick={e=>{
          const r = e.currentTarget.getBoundingClientRect();
          const fraction = (n:number)=>Math.min(1,Math.max(0,n));
          attach({...photo,x:fraction((e.clientX-r.left)/r.width),y:fraction((e.clientY-r.top)/r.height)});
        }}/>
      <span style={{position:'absolute',left:x*100+'%',top:y*100+'%',transform:'translate(-50%,-50%)',width:15,height:15,
        borderRadius:'50%',border:'2px solid white',boxShadow:'0 0 0 2px #13273a',pointerEvents:'none'}}/>
    </div>
    <div className="ag-pair">
      <label>تركيز أفقي<input type="range" dir="ltr" min={0} max={100} value={Math.round(x*100)} onChange={e=>attach({...photo,x:+e.target.value/100})}/></label>
      <label>تركيز رأسي<input type="range" dir="ltr" min={0} max={100} value={Math.round(y*100)} onChange={e=>attach({...photo,y:+e.target.value/100})}/></label>
    </div>
    <details><summary>استبدال الصورة · {image.credit}</summary><PhotoPicker photo={photo} onRead={onRead} attach={attach}/></details>
  </>;
}
