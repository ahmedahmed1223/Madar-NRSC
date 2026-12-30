import { useEffect, useState } from 'react';
import { ClipboardPlus, MessageSquare, RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
import type { User } from '../../types';
import { dmChannel } from '../../shared/chat';
import { dutyLabels, sessionLabels, type EmployeeAvailabilityData } from '../../shared/employeeAvailability';
import { navigateTo } from '../../services/uiEvents';
import { useEmployeeAvailability } from '../../hooks/useEmployeeAvailability';

const field='min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900';
const button='inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const initial={station:'',department:'',specialty:'',session:'',duty:''};
const dutyOptions={...dutyLabels,leave:'إجازة معتمدة',upcoming:'مناوبة خلال ٢٤ ساعة',overlap:'تعارض مع إجازة',backup:'بدلاء محتملون'};
const asOptions=(options:Record<string,string>)=>Object.entries(options).map(([id,name])=>({id,name}));

export default function EmployeeAvailability({actor}:{actor:User}){
  const [typing,type]=useState('');
  const [search,setSearch]=useState('');
  const [filters,set]=useState(initial);
  const [expanded,toggle]=useState(false);
  const [page,go]=useState(1);
  useEffect(()=>{
    const wait=window.setTimeout(()=>{setSearch(typing.trim());go(1);},350);
    return ()=>clearTimeout(wait);
  },[typing]);
  const params=new URLSearchParams({page:String(page)});
  for(const [key,value] of Object.entries({...filters,search}))if(value)params.set(key,value);
  const {data,error,reading,reload}=useEmployeeAvailability<EmployeeAvailabilityData>(actor.id,params.toString());
  const zone=data?.zone??'UTC';
  const format=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit',timeZone:zone});
  const time=(value:string|number)=>format.format(new Date(value));
  const interval=(span:{start:number;end:number})=>{
    const start=time(span.start),end=time(span.end);
    return <bdi dir="ltr">{start} – {start.slice(0,5)===end.slice(0,5)?end.slice(-5):end}</bdi>;
  };
  const update=(key:keyof typeof filters,value:string)=>{
    go(1);
    set(old=>({...old,...(key==='station'?{department:''}:{}),...(['station','department'].includes(key)?{specialty:''}:{}),[key]:value}));
  };
  const pick=(key:keyof typeof filters,label:string,options:{id:string;name:string}[]=[])=>(
    <label className="grid min-w-0 gap-1">{label}
      <select value={filters[key]} onChange={e=>update(key,e.target.value)} className={field}>
        <option value="">الكل</option>
        {options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    </label>
  );
  const stations=new Map(data?.stations.map(s=>[s.id,s.name]));
  const teams=new Map(data?.departments.map(s=>[s.id,s.name]));
  const active=[stations.get(filters.station),teams.get(filters.department),filters.specialty,
    sessionLabels[filters.session as keyof typeof sessionLabels],dutyOptions[filters.duty as keyof typeof dutyOptions]].filter(Boolean);
  return <section className="min-w-0 space-y-3 text-slate-900" dir="rtl" aria-label="توفر الموظفين">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <h2 className="text-lg font-bold">توفّر الموظفين</h2>
        {data&&<p className="text-xs text-slate-600">آخر تحديث <bdi dir="ltr">{time(data.at)} · {zone}</bdi></p>}
      </div>
      <button type="button" className={button} aria-label="تحديث" disabled={reading} onClick={reload}>
        <RefreshCw aria-hidden size={16} className={reading?'motion-safe:animate-spin':''}/><span className="hidden sm:inline">تحديث</span>
      </button>
    </header>
    <div className="flex items-center gap-2">
      <label className="relative min-w-0 flex-1">
        <span className="sr-only">اسم الموظف</span>
        <Search size={17} aria-hidden className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-slate-500"/>
        <input type="search" value={typing} maxLength={180} className={field+' pe-9 placeholder:text-slate-600'} placeholder="ابحث باسم الموظف" onChange={e=>type(e.target.value)}/>
      </label>
      <button type="button" className={button} aria-expanded={expanded} aria-controls="staff-scope" onClick={()=>toggle(v=>!v)}>
        <SlidersHorizontal size={16} aria-hidden/>الفلاتر{active.length>0&&<span>({active.length})</span>}
      </button>
    </div>
    <div id="staff-scope" hidden={!expanded}>
      <div className="grid min-w-0 grid-cols-2 items-end gap-2 text-xs font-semibold text-slate-700 md:grid-cols-3 xl:grid-cols-6">
        {pick('station','المحطة',data?.stations)}
        {pick('department','القسم',data?.departments)}
        {pick('specialty','التخصص',data?.specialties.map(name=>({id:name,name})))}
        {pick('session','الاتصال',asOptions(sessionLabels))}
        {pick('duty','الدوام',asOptions(dutyOptions))}
        <button type="button" className={button} onClick={()=>{set(initial);type('');setSearch('');go(1);}}>مسح الفلاتر</button>
      </div>
    </div>
    {!expanded&&active.length>0&&<p className="break-words text-sm font-semibold">{active.join(' · ')}</p>}
    {data?.delegated&&<p className="text-xs text-slate-600">نطاق العرض حسب تفويض الدوام في الإشراف الوظيفي.</p>}
    {error&&<div role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{error} {data?'البيانات المعروضة قديمة.':'بيانات التوفّر غير متاحة.'}</div>}
    {reading&&!data&&<div role="status" className="p-4 text-sm text-slate-600">جارٍ تحديث الدوام والاتصال…</div>}
    {data&&<>
      {data.partial&&<p role="alert" className="text-sm text-amber-800">بعض السجلات غير متاحة. لا تعتمد على الأعداد في تحديد التغطية.</p>}
      <dl className="grid grid-cols-3 gap-2 border-y border-slate-200 py-2 text-xs xl:grid-cols-6">
        {[['الموظفون',data.total],['نشط الآن',data.counts.recent],['مناوب دون إجازة',data.counts.current],['إجازة معتمدة',data.counts.onLeave],
          ['مناوبة خلال ٢٤ ساعة',data.counts.upcoming],['تعارض مع إجازة',data.counts.overlap]].map(([label,value])=>
          <div key={label} className="flex min-w-0 flex-col justify-between">
            <dt className="text-balance text-slate-600">{label}</dt><dd className="text-lg font-bold tabular-nums">{value}</dd>
          </div>)}
      </dl>
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        <button type="button" aria-pressed={filters.duty==='backup'} className={button} onClick={()=>update('duty',filters.duty==='backup'?'':'backup')}>
          {filters.duty==='backup'?'كل حالات الدوام':'بدلاء محتملون'}</button>
        <p className="min-w-36 flex-1">{filters.duty==='backup'?'المناوبون النشطون دون إجازة. تحقّق من التفرغ قبل الإسناد.':'نشط الآن يعني استخدام الحساب خلال ٥ دقائق، ولا يثبت الحضور أو الإنتاجية.'}</p>
      </div>
      {!data.total?<p role="status" className="py-4 text-sm text-slate-600">لا يوجد موظفون ضمن النطاق والفلاتر الحالية.</p>:
      <div className="min-w-0 space-y-2 lg:overflow-x-auto lg:rounded-xl lg:border lg:border-slate-200 lg:bg-white">
        <div className="hidden text-xs font-bold text-slate-700 lg:grid lg:grid-cols-[1.45fr_1fr_1.2fr_1.2fr_.55fr_1fr] lg:gap-2 lg:bg-slate-50 lg:p-3">
          <span>الموظف والتخصص</span><span>الاتصال وآخر نشاط</span><span>الدوام الحالي</span><span>المناوبة التالية</span><span>الجاري</span><span>إجراءات</span>
        </div>
        {data.rows.map(r=><article key={r.id} className="grid min-w-0 grid-cols-2 items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-xs lg:grid-cols-[1.45fr_1fr_1.2fr_1.2fr_.55fr_1fr] lg:rounded-none lg:border-x-0 lg:border-b-0">
          <div className="col-span-2 min-w-0 break-words lg:col-span-1">
            <h3 className="text-sm font-bold">{r.name}</h3>
            <p className="text-slate-600">{stations.get(r.station)} · {teams.get(r.department)} · {r.specialty}</p>
          </div>
          <div className="grid min-w-0 gap-1">
            <strong className={r.session==='recent'?'w-fit rounded-md bg-emerald-50 px-1.5 py-0.5 text-emerald-800':'text-slate-700'}>{sessionLabels[r.session]}</strong>
            <span className="text-slate-600">{r.lastSeen?<bdi dir="ltr">{time(r.lastSeen)}</bdi>:'آخر نشاط غير متاح'}</span>
          </div>
          <div className="grid min-w-0 gap-1">
            <strong>{dutyLabels[r.duty]}</strong>
            {r.current&&interval(r.current)}
            {r.onLeave&&<strong className="text-amber-800">إجازة معتمدة</strong>}
          </div>
          <div className="grid min-w-0 gap-1">
            <span className="text-slate-600 lg:hidden">المناوبة التالية</span>
            {r.next?interval(r.next):'غير محددة خلال ٢٤ ساعة'}
            {r.next?.leaveOverlap&&<strong className="text-amber-800">تعارض مع إجازة</strong>}
          </div>
          <div><span className="text-slate-600 lg:hidden">الأعمال الجارية </span>{r.open??'غير متاح'}</div>
          <div className="col-span-2 flex flex-wrap gap-1 lg:col-span-1">
            {r.canMessage&&<button type="button" className={button} title="مراسلة" aria-label={'مراسلة '+r.name} onClick={()=>navigateTo.emit('/messages/'+encodeURIComponent(dmChannel(actor.id,r.id)))}><MessageSquare size={17}/></button>}
            {r.canAssign&&<button type="button" className={button} title="إسناد مهمة" aria-label={'إسناد مهمة إلى '+r.name} onClick={()=>navigateTo.emit('/tasks/'+encodeURIComponent('assign-person:'+r.id))}><ClipboardPlus size={17}/></button>}
          </div>
        </article>)}
      </div>}
      <footer className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <span>الأعمال الجارية حسب المصادر المسموح بها. التحديث كل دقيقة أثناء العرض.</span>
        {data.pages>1&&<div className="flex items-center gap-2"><button type="button" className={button} disabled={data.page<=1} onClick={()=>go(data.page-1)}>السابق</button>
          {data.page} من {data.pages}<button type="button" className={button} disabled={data.page>=data.pages} onClick={()=>go(data.page+1)}>التالي</button></div>}
      </footer>
    </>}
  </section>;
}
