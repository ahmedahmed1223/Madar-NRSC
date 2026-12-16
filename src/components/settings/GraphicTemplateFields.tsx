import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { GRAPHIC_FIELD_MAX, type GraphicFieldType } from '../../shared/bulletins';

export type GraphicInput = {name:string;type:GraphicFieldType};
const types: Record<GraphicFieldType,string> = {
  text:'نص قصير', long:'نص طويل', number:'رقم', date:'تاريخ', time:'وقت', url:'رابط',
};

const control = 'inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-35 sm:size-9';

export function GraphicTemplateFields({ fields, change, busy }: {
  fields: GraphicInput[]; change: (next: GraphicInput[]) => void; busy: boolean;
}) {
  const move = (index: number, delta: number) => {
    const next = fields.slice();
    next.splice(index + delta, 0, ...next.splice(index, 1));
    change(next);
  };
  return <fieldset disabled={busy} className="min-w-0 space-y-2 sm:col-span-2">
    <legend className="text-sm font-bold text-slate-900">حقول الشارة</legend>
    <p className="text-xs text-slate-600">{fields.length
      ? 'تظهر الحقول بهذا الترتيب في محرّر القصة. تحتفظ الشارات السابقة بنصوصها.'
      : 'تظهر مساحة نص حر حتى تضيف حقولًا.'}</p>
    {fields.map((value,i) => <div className="flex min-w-0 flex-wrap items-center gap-1" key={i}>
      <span className="w-4 text-center text-xs tabular-nums text-slate-600">{i+1}</span>
      <input aria-label={'اسم حقل الشارة ' + (i+1)} required maxLength={80} value={value.name}
        onChange={e=>change(fields.map((v,j)=>i===j ? {...v,name:e.target.value} : v))}
        className="min-h-11 min-w-0 grow basis-[85%] rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 sm:min-h-9 sm:basis-36" />
      <select aria-label={'نوع حقل الشارة ' + (i+1)} value={value.type}
        onChange={e=>change(fields.map((v,j)=>i===j ? {...v,type:e.target.value as GraphicFieldType} : v))}
        className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 sm:min-h-9 sm:max-w-36">
        {Object.entries(types).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select>
      <button type="button" className={control} disabled={!i} title="تحريك لأعلى" aria-label={'رفع الحقل ' + (i+1)} onClick={()=>move(i,-1)}><ArrowUp size={16}/></button>
      <button type="button" className={control} disabled={i===fields.length-1} title="تحريك لأسفل" aria-label={'خفض الحقل ' + (i+1)} onClick={()=>move(i,1)}><ArrowDown size={16}/></button>
      <button type="button" className={control} title="إزالة الحقل" aria-label={'إزالة الحقل ' + (i+1)} onClick={()=>change(fields.filter((_,j)=>j!==i))}><Trash2 size={16}/></button>
    </div>)}
    <button type="button" disabled={fields.length>=GRAPHIC_FIELD_MAX}
      className="inline-flex min-h-11 items-center gap-1 rounded-lg px-1 text-sm font-semibold text-blue-700 hover:underline disabled:opacity-50 sm:min-h-9"
      onClick={e=>{
        const parent=e.currentTarget.closest('fieldset');
        change([...fields,{name:'',type:'text'}]);
        requestAnimationFrame(()=>parent?.querySelectorAll('input')[fields.length]?.focus());
      }}><Plus size={16}/>إضافة حقل للشارة</button>
  </fieldset>;
}
