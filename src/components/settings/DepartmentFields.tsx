import { GregorianDateField } from '../common/GregorianDateReadback';
import { SearchableSelect } from '../common/SearchableSelect';
import { Archive, ArchiveRestore, Trash2 } from 'lucide-react';
import { countLabel } from '../../shared/arabicPlural';
import { DEFAULT_DEPARTMENTS, isDepartmentEscalationDelay, MAX_DEPARTMENT_ESCALATION_MINUTES, REQUEST_DESKS, type Department } from '../../shared/departments';
import { stationPlacementLabel, type Station } from '../../shared/stations';
import { isWorkLogStarterFamily } from '../../shared/workLogTemplates';

const INPUT = 'w-full min-h-11 px-3 py-2 border border-slate-300 rounded-lg bg-white text-sm text-slate-900';
const USES = { one: 'سجل واحد', two: 'سجلان', few: 'سجلات', many: 'سجلاً' };

interface Props {
  department: Department;
  parents: Department[];
  stations: readonly Station[];
  availableStations: readonly Station[];
  people: readonly { id: string; fullName: string }[];
  compact: boolean;
  removable: boolean;
  uses: number;
  label: (d: Department) => string;
  patch: (id: string, changes: Partial<Department>) => void;
  toggleStation: (d: Department, stationId: string) => void;
  onRemove: () => void;
}

export function DepartmentFields({ department: d, parents, stations, availableStations, people, compact, removable, uses, label, patch, toggleStation, onRemove }: Props) {
  const invalidDelay = d.taskEscalationMinutes !== undefined && !isDepartmentEscalationDelay(d.taskEscalationMinutes);
  const placement = d.parentId
    ? 'department:' + d.parentId
    : d.stationIds?.length === 1 ? 'station:' + d.stationIds[0] : '';

  return <>
    <div className={compact ? "grid gap-3" : "grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_9.5rem] items-end"}>
      <div>
        <label htmlFor={`dept-name-${d.id}`} className="block text-xs font-bold text-slate-700 mb-1">
          اسم القسم {d.archived && <span className="text-amber-800">(مؤرشف)</span>}
        </label>
        <input id={`dept-name-${d.id}`} value={d.name} maxLength={60} required onChange={(e) => patch(d.id, { name: e.target.value })} className={INPUT} />
      </div>
      <div>
        <label htmlFor={`dept-parent-${d.id}`} className="block text-xs font-bold text-slate-700 mb-1">يتبع إداريًا</label>
        <select id={`dept-parent-${d.id}`} value={placement} onChange={(event) => {
          const value = event.target.value;
          if (value.startsWith('station:')) {
            patch(d.id, { parentId: undefined, stationIds: [value.slice('station:'.length)] });
          } else if (value.startsWith('department:')) {
            patch(d.id, { parentId: value.slice('department:'.length) });
          } else {
            patch(d.id, { parentId: undefined, stationIds: undefined });
          }
        }} className={INPUT}>
          <option value="">قسم رئيسي · نطاق عام أو عدة مواقع</option>
          <optgroup label="محطة أو نقطة مباشرة">
            {stations.map(station => <option key={station.id} value={'station:' + station.id}>
              {stationPlacementLabel(station.id, stations)}
            </option>)}
          </optgroup>
          <optgroup label="قسم أعلى">
            {parents.map(parent => <option key={parent.id} value={'department:' + parent.id}>{label(parent)}</option>)}
          </optgroup>
        </select>
      </div>
      <div>
        <label htmlFor={`dept-head-${d.id}`} className="block text-xs font-bold text-slate-700 mb-1">رئيس القسم</label>
        <SearchableSelect id={`dept-head-${d.id}`} label="رئيس القسم" searchLabel="البحث بين المرشحين للرئاسة" searchPlaceholder="ابحث باسم المرشّح" value={d.headUserId || ''} className={INPUT}
          options={[{value:'',label:'بلا رئيس محدد',fixed:true}, ...people.map(u => ({ value:u.id, label:u.fullName }))]}
          onChange={value => patch(d.id, { headUserId: value || undefined })} />
        <label htmlFor={`dept-deputy-${d.id}`} className="mt-2 block text-xs font-bold">بديل إداري مؤقت</label>
        <SearchableSelect id={`dept-deputy-${d.id}`} label="بديل إداري مؤقت" searchLabel="البحث بين البدلاء" searchPlaceholder="ابحث باسم البديل" className={INPUT} value={d.actingHead?.userId ?? ''}
          options={[{value:'',label:'بلا بديل',fixed:true}, ...people.filter(p => p.id !== d.headUserId).map(p => ({value:p.id,label:p.fullName}))]}
          onChange={value => patch(d.id, { actingHead: value ? { userId: value, until: d.actingHead?.until || '' } : undefined })} />
        {d.actingHead && <label className="mt-2 block text-xs">يتولى صلاحيات رئيس القسم حتى (بتوقيت الجهاز)
          <GregorianDateField className={INPUT} required type="datetime-local" value={d.actingHead.until
            ? new Date(Date.parse(d.actingHead.until) - new Date(d.actingHead.until).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''}
            onChange={event => patch(d.id, { actingHead: { userId: d.actingHead!.userId, until: event.target.value ? new Date(event.target.value).toISOString() : '' } })} />
        </label>}
      </div>
      <div className="flex gap-2 sm:justify-end">
        <button
          type="button"
          onClick={() => patch(d.id, { archived: d.archived ? undefined : true })}
          aria-label={d.archived ? `إعادة تفعيل قسم ${d.name}` : `أرشفة قسم ${d.name}`}
          title={d.archived ? 'إعادة تفعيل' : 'أرشفة'}
          className="min-h-11 px-3 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 text-slate-700 text-sm font-bold hover:bg-slate-50"
        >
          {d.archived ? <ArchiveRestore className="w-4 h-4" aria-hidden="true" /> : <Archive className="w-4 h-4" aria-hidden="true" />}
          <span>{d.archived ? 'إعادة' : 'أرشفة'}</span>
        </button>
        {removable && (
          <button type="button" onClick={onRemove} aria-label={`حذف قسم ${d.name}`} title="حذف (غير مستخدم)" className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-rose-700 hover:border-rose-200 hover:bg-rose-50">
            <Trash2 className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
    <div className="max-w-sm">
      <label htmlFor={`dept-work-type-${d.id}`} className="block text-xs font-bold text-slate-700 mb-1">نوع القسم لقوالب سجل العمل</label>
      <select id={`dept-work-type-${d.id}`} value={d.workLogType ?? (d.id !== 'photography' && isWorkLogStarterFamily(d.id) ? d.id : 'general')} onChange={(e) => {
        if (isWorkLogStarterFamily(e.target.value)) patch(d.id, { workLogType: e.target.value });
      }} className={INPUT}>
        <option value="general">عام</option>
        <option value="photography">التصوير</option>
        {DEFAULT_DEPARTMENTS.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
      </select>
    </div>
    <div className="max-w-sm">
      <label htmlFor={`dept-request-desk-${d.id}`} className="block text-xs font-bold text-slate-700 mb-1">اختصاص تنفيذ طلبات الأقسام</label>
      <select id={`dept-request-desk-${d.id}`} value={d.requestDeskId || ''}
        onChange={event => patch(d.id, { requestDeskId: event.target.value || undefined })} className={INPUT}>
        <option value="">تلقائي حسب نوع القسم</option>
        {REQUEST_DESKS.map(desk => <option key={desk.id} value={desk.id}>{desk.name}</option>)}
      </select>
      <p className="mt-1 text-xs text-slate-600">يخص محطات هذا القسم فقط. عند تعدد الأقسام المتخصصة يختار المرسل جهة التنفيذ.</p>
    </div>
    <div className="max-w-sm">
      <label htmlFor={`dept-escalation-${d.id}`} className="block text-xs font-bold text-slate-700 mb-1">مهلة تصعيد المهام العاجلة (بالدقائق)</label>
      <input id={`dept-escalation-${d.id}`} aria-describedby={`dept-escalation-hint-${d.id}`} className={INPUT} aria-invalid={invalidDelay || undefined}
        type="number" min={0} max={MAX_DEPARTMENT_ESCALATION_MINUTES} step={1}
        value={invalidDelay ? '' : d.taskEscalationMinutes ?? ''} placeholder={invalidDelay ? 'مهلة غير صالحة' : 'الإعداد العام'}
        onChange={event => patch(d.id, { taskEscalationMinutes: event.target.value === '' ? undefined : event.target.valueAsNumber })} />
      <p id={`dept-escalation-hint-${d.id}`} className="mt-1 text-xs text-slate-600">
        {invalidDelay
          ? 'القيمة المحفوظة غير صالحة. التصعيد متوقف حتى تصحيحها.'
          : 'اتركها فارغة لاستخدام الإعداد العام، أو أدخل ٠ لإيقاف التصعيد في هذا القسم. المهلة المخصصة ترسل تنبيهًا داخل مدار فقط.'}
      </p>
    </div>
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
      <div role="group" aria-label={`محطات قسم ${d.name}`} className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <span className="text-xs font-bold text-slate-600" aria-hidden="true">المحطات:</span>
        {availableStations.map((s) => (
          <label key={s.id} className="flex items-center gap-2 min-h-11 sm:min-h-9">
            <input type="checkbox" checked={!d.stationIds?.length || d.stationIds.includes(s.id)} onChange={() => toggleStation(d, s.id)} />
            {s.name}
          </label>
        ))}
        {!d.stationIds?.length && <span className="text-xs text-slate-500">{d.parentId ? 'يتبع محطات القسم الأعلى' : 'يشمل المحطات الجديدة أيضاً'}</span>}
        {d.parentId && !!d.stationIds?.length && <button type="button" className="min-h-11 px-2 font-bold text-blue-700" onClick={() => patch(d.id, { stationIds: undefined })}>استخدام محطات القسم الأعلى</button>}
      </div>
      <span className="ms-auto text-xs text-slate-500">{uses ? `مرتبط بـ ${countLabel(uses, USES)} ضمن الزملاء والمناوبات والطلبات والتكليفات` : 'غير مستخدم بعد'}</span>
    </div>
  </>;
}
