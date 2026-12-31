import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Trash2, Undo2, RefreshCw } from 'lucide-react';
import { Modal } from '../common/Modal';
import { apiFetch } from '../../services/http';
import { authClient } from '../../services/authClient';
import { dataStore } from '../../services/dataStore';
import { arabicDate } from '../../shared/dates';

type Item={id:string;version:number;status:'recorded'|'pending'|'returned';workDate:string;deletedAt:string;title:string;employeeName:string;
  reason:string;originalId?:string;originalVersion?:number;originalTitle?:string;canRestore:boolean};
type Response={items:Item[];retentionDays:number;complete:boolean;nextCursor?:string};
const subscribe=(notify:()=>void)=>dataStore.subscribe(()=>notify());
const button='inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50';
const endpoint='/api/v1/work-log/duplicate-trash';
const statuses={recorded:'مسجّل',pending:'بانتظار المراجعة',returned:'معاد للتعديل'};
/** Dedicated duplicate tombstone basket. Nothing persists after account/DB scope changes. */
export function WorkLogDuplicateTrashPanel({onRestored,offline=false}:{onRestored?:()=>void;offline?:boolean}){
  const actor=authClient.getSession()?.user.id;
  const scope=useSyncExternalStore(subscribe,()=>actor?dataStore.foregroundScope(actor):null,()=>null);
  const [open,setOpen]=useState(false),[reload,setReload]=useState(0),[cursor,setCursor]=useState<string>();
  const [data,setData]=useState<{scope:string;value:Response}>(),[selected,setSelected]=useState<Item>();
  const [reason,setReason]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const submitting=useRef(false);
  const current=scope&&data?.scope===scope?data.value:undefined;
  const permitted=!!scope&&!offline;
  useEffect(()=>{
    setData(undefined);setError('');setSelected(undefined);setReason('');
    if(!open||!permitted||!actor||!scope)return;
    const abort=new AbortController();
    apiFetch<Response>(endpoint+(cursor?'?cursor='+encodeURIComponent(cursor):''),{cache:'no-store',signal:abort.signal})
      .then(value=>{if(!abort.signal.aborted&&authClient.getSession()?.user.id===actor&&dataStore.foregroundScope(actor)===scope)setData({scope,value});})
      .catch(err=>{if(!abort.signal.aborted)setError(err instanceof Error?err.message:'تعذّر قراءة سلة المحذوفات.');});
    return()=>abort.abort();
  },[open,permitted,actor,scope,cursor,reload]);
  const refresh=()=>{setCursor(undefined);setReload(n=>n+1);};
  async function restore(event:FormEvent){
    event.preventDefault();
    if(!permitted||!actor||!scope||!selected?.canRestore||!selected.originalVersion||reason.trim().length<3||submitting.current||
      !current?.items.some(item=>item.id===selected.id&&item.version===selected.version)||
      authClient.getSession()?.user.id!==actor||dataStore.foregroundScope(actor)!==scope)return;
    submitting.current=true;setBusy(true);setError('');
    try{
      await apiFetch('/api/v1/work-log/entries/'+encodeURIComponent(selected.id)+'/restore-duplicate',{method:'POST',json:{
        version:selected.version,originalVersion:selected.originalVersion,reason:reason.trim()}});
      if(authClient.getSession()?.user.id===actor&&dataStore.foregroundScope(actor)===scope){setNotice('تمت استعادة الإنجاز وبقي الأصل دون تغيير.');onRestored?.();refresh();}
    }catch(err){ if(authClient.getSession()?.user.id===actor&&dataStore.foregroundScope(actor)===scope)setError(err instanceof Error?err.message:'تعذّر تأكيد الاستعادة.'); }
    finally{submitting.current=false;setBusy(false);}
  }
  return <>
    <button type="button" className={button} disabled={offline} onClick={()=>{setNotice('');refresh();setOpen(true);}}><Trash2 size={16} aria-hidden="true"/> سلة المحذوفات</button>
    {open&&<Modal isOpen size="lg" title="سلة الإنجازات المكررة" subtitle="استعادة السجل المحذوف بالخطأ" onClose={()=>{if(!busy)setOpen(false);}}>
      <div className="space-y-3 text-sm">
        <p className="text-slate-600">تعرض السلة الإنجازات التي حُذفت كنسخ مكررة مع دليل الحذف خلال {current?.retentionDays??30} يومًا. لا تعرض الحذف الشخصي. لا يمكن استعادة المعتمَد مباشرةً أو استعادة سجل متعارض.</p>
        {!permitted&&<p role="status">اتصل بالخادم لإدارة السلة.</p>}
        {notice&&current&&<p role="status" className="rounded-lg bg-emerald-50 p-2 text-emerald-900">{notice}</p>}
        {error&&<p role="alert" className="rounded-lg bg-rose-50 p-2 text-rose-900">{error}</p>}
        <button type="button" className={button} onClick={refresh} disabled={!permitted||busy}><RefreshCw size={16} aria-hidden="true"/> تحديث السلة</button>
        {permitted&&!current&&!error&&<p role="status">جارٍ قراءة المحذوفات…</p>}
        {current&&<>
          {!current.items.length&&<p role="status">{current.complete?'لا توجد إنجازات مثبتة في السلة لهذه الصفحة.':'لا توجد إنجازات متاحة في هذه الدفعة؛ يمكنك متابعة الصفحات.'}</p>}
          <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200">
            {current.items.map(item=><li key={item.id} className="space-y-1 p-3 break-words">
              <h3 className="font-bold">{item.title}</h3>
              <p className="text-xs text-slate-600">{item.employeeName} · {arabicDate(item.workDate)} · {statuses[item.status]} · حُذف {arabicDate(item.deletedAt.slice(0,10))}</p>
              <p>سبب الحذف: {item.reason}</p>
              <p className="text-xs text-slate-600">{item.originalTitle?'الأصل الباقي: '+item.originalTitle:'الأصل غير متاح ضمن نطاقك الحالي.'}</p>
              {item.canRestore&&<button type="button" className={button} disabled={busy} onClick={()=>{setSelected(item);setReason('');setError('');}}><Undo2 size={16} aria-hidden="true"/> استعادة</button>}
            </li>)}
          </ul>
          {current.nextCursor&&<button className={button} type="button" disabled={busy} onClick={()=>setCursor(current.nextCursor)}>الصفحة التالية</button>}
          {!current.complete&&<p className="text-xs text-slate-600">قائمة جزئية؛ تابع الصفحات دون استنتاج عدد المحذوفات الكلي.</p>}
        </>}
        {selected&&current?.items.some(item=>item.id===selected.id&&item.version===selected.version)&&<form className="space-y-3 rounded-xl border border-blue-200 p-3" onSubmit={restore}>
          <h3 className="font-bold">تأكيد استعادة «{selected.title}»</h3>
          <p className="text-slate-600">سيعود السجل نفسه بحالته السابقة ({statuses[selected.status]})، مع بقاء الأصل «{selected.originalTitle}». لن تحدث الاستعادة عند وجود تعارض أو تكرار.</p>
          <label className="grid gap-1 font-semibold">سبب الاستعادة<textarea className="min-h-20 rounded-lg border border-slate-300 p-2" value={reason} maxLength={500} onChange={e=>setReason(e.target.value)} disabled={busy}/></label>
          <div className="flex flex-wrap gap-2"><button type="submit" disabled={busy||reason.trim().length<3||!permitted} className="min-h-11 rounded-lg bg-blue-700 px-4 font-bold text-white disabled:opacity-50">{busy?'جارٍ التحقق…':'تأكيد الاستعادة'}</button>
            <button type="button" disabled={busy} className={button} onClick={()=>setSelected(undefined)}>إلغاء</button></div>
        </form>}
      </div>
    </Modal>}
  </>;
}
