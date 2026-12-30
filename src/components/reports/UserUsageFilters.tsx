import { X } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { SearchableSelect } from '../common/SearchableSelect';
import { ALL_USAGE, USAGE_UNITS, type UsageFilters, type UsageSource, type UsageUnit } from '../../shared/userUsageReport';

type Directory = Pick<UsageSource,'stations'|'departments'|'employees'>;
export function UserUsageFilters({filters,setFilters,options,className}:{
  filters:UsageFilters; setFilters:Dispatch<SetStateAction<UsageFilters>>;
  options?:Directory; className:string;
}) {
  const selected = filters.stationIds ?? [];
  const changeStations = (ids:string[]) => setFilters(prev=>({
    ...prev, stationId:ALL_USAGE, stationIds:ids.length ? [...new Set(ids)] : undefined, employeeId:undefined,
  }));
  const choices = (items?:Directory['stations']) => (items || []).map(item=>({value:item.id,label:item.name}));
  return <>
    <div className="grid min-w-0 content-start gap-1 text-sm font-semibold">
      <label htmlFor="usage-stations">المحطة أو النقطة</label>
      <SearchableSelect id="usage-stations" key={selected.length} label="المحطة أو النقطة" searchLabel="البحث عن محطة أو نقطة" value="" onChange={id=>{
      if (id) changeStations([...selected,id]);
    }} className={className}
      options={[{value:'',label:selected.length?'إضافة محطة أو نقطة':'كل المحطات والنقاط المتاحة',fixed:true},
        ...choices(options?.stations).filter(o=>!selected.includes(o.value))]}/>
    </div>
    <div className="grid min-w-0 content-start gap-1 text-sm font-semibold">
      <label htmlFor="usage-department">القسم</label>
      <SearchableSelect id="usage-department" label="القسم" value={filters.departmentId} className={className}
      options={[{value:ALL_USAGE,label:'كل الأقسام المتاحة',fixed:true},...choices(options?.departments)]}
      onChange={id=>setFilters(prev=>({...prev,departmentId:id,employeeId:undefined}))}/>
    </div>
    <div className="grid min-w-0 content-start gap-1 text-sm font-semibold">
      <label htmlFor="usage-employee">الموظف</label>
      <SearchableSelect id="usage-employee" label="الموظف" value={filters.employeeId || ''} className={className}
      options={[{value:'',label:'كل الحسابات في النطاق',fixed:true},...choices(options?.employees)]}
      onChange={id=>setFilters(prev=>({...prev,employeeId:id || undefined}))}/>
    </div>
    <label className="grid gap-1 self-end text-sm font-semibold">وحدة النشاط
      <select className={className} value={filters.unit || ''} onChange={e=>{
        const unit = e.target.value as UsageUnit;
        setFilters(prev=>({...prev,unit:unit || undefined}));
      }}>
        <option value="">كل الوحدات المتاحة</option>
        {Object.entries(USAGE_UNITS).map(([key,name])=><option key={key} value={key}>{name}</option>)}
      </select>
    </label>
    <div className="flex flex-wrap items-center gap-2 text-sm sm:col-span-2">
      <span className="font-semibold">النطاق · {selected.length || options?.stations.length || 0} محطة أو نقطة</span>
      {selected.map(id=>{
        const label = options?.stations.find(o=>o.id===id)?.name || 'محطة';
        return <button key={id} type="button" className="inline-flex min-h-10 items-center gap-2 rounded-lg border px-3 text-sm"
          aria-label={'إزالة '+label} onClick={()=>changeStations(selected.filter(s=>s!==id))}>
          <X size={14} aria-hidden />{label}
        </button>;
      })}
      {selected.length>0 && <button type="button" onClick={()=>changeStations([])} className="min-h-10 underline">كل المحطات</button>}
    </div>
  </>;
}
