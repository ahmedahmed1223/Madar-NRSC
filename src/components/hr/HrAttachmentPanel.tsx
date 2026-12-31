import { useState } from 'react';
import { streamApiResponse,apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { hrButton,hrField,HrState,useHrRead } from './hrUi';
type Attachment={id:string;mime:string;size:number;at:string};
type Read={enabled:boolean;editable:boolean;rows:Attachment[];maxBytes:number;maxFiles:number};
const extension=(type:string)=>type==='application/pdf'?'pdf':type==='image/png'?'png':'jpg';
export function HrAttachmentPanel({requestId,stamp}:{requestId:string;stamp:string}){
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[file,setFile]=useState<File>(),[failure,setFailure]=useState('');
  const endpoint='/api/v1/roster-leaves/'+encodeURIComponent(requestId)+'/attachments';
  const read=useHrRead<Read>(endpoint,stamp,open);
  async function submit(){
    if(!file||!read.data?.editable||busy)return;
    if(file.size>read.data.maxBytes){setFailure('الملف أكبر من الحد المسموح.');return;}
    if(!await confirmDialog({title:'إضافة مرفق خاص',message:'يُحفظ الملف مشفرًا في قاعدة البيانات ويُتاح فقط لك وللمراجعين المخولين. تجنب المرفقات الطبية الحساسة غير اللازمة.',confirmLabel:'إرفاق',focusCancel:true}))return;
    setBusy(true);setFailure('');
    try{
      const bytes=new Uint8Array(await file.arrayBuffer());
      let raw='';for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
      await apiFetch(endpoint,{method:'POST',json:{mime:file.type,data:btoa(raw)}});
      setFile(undefined);read.refresh();
    }catch(e){setFailure(e instanceof Error?e.message:'تعذّر الإرفاق.');}
    finally{setBusy(false);}
  }
  async function download(row:Attachment){
    if(busy)return;setBusy(true);setFailure('');
    try{const response=await streamApiResponse(endpoint+'/'+row.id,{cache:'no-store'});
      const blob=await response.blob(),url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;link.download='hr-attachment.'+extension(row.mime);document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),0);
    }catch(e){setFailure(e instanceof Error?e.message:'تعذر التنزيل');}finally{setBusy(false);}
  }
  async function revoke(row:Attachment){
    if(!await confirmDialog({title:'إلغاء إتاحة المرفق',message:'يُحذف من الطلب الحالي. النسخ التي نُزّلت سابقًا لا يمكن استعادتها، وقد تبقى نسخ مشفرة في النسخ الاحتياطية حتى دورة الاحتفاظ.',confirmLabel:'إلغاء الإتاحة',focusCancel:true}))return;
    setBusy(true);setFailure('');
    try{await apiFetch(endpoint+'/'+row.id,{method:'DELETE'});read.refresh();}
    catch(e){setFailure(e instanceof Error?e.message:'تعذّر إلغاء الإتاحة.');}
    finally{setBusy(false);}
  }
  return <div className="grid min-w-0 gap-2"><button type="button" className={hrButton+' justify-self-start'} aria-expanded={open} disabled={busy} onClick={()=>{setOpen(!open);setFile(undefined);setFailure('');}}>المرفقات المحمية</button>
    {open&&<HrState {...read}>{read.data&&<div className="grid gap-2 rounded-lg border border-slate-200 p-3 text-sm">
      {!read.data.enabled?<p>المرفقات المشفرة غير مفعلة على هذا الخادم.</p>:<><p>المرفقات للتنزيل فقط. لا توجد معاينة عامة أو مشاركة بالرابط.</p>
      {read.data.rows.map((row,i)=><div className="flex flex-wrap items-center gap-2" key={row.id}><span className="grow">مرفق {i+1} · {extension(row.mime).toUpperCase()} · {Math.ceil(row.size/1024)} KB</span><button className={hrButton} type="button" disabled={busy} onClick={()=>void download(row)}>تنزيل</button>{read.data.editable&&<button className={hrButton} type="button" disabled={busy} onClick={()=>void revoke(row)}>إلغاء الإتاحة</button>}</div>)}
      {!read.data.rows.length&&<p>لا مرفقات لهذا الطلب.</p>}
      {read.data.editable&&read.data.rows.length<read.data.maxFiles&&<><label>PDF أو PNG أو JPEG حتى {Math.floor(read.data.maxBytes/1024)} KB<input type="file" className={hrField+' py-2'} accept="application/pdf,image/png,image/jpeg" disabled={busy} onChange={e=>setFile(e.target.files?.[0])}/></label><button className={hrButton} type="button" disabled={busy||!file} onClick={()=>void submit()}>إرفاق الملف</button></>}
      </>}
      {failure&&<p role="alert" className="text-amber-900">{failure}</p>}
    </div>}</HrState>}
  </div>;
}
