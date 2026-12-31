import { useState } from 'react';
import type { HrScope } from '../../shared/hrLeavePolicy';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { arabicDate } from '../../shared/dates';
import { hrButton, hrField, hrLabel, hrPanel, hrPrimary, hrScopeQuery, HrEmpty, HrState, useHrRead, type HrEmployee } from './hrUi';

export function HrPeoplePanel({scope,stamp,canEdit,onDirty}: {scope:HrScope;stamp:string;canEdit:boolean;onDirty:(value:boolean)=>void}) {
  const data=useHrRead<{rows:HrEmployee[];partial:boolean}>('/api/v1/hr/employees?'+hrScopeQuery(scope),stamp);
  const [search,setSearch]=useState(''),[editing,setEditing]=useState<HrEmployee>(),[skills,setSkills]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const rows=(data.data?.rows??[]).filter(row=>[row.name,row.staffId,row.jobTitle,...row.skills].join(' ').toLocaleLowerCase('ar').includes(search.trim().toLocaleLowerCase('ar')));
  function edit(row:HrEmployee){setEditing(row);setSkills(row.skills.join('\n'));setError('');onDirty(false);}
  async function save() {
    if(!editing||busy)return;
    const values=[...new Set(skills.split('\n').map(s=>s.trim()).filter(Boolean))];
    if(values.length>30||values.some(value=>value.length>100)){setError('أدخل حتى 30 مهارة، بحد أقصى 100 حرف للمهارة.');return;}
    if(!await confirmDialog({title:'حفظ المهارات المهنية',message:'تحديث الملف المهني للموظف '+editing.name+'؛ لا يغيّر الحساب أو صلاحياته.',confirmLabel:'حفظ',focusCancel:true}))return;
    setBusy(true);setError('');
    try{await apiFetch('/api/v1/hr/employees/'+encodeURIComponent(editing.id),{method:'PUT',json:{stationId:scope.stationId,departmentId:scope.departmentId,revision:editing.profileRevision,skills:values}});onDirty(false);setEditing(undefined);data.refresh();}
    catch(error){setError(error instanceof Error?error.message:'تعذر حفظ الملف.');}finally{setBusy(false);}
  }
  return <HrState {...data}>
    {data.data&&<section aria-label="الموظفون" className={hrPanel+' grid gap-3'}>
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-lg font-bold text-slate-900">ملفات الموظفين</h2><p className="text-sm text-slate-600">الملف المهني مرتبط بحساب مدار الحالي، دون نسخ الهوية أو الصلاحيات.</p></div><label className={hrLabel+' w-full sm:max-w-xs'}>بحث عن اسم أو مهارة<input className={hrField} type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>
      {data.data.partial&&<p role="status" className="text-sm text-amber-900">عرض جزئي؛ اختر قسمًا أصغر للاطلاع على جميع السجلات.</p>}
      {!rows.length?<HrEmpty title={search.trim()?"لا توجد نتائج مطابقة":"لا توجد ملفات في هذا النطاق"} action={search.trim()?<button type="button" className={hrButton} onClick={()=>setSearch("")}>مسح البحث</button>:undefined}>{search.trim()?"جرّب اسمًا أو مهارة أخرى.":"اختر قسمًا آخر من نطاق المحطات المصرّح به."}</HrEmpty>:<ul className="divide-y divide-slate-200">{rows.map(row=><li key={row.id} className="grid min-w-0 gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="min-w-0"><p className="break-words font-bold text-slate-900">{row.name}</p><p className="break-words text-sm text-slate-600">{row.jobTitle||'المسمى غير محدد'}{row.staffId&&<> · <bdi>{row.staffId}</bdi></>}</p><p className="mt-1 break-words text-sm">{row.skills.length?'المهارات: '+row.skills.join(' · '):'المهارات غير مهيأة'}</p>
          {row.affiliations.length>0&&<details className="mt-1 text-sm text-slate-600"><summary className="cursor-pointer min-h-11 flex items-center">سجل الانتساب المصرّح بعرضه ({row.affiliations.length})</summary><ul className="border-s border-slate-200 ps-3">{row.affiliations.map((a,i)=><li key={i} className="py-1">{a.stationName??a.stationId} · {a.departmentName??a.departmentId} · {arabicDate(a.recordedAt.slice(0,10))} · {a.kind==='effective_change'?'تغيير فعلي':a.kind==='observed_before_change'?'النطاق السابق عند التغيير':'تسجيل مهني'}</li>)}</ul>{row.affiliationsPartial&&<p>السجل جزئي؛ يعرض أحدث 500 ملاحظة فقط.</p>}<p className="text-xs">ليس تاريخ تعيين أو حضور، ولا توجد افتراضات للفترة السابقة.</p></details>}</div>
        {canEdit&&<button type="button" className={hrButton+' self-start'} disabled={busy||!!editing} onClick={()=>edit(row)}>تعديل المهارات</button>}
        {editing?.id===row.id&&<div className="grid min-w-0 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
          <label className={hrLabel}>المهارات المهنية (مهارة في كل سطر)<textarea className={hrField+' min-h-28 py-2'} rows={5} value={skills} disabled={busy} onChange={e=>{setSkills(e.target.value);onDirty(true)}}/></label>
          {error&&<p role="alert" className="text-sm text-amber-900">{error}</p>}
          <div className="flex flex-wrap gap-2"><button type="button" className={hrPrimary} disabled={busy} onClick={()=>void save()}>حفظ المهارات</button><button type="button" className={hrButton} disabled={busy} onClick={()=>{setEditing(undefined);onDirty(false)}}>إلغاء</button></div>
        </div>}
      </li>)}</ul>}
    </section>}
  </HrState>;
}
