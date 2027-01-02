import {useId, useState} from 'react';
import {ArrowUpLeft, ChevronDown} from 'lucide-react';
import {PRODUCTION_RECORD_LABELS, productionRecordKey} from '../shared/productionRelations';
import type {ProductionAction} from '../shared/productionAttention';
import type {ProductionCenterItem} from '../shared/productionCenter';

type Props = {
  rows: ProductionAction[];
  label: string;
  dateText: (value:string)=>string;
  stationName: (id?:string)=>string|undefined;
  departmentName: (id?:string)=>string|undefined;
  itemStatus: (item:ProductionCenterItem)=>string;
  navigate: (event:React.MouseEvent<HTMLAnchorElement>,path:string)=>void;
};

export function ProductionAttentionList({rows,label,dateText,stationName,departmentName,itemStatus,navigate}:Props){
  const [expanded,setExpanded]=useState<string>();
  const prefix=useId();
  return <ul aria-label={label} className="min-w-0 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
    {rows.map(({item,reasons,next,rank})=>{
      const key=productionRecordKey(item.ref);
      const open=expanded===key;
      const detailsId=prefix+key;
      const time=item.plannedAt||item.dueAt;
      const task=item.ref.kind==='tasks';
      const bulletin=item.ref.kind==='bulletins';
      const destination=bulletin?item.path+'#bulletin-readiness':item.ref.kind==='episodes'?item.path+'?stage=rundown':item.path;
      function followUp(event:React.MouseEvent<HTMLAnchorElement>){
        // The SPA route parser strips hashes. Match the bulletin desk's one-use
        // focus handoff while leaving modified clicks to the normal deep link.
        if(bulletin&&event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){
          try{sessionStorage.setItem('madar-focus-bulletin-readiness',item.ref.id);}catch{/* The rundown remains accessible. */}
        }
        navigate(event,destination);
      }
      const owner=item.owner?.name||'غير ظاهر في السجل المتاح';
      const actionLabel=bulletin?'فحص جاهزية النشرة':task?'فتح المهمة':item.ref.kind==='episodes'?'فتح الحلقة':item.ref.kind==='programs'?'فتح البرنامج':'فتح القصة';
      return <li key={key} className={'min-w-0 px-3 py-2 [overflow-wrap:anywhere] '+(open?'grid gap-2 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]':'')}>
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2">
            <a href={item.path} onClick={event=>navigate(event,item.path)}
              className="inline-flex min-h-11 min-w-0 items-center gap-1 text-sm font-bold text-blue-800 hover:underline focus-visible:outline-blue-600">
              <span className="min-w-0">{item.title}</span><ArrowUpLeft size={15} aria-hidden className="shrink-0"/>
            </a>
            <button type="button" aria-expanded={open} aria-controls={open?detailsId:undefined} aria-label={'تفاصيل '+item.title}
              onClick={()=>setExpanded(open?undefined:key)}
              className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-blue-800 hover:bg-blue-50 focus-visible:outline-blue-600">
              {open?'طيّ':'التفاصيل'}<ChevronDown size={15} aria-hidden className={open?'rotate-180':''}/>
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700">
            <span className={'rounded-md px-2 py-1 font-semibold '+(rank<2?'bg-amber-50 text-amber-900':rank===4?'bg-slate-100 text-slate-700':'bg-blue-50 text-blue-800')}>
              {reasons[0]||'موعد قريب'}{reasons.length>1?' · +'+(reasons.length-1):''}
            </span>
            <span>{PRODUCTION_RECORD_LABELS[item.ref.kind]}</span>
            {stationName(item.stationId)&&<span>{stationName(item.stationId)}</span>}
            {time&&<span className="font-semibold">{task?'التسليم':'الموعد المخطط'} · {dateText(time)}</span>}
            <span>المسؤول: {owner}</span>
          </div>
        </div>
        {open&&<aside id={detailsId} aria-label={'متابعة '+item.title} className="min-w-0 space-y-1 rounded-lg border-s-2 border-blue-600 bg-slate-50 px-3 py-2 text-sm text-slate-800">
          <h3 className="font-bold">{itemStatus(item)}{departmentName(item.departmentId)&&' · '+departmentName(item.departmentId)}</h3>
          {reasons.map(reason=><p key={reason}>{reason}</p>)}
          {task&&item.status==='BLOCKED'&&item.insight?.blockerOwner&&<p>متابعة التعطل: {item.insight.blockerOwner.name}</p>}
          {task&&item.insight?.blockerReviewAt&&<p>موعد مراجعة التعطل: {dateText(item.insight.blockerReviewAt)}</p>}
          <p>{next}</p>
          {!task&&item.ref.kind!=='programs'&&<p className="text-xs text-slate-600">الفحص يقتصر على السجل المعروض. راجع المصدر للتحقق من الوسائط وبقية متطلبات البث.</p>}
          <a href={destination} onClick={followUp} className="inline-flex min-h-11 items-center gap-1 font-semibold text-blue-800 underline">{actionLabel}<ArrowUpLeft size={15} aria-hidden/></a>
        </aside>}
      </li>;
    })}
  </ul>;
}
