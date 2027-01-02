import {useEffect,useState} from 'react';
import {Check,ImageIcon} from 'lucide-react';
import {apiFetch} from '../../services/http';
import {apiService} from '../../services/api';
import {RbacService} from '../../services/rbacService';
import {PROJECT_ACCENTS,type ProjectAppearance,type ProjectDraft,type WorkProject} from '../../shared/workProjects';

const colors:Record<ProjectAppearance['accent'],[string,string]>={
 blue:['أزرق','#2563eb'],teal:['فيروزي','#0f766e'],amber:['كهرماني','#b45309'],
 rose:['وردي','#be185d'],violet:['بنفسجي','#7c3aed'],slate:['رمادي','#475569'],
};
type Photo={id:string;title:string;preview:string};
function PhotoPreview({url}:{url:string}){
 const [failed,setFailed]=useState('');
 if(url===failed||!/^\/api\/v1\/media\/files\/[A-Za-z0-9_-]+\/thumbnail$/.test(url))return null;
 return <img alt="" src={url} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={()=>setFailed(url)}
  className="h-full w-full object-cover"/>;
}
export function ProjectCover({project,compact=false}:{project:WorkProject;compact?:boolean}){
 if(!project.appearance)return null;
 const color=colors[project.appearance.accent][1];
 return <div aria-hidden="true" data-project-accent={project.appearance.accent} style={{backgroundColor:color,borderColor:color}}
  className={'w-full overflow-hidden rounded-lg border-b-4 '+(project.coverPreview?(compact?'h-14':'h-32'):'h-1')}>
  {project.coverPreview&&<PhotoPreview url={project.coverPreview}/>}
 </div>;
}

function PhotoPicker({station,selected,onSelect}:{station:string;selected?:string|null;onSelect:(id:string)=>void}){
 const [offset,setOffset]=useState(0),[photos,setPhotos]=useState<Photo[]>(),[error,setError]=useState(false);
 const [ids]=useState(()=>apiService.getMedia().filter(m=>m.mediaType==='IMAGE'&&!m.privateMessageMedia).map(m=>m.id));
 useEffect(()=>{
  const controller=new AbortController();
  setPhotos(undefined);setError(false);
  void apiFetch<{items:Photo[]}>('/api/v1/work-projects/covers',{method:'POST',cache:'no-store',signal:controller.signal,
   json:{station,ids:ids.slice(offset,offset+40)}}).then(data=>{
    if(!controller.signal.aborted)setPhotos(data.items);
   },()=>{if(!controller.signal.aborted)setError(true);});
  return ()=>controller.abort();
 },[station,ids,offset]);
 return <div className="grid min-w-0 gap-2 text-sm">
  {error?<p role="alert">تعذّر فتح مكتبة المحطة. أغلق الاختيار وأعد المحاولة.</p>:
   !photos?<p role="status">جارٍ تحميل الصور…</p>:!photos.length?<p>لا توجد صور متاحة في هذه الصفحة.</p>:
   <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{photos.map(photo=>
    <button type="button" key={photo.id} aria-pressed={photo.id===selected} onClick={()=>onSelect(photo.id)}
     className="min-w-0 overflow-hidden rounded-lg border border-slate-300 text-start aria-pressed:ring-2 aria-pressed:ring-blue-600">
     <span className="block h-20 bg-slate-200"><PhotoPreview url={photo.preview}/></span>
     <span className="block truncate p-2">{photo.title}</span>
    </button>)}</div>}
  {!error&&<div className="flex gap-4">{offset>0&&<button type="button" onClick={()=>setOffset(offset-40)}>السابق</button>}
   {offset+40<ids.length&&<button type="button" onClick={()=>setOffset(offset+40)}>التالي</button>}</div>}
 </div>;
}
export function ProjectAppearanceEditor({draft,onChange}:{draft:ProjectDraft;onChange:(appearance:ProjectDraft['appearance'])=>void}){
 const [open,setOpen]=useState(false);
 const current:ProjectAppearance=draft.appearance??{accent:'blue'};
 const canView=RbacService.hasPermission(apiService.getCurrentUser(),'media.view');
 return <fieldset className="col-span-full grid min-w-0 gap-2 text-sm">
  <legend className="mb-1 font-semibold">لون المشروع</legend>
  <div className="flex flex-wrap items-center gap-2">{PROJECT_ACCENTS.map(accent=>
   <button type="button" key={accent} aria-label={colors[accent][0]} title={colors[accent][0]} aria-pressed={accent===current.accent}
    className="grid size-10 place-items-center rounded-full text-white focus-visible:outline-offset-2" style={{backgroundColor:colors[accent][1]}}
    onClick={()=>onChange({...current,accent})}>{accent===current.accent&&<Check size={18}/>}</button>)}</div>
  {canView&&<div className="flex flex-wrap items-center gap-3">
   <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-lg border px-3" disabled={!draft.stationId}
    aria-expanded={open} onClick={()=>setOpen(!open)}><ImageIcon size={16}/>{open?'إغلاق الصور':current.coverId?'تغيير صورة الغلاف':'اختيار صورة من المكتبة'}</button>
   {current.coverId&&<button type="button" onClick={()=>{onChange({...current,coverId:null});setOpen(false);}}>إزالة الغلاف</button>}
  </div>}
  {canView&&open&&draft.stationId&&<PhotoPicker key={draft.stationId} station={draft.stationId} selected={current.coverId}
   onSelect={coverId=>{onChange({...current,coverId});setOpen(false);}}/>}
 </fieldset>;
}
