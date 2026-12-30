import { useEffect, useState } from 'react';
import { ArrowRight, Search } from 'lucide-react';
import { Modal } from '../common/Modal';
import { SearchableSelect } from '../common/SearchableSelect';
import { WorkLogCheck } from './WorkLogCheck';
import { accountAccessKey } from './accountAccess';
import { apiService } from '../../services/api';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { RbacService } from '../../services/rbacService';
import { matchesQuery } from '../../shared/search';
import { departmentsAtStation, departmentsOf, departmentOptionLabel, findDepartmentId } from '../../shared/departments';
import { stationGroupsOf, stationScope, stationsOf } from '../../shared/stations';
import { sourceLabels, type ManagementSource, type OversightRule } from '../../shared/managementReports';
import type { User } from '../../types';

const endpoint = '/api/v1/reports/oversight';
const btn = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const label = 'flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-1.5 text-sm text-slate-800 hover:bg-slate-50 has-checked:bg-slate-100 has-checked:font-semibold sm:pointer-fine:min-h-9 [&>input]:size-4 [&>input]:shrink-0';
const legend = 'text-sm font-bold text-slate-900';
const hint = 'text-xs leading-5 text-slate-600';
type Saved = OversightRule & { covered?: ManagementSource[]; member: boolean };
type Draft = Omit<OversightRule, 'id'|'enabled'|'version'|'supervisor'|'observerDepartment'>;
const flip = <T,>(items: T[], entry: T) => items.includes(entry) ? items.filter(item => item !== entry) : [...items, entry];
const sources = Object.keys(sourceLabels) as ManagementSource[];
const describe = (user: User) => [user.department, user.jobTitle, user.staffId].filter(Boolean).join(' · ');

export function ReportOversightDialog({ actor, users, initialUser, onClose }: {
  actor: User; users: User[]; initialUser?: User; onClose: () => void;
}) {
  const [chosen, setChosen] = useState(initialUser?.id);
  const [query, setQuery] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  if (actor.role !== 'SUPER_ADMIN' || !RbacService.hasPermission(actor, 'users.manage_roles_permissions')) return null;
  const candidates = users.filter(u => !u.deletedAt && u.role !== 'SUPER_ADMIN');
  const selected = candidates.find(u => u.id === chosen);
  const matches = candidates.filter(u => matchesQuery(query, u.fullName, u.fullNameEn, u.staffId, u.department));
  const leave = async (close: boolean) => {
    if (saving || (dirty && !await confirmDialog({ message: 'ستفقد تعديلات الإشراف غير المحفوظة. هل تريد المغادرة؟', focusCancel: true }))) return;
    setDirty(false);
    if (close) onClose();
    else setChosen(undefined);
  };
  return <Modal isOpen title="الإشراف الوظيفي" subtitle={selected?.fullName ?? 'صلاحيات التقارير حسب نطاق العمل'} maxWidth="4xl" onClose={() => void leave(true)}>
    {selected ? <Editor key={selected.id} user={selected} users={users} back={initialUser ? undefined : () => void leave(false)} close={() => void leave(true)}
      canCheck={RbacService.hasPermission(actor, 'system.settings') && RbacService.hasPermission(actor, 'users.view') && RbacService.canOpenScreen(actor, 'users')}
      saving={saving} setSaving={setSaving} dirty={dirty} setDirty={setDirty} /> :
      initialUser ? <p role="alert">لم يعد هذا الحساب متاحًا. أغلق النافذة وحدّث قائمة المستخدمين.</p> :
      <div className="space-y-3">
        <label className={legend} htmlFor="oversight-supervisor">اختيار المشرف</label>
        <div className="flex items-center gap-2 rounded-lg border border-slate-300 px-3 focus-within:ring-2 focus-within:ring-blue-600">
          <Search size={17} aria-hidden />
          <input id="oversight-supervisor" type="search" value={query} onChange={e => setQuery(e.target.value)}
            className="min-h-11 min-w-0 flex-1 bg-transparent text-sm" placeholder="ابحث بالاسم أو الرقم الوظيفي أو القسم" />
        </div>
        <p role="status" className={hint}>{!matches.length ? 'لا يوجد حساب مطابق.' : matches.length > 50 ?
          'أول 50 نتيجة. أضف جزءًا من الاسم لتضييق البحث.' : 'الحسابات المطابقة · ' + matches.length}</p>
        <ul className="max-h-[50dvh] divide-y divide-slate-200 overflow-y-auto">
          {matches.slice(0, 50).map(user => <li key={user.id}><button type="button" onClick={() => setChosen(user.id)}
            className="flex min-h-12 w-full flex-wrap items-center justify-between gap-1 px-2 py-2 text-start hover:bg-slate-50">
            <span className={legend}>{user.fullName}{!user.isActive && ' · موقوف'}</span><span className={hint}>{describe(user)}</span>
          </button></li>)}
        </ul>
      </div>}
  </Modal>;
}

function Editor({ user, users, back, close, saving, setSaving, dirty, setDirty, canCheck }: {
  user: User; users: User[]; back?: () => void; close: () => void; saving: boolean; setSaving: (v: boolean) => void;
  canCheck: boolean;
  dirty: boolean; setDirty: (v: boolean) => void;
}) {
  const [saved, setSaved] = useState<(Saved & { checkedMembership: string }) | null>();
  const [draft, change] = useState<Draft>();
  const [limited, setLimited] = useState(true);
  const [reload, setReload] = useState(0);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [employeeId, inspect] = useState('');
  const settings = apiService.getSettings();
  const offices = stationsOf(settings);
  const departments = departmentsOf(settings);
  const station = offices.find(s => s.id === user.stationId);
  const departmentId = findDepartmentId(user, departments);
  const department = station && departmentsAtStation(station.id, departments).find(d => d.id === departmentId);
  const member = !!user.isActive && !!department && !!station;
  const membership = JSON.stringify([member, station?.id, departmentId]);
  const employee = employeeId && users.find(u => u.id === employeeId && u.isActive && !u.deletedAt);
  const stationLimit = user.stationScopeIds == null ? null : stationScope(offices, user, stationGroupsOf(settings));
  const eligible = offices.filter(s => !stationLimit || stationLimit.has(s.id));
  const load = (record: Saved | null) => {
    setSaved(record && { ...record, checkedMembership: membership });
    change({ stations: record?.stations ?? [], departments: record?.departments ?? [], sources: record?.sources ?? [],
      annotate: !!record?.annotate, exportable: !!record?.exportable });
    setLimited(!record || !!record.departments.length);
    setDirty(false);
  };
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    apiFetch<{data:Saved|null}>(endpoint + '/' + encodeURIComponent(user.id), { cache: 'no-store', signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) load(result.data); })
      .catch(err => { if (!controller.signal.aborted) setError(err.message || 'تعذّر قراءة الإشراف.'); });
    return () => controller.abort();
  }, [user.id, reload]);
  const header = <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
    <p className="text-sm font-semibold text-slate-800">التبعية الإدارية · {station?.name || 'بلا محطة'} · {department?.name || 'قسم غير محدد'}</p>
    {back && <button type="button" className={btn} onClick={back} disabled={saving}><ArrowRight size={15} aria-hidden />تغيير المشرف</button>}
  </div>;
  if (!draft) return <div className="space-y-3">{header}{error ? <><p role="alert">{error}</p>
    <button type="button" className={btn} onClick={() => setReload(i => i + 1)}>إعادة المحاولة</button></> :
    <p role="status">جارٍ تحميل النطاق المحفوظ…</p>}</div>;
  const chosen = eligible.filter(s => draft.stations.includes(s.id));
  const available = new Set(chosen.flatMap(s => departmentsAtStation(s.id, departments).map(d => d.id)));
  const options = departments.filter(d => available.has(d.id));
  const targetDepartments = options.filter(d => !limited || draft.departments.includes(d.id));
  const selected = new Set(targetDepartments.map(d => d.id));
  const updated = (patch: Partial<Draft>) => { change({ ...draft, ...patch }); setDirty(true); setMessage(''); setError(''); };
  const removed = (saved?.covered || saved?.sources || []).filter(s => !draft.sources.includes(s));
  const invalid = !member || !chosen.length || !draft.sources.length || (limited && !targetDepartments.length);
  // Changes from another administrator can arrive while the draft is still open.
  // Keep the draft intact and stop using the original membership verdict after a move.
  const active = saved?.enabled && member && saved.observerDepartment === departmentId &&
    (saved.checkedMembership !== membership || saved.member);
  const missing = !chosen.length ? 'اختر محطة أو نقطة.' : limited && !targetDepartments.length ? 'اختر قسمًا أو حدّد كل الأقسام.' :
    !draft.sources.length ? 'اختر تقريرًا واحدًا على الأقل.' : '';
  const save = async (enabled: boolean) => {
    if (saving || (enabled ? invalid : !saved?.enabled)) return;
    if (!enabled && !await confirmDialog({ title: 'إيقاف الإشراف الوظيفي', message:
      'يتوقف وصول المشرف عبر هذا النطاق، وتبقى التقارير المشمولة محجوبة حتى إعادة تفعيلها. لن تتغيّر تبعيته الإدارية.', confirmLabel: 'إيقاف الإشراف', danger: true, focusCancel: true })) return;
    const data = enabled ? {
      ...draft, observerDepartment: departmentId, stations: chosen.map(s => s.id), departments: limited ? [...selected] : [],
    } : { observerDepartment: saved!.observerDepartment, stations: saved!.stations, departments: saved!.departments,
      sources: saved!.sources, annotate: saved!.annotate, exportable: saved!.exportable };
    setSaving(true);
    setError('');
    try {
      const result = await apiFetch<{ data: Saved }>(endpoint, { method: 'POST', json: {
        ...data, supervisor: user.id, version: saved?.version || 0, enabled,
      } });
      load(result.data);
      setMessage(enabled ? 'حُفظ نطاق الإشراف.' : 'أُوقف الإشراف.');
    } catch (err) { setError(err instanceof Error ? err.message : 'تعذّر حفظ الإشراف.'); }
    finally { setSaving(false); }
  };
  const shown = options.filter(d => matchesQuery(filter, d.name, departmentOptionLabel(d, departments, offices, users)));
  return <div className="space-y-4 text-sm">{header}
    {!member && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-900">يتطلّب التفعيل حسابًا نشطًا في قسم ومحطة صالحين. راجع بيانات الحساب أولًا.</p>}
    {saved?.enabled && member && !active && <p role="alert">توقّف التفويض السابق لتغيّر العضوية. راجع النطاق قبل حفظه بالقسم الحالي.</p>}
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
      <fieldset disabled={saving || !member} className="min-w-0 space-y-3 divide-y divide-slate-200">
        <fieldset><legend className={legend}>المحطات والنقاط</legend>
          <div className="grid max-h-40 grid-cols-2 gap-1 overflow-auto sm:grid-cols-3">
            {eligible.map(s => <label key={s.id} className={label}><input type="checkbox" checked={draft.stations.includes(s.id)}
              onChange={() => updated({ stations: flip(draft.stations, s.id) })} />{s.name}</label>)}
            {!eligible.length && <p className={hint}>لا توجد محطات ضمن نطاق الحساب.</p>}
          </div>
        </fieldset>
        <fieldset className="pt-3"><legend className={legend}>الأقسام المشمولة</legend>
          <label className={label}><input type="checkbox" checked={!limited} onChange={e => { setLimited(!e.target.checked); updated({}); }} />
            كل أقسام المحطات المختارة، بما فيها ما يضاف لاحقًا</label>
          {limited && (!chosen.length ? <p className={hint}>اختر محطة لإظهار أقسامها.</p> : <>
            {options.length > 8 && <input type="search" aria-label="بحث في الأقسام" placeholder="بحث في الأقسام" value={filter}
              className="min-h-11 w-full rounded-lg border border-slate-300 px-3" onChange={e => setFilter(e.target.value)} />}
            <div className="mt-1 grid max-h-44 grid-cols-1 gap-1 overflow-auto sm:grid-cols-2">
              {shown.map(d => <label key={d.id} className={label}><input type="checkbox" checked={selected.has(d.id)}
                onChange={() => updated({ departments: flip(draft.departments, d.id) })} />{departmentOptionLabel(d, departments, offices, users)}</label>)}
              {!shown.length && <p className={hint}>لا توجد أقسام مطابقة.</p>}
            </div>
          </>)}
        </fieldset>
        <fieldset className="pt-3"><legend className={legend}>التقارير</legend>
          <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">{sources.map(source =>
            <label key={source} className={label}><input type="checkbox" checked={draft.sources.includes(source)}
              onChange={() => updated({ sources: flip(draft.sources, source) })} />{sourceLabels[source]}</label>)}</div>
        </fieldset>
        <fieldset className="pt-3"><legend className={legend}>خيارات إضافية</legend>
          <label className={label}><input type="checkbox" checked={draft.exportable} onChange={e => updated({ exportable: e.target.checked })} />السماح بالتصدير والنسخ ضمن الصلاحيات</label>
          <label className={label}><input type="checkbox" checked={draft.annotate} onChange={e => updated({ annotate: e.target.checked })} />إضافة ملاحظات المتابعة</label>
        </fieldset>
      </fieldset>
      <aside aria-label="معاينة الإشراف" className="min-w-0 space-y-3 self-start break-words rounded-xl bg-slate-50 p-4 text-xs leading-5 text-slate-700 lg:sticky lg:top-0 lg:has-[details[open]]:static">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={legend}>معاينة الإشراف</h3>
          <span className={'rounded-full px-2 py-1 text-xs font-semibold ' + (active && !dirty ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-800')}>
            {dirty ? 'غير محفوظ' : !saved ? 'لم يُضبط' : active ? 'مفعّل' : 'متوقف'}</span>
        </div>
        <dl className="space-y-2">
          <div><dt className="font-bold">محطات المتابعة</dt><dd>{chosen.map(s => s.name).join('، ') || 'لم تُحدّد'}</dd></div>
          <div><dt className="font-bold">الأقسام</dt><dd>{limited ? targetDepartments.map(d => d.name).join('، ') || 'لم تُحدّد' : 'الكل في المحطات المختارة'}</dd></div>
          <div><dt className="font-bold">التقارير</dt><dd>{draft.sources.map(s => sourceLabels[s]).join('، ') || 'لم تُحدّد'}</dd></div>
        </dl>
        <p>{draft.exportable ? 'سماح مشروط بالتصدير' : 'دون تصدير'} · {draft.annotate ? 'مع ملاحظات' : 'دون ملاحظات'}</p>
        {draft.sources.includes('workLog') && <p>متابعة سجل العمل للقراءة. تتطلب قرارات الاعتماد والإرجاع والتصحيح صلاحيات مستقلة.</p>}
        {canCheck && user.isActive && <details className="border-t border-slate-200 pt-2">
          <summary className="min-h-11 cursor-pointer py-2 text-sm font-bold text-blue-800">فحص موظف</summary>
          {dirty || saving ? <p>احفظ التغييرات أولًا ليعكس الفحص نطاق الإشراف الجديد.</p> : <div className="space-y-2">
            <p>يفحص الخادم صلاحيات هذا الحساب المحفوظة على إنجاز جديد للموظف المختار.</p>
            <SearchableSelect label="الموظف المراد فحصه" aria-label="الموظف المراد فحصه" value={employeeId} onChange={inspect}
              className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm"
              searchPlaceholder="ابحث بالاسم أو القسم أو الرقم"
              options={[{ value:'', label:'اختر موظفًا', fixed:true }, ...users.filter(u => u.id !== user.id && u.isActive && !u.deletedAt).map(u=>({
                value:u.id, label:[u.fullName, offices.find(s=>s.id===u.stationId)?.name, u.staffId].filter(Boolean).join(' · '),
                keywords:[u.fullNameEn, u.department, departments.find(d=>d.id===u.departmentId)?.name].filter(Boolean).join(' ')
              }))]} />
            {employee && <WorkLogCheck reveal key={JSON.stringify([accountAccessKey(user), accountAccessKey(employee), saved?.version])}
              managerId={user.id} employeeId={employee.id}/>}
            {employeeId && !employee && <p role="status">لم يعد الموظف المحدّد متاحًا للفحص.</p>}
          </div>}
        </details>}
        {removed.length > 0 && <p className="text-amber-900">تبقى التقارير المستبعدة محجوبة حتى إعادة اختيارها · {removed.map(s => sourceLabels[s]).join('، ')}</p>}
        <p className="border-t border-slate-200 pt-2">يسري هذا النطاق بعد الحفظ ضمن أذونات كل مصدر. تبقى التبعية وصلاحيات البث كما هي. إيقاف الإشراف يحجب تقاريره حتى إعادة التفعيل.</p>
      </aside>
    </div>
    <div className="sticky -bottom-4 z-10 flex flex-wrap items-center gap-2 border-t border-slate-200 bg-white py-2 sm:-bottom-6">
      {error && <p role="alert" className="w-full text-rose-700">{error}</p>}
      {message && (!saved?.enabled || active) && <p role="status" className="w-full text-emerald-800">{message}</p>}
      {member && missing && !message && <p className={'w-full ' + hint}>{missing}</p>}
      <button type="button" disabled={saving || invalid || (!dirty && active)} onClick={() => void save(true)}
        className="min-h-11 rounded-lg bg-blue-700 px-4 font-bold text-white hover:bg-blue-800 disabled:opacity-50">
        {saving ? 'جارٍ الحفظ…' : saved && !saved.enabled ? 'إعادة تفعيل الإشراف' : 'حفظ الإشراف'}</button>
      <button type="button" className={btn} disabled={saving} onClick={close}>{dirty ? 'إلغاء' : 'إغلاق'}</button>
      {saved?.enabled && <button type="button" className={btn + ' ms-auto text-rose-700'} disabled={saving || dirty} onClick={() => void save(false)}>إيقاف الإشراف</button>}
    </div>
  </div>;
}
