import { useEffect, useState } from 'react';
import { Modal } from '../common/Modal';
import { SearchableSelect } from '../common/SearchableSelect';
import { apiFetch } from '../../services/http';
import {
  affiliationPath, effectiveDecision, type AffiliationKind, type AffiliationOptions, type AffiliationHistory,
} from '../../shared/administrativeAffiliation';
import type { User } from '../../types';

const field = 'block min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900';
const hint = 'text-sm leading-6 text-slate-600';

export default function AdministrativeAffiliationDialog({ users, onClose }: { users: User[]; onClose: () => void }) {
  const [options, setOptions] = useState<AffiliationOptions>();
  const [kind, setKind] = useState<AffiliationKind>('employee');
  const [id, setId] = useState('');
  const [history, setHistory] = useState<AffiliationHistory>();
  const [from, setFrom] = useState('');
  const [station, setStation] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [reload, refresh] = useState(0);
  const clear = () => {
    setStation(undefined);
    setMessage('');
    setError('');
    setHistory(undefined);
  };
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    apiFetch<{ data: AffiliationOptions }>(affiliationPath, { signal, cache: 'no-store' })
      .then(({ data }) => {
        if (signal.aborted) return;
        setOptions(data);
        setFrom(data.today);
      })
      .catch(e => { if (!signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [reload]);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const { signal } = controller;
    apiFetch<{ data: AffiliationHistory }>(affiliationPath + '/' + kind + '/' + encodeURIComponent(id), { signal, cache: 'no-store' })
      .then(({ data }) => { if (!signal.aborted) setHistory(data); })
      .catch(e => { if (!signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [id, kind, reload]);

  const employee = kind === 'employee';
  const subjects = employee
    ? users.filter(u => !u.deletedAt).map(u => ({ value: u.id, label: u.fullName, keywords: u.staffId }))
    : options?.departments.map(d => ({ value: d.id, label: d.name })) || [];
  const person = employee && users.find(u => u.id === id && !u.deletedAt);
  const location = person && options?.stations.find(s => s.id === person.stationId);
  const fallback = employee ? 'اتباع تبعية القسم المعتمدة' : 'بلا تبعية إدارية معتمدة';
  const decision = history && effectiveDecision(history.history, from);
  const changed = !!history && !!from && station !== undefined && (decision?.station || '') !== station && subjects.some(item => item.value === id);
  const save = async () => {
    if (!changed || !history || saving) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const result = await apiFetch<{ data: AffiliationHistory }>(affiliationPath, {
        method: 'POST', json: { kind, id, from, station, version: history.version },
      });
      setHistory(result.data);
      setMessage('حُفظ قرار التبعية الإدارية.');
    } catch (e) {
      setHistory(undefined);
      setError(e instanceof Error ? e.message : 'تعذّر حفظ التبعية.');
    } finally {
      setSaving(false);
    }
  };

  return <Modal isOpen title="التبعية الإدارية" subtitle="تنظيم التقارير دون نقل الموظف أو تغيير صلاحياته ومحطة البث"
    onClose={() => { if (!saving) onClose(); }}>
    <div dir="rtl" className="min-w-0 space-y-4 text-sm text-slate-900">
      {!options && !error && <p role="status">جارٍ تحميل المحطات والأقسام…</p>}
      {error && <p role="alert">{error} <button type="button" className="min-h-11 font-bold underline"
        onClick={() => { clear(); refresh(n => n + 1); }}>إعادة التحميل</button></p>}
      {options && <fieldset disabled={saving} className="min-w-0 space-y-3">
        <label className="block">نطاق القرار
          <select className={field} value={kind} onChange={e => { clear(); setId(''); setKind(e.target.value as AffiliationKind); }}>
            <option value="employee">موظف محدّد</option><option value="department">قسم</option>
          </select>
        </label>
        <SearchableSelect key={kind} aria-label={employee ? 'الموظف' : 'القسم'} label={employee ? 'الموظف' : 'القسم'} className={field} value={id}
          options={[{ value: '', label: employee ? 'اختر الموظف' : 'اختر القسم', fixed: true }, ...subjects]}
          onChange={value => { clear(); setId(value); }} />
        {person && <p className={hint}>محطة العمل الحالية · {location ? location.name : 'غير موثّقة'} · {person.department}</p>}
        {id && !history && !error && <p role="status">جارٍ تحميل سجل القرارات…</p>}
        {history && <>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label>يسري في <bdi>{options.zone}</bdi>
              <input type="date" className={field} value={from} onChange={e => { setFrom(e.target.value); setMessage(''); }} />
            </label>
            <label>المحطة الإدارية
              <select className={field} value={station ?? "__choose__"} onChange={e => { setStation(e.target.value); setMessage(''); }}>
                <option disabled value="__choose__">اختر القرار</option>
                <option value="">{fallback}</option>
                {options.stations.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          </div>
          <p className={hint}>القرار الساري للتاريخ المختار · {decision?.stationName || fallback}. يسبق قرار الموظف قرار القسم.
            يؤثر التاريخ السابق في تجميع السجلات منذ ذلك اليوم حتى القرار التالي.</p>
          <button type="button" className="min-h-11 rounded-lg bg-blue-700 px-4 font-bold text-white disabled:opacity-50"
            disabled={!changed || saving} onClick={() => void save()}>{saving ? 'جارٍ الحفظ…' : 'اعتماد التبعية'}</button>
          {message && <p role="status">{message}</p>}
          <h3 className="font-bold">سجل القرارات</h3>
          {!history.history.length ? <p className={hint}>لا قرارات سابقة.</p> :
            <ol className="max-h-44 divide-y divide-slate-200 overflow-auto">
              {history.history.slice().reverse().map((entry, index) => <li key={history.version - index} className="py-2">
                <bdi>{entry.from}</bdi> · {entry.stationName || fallback}
                <span className="block text-xs text-slate-600">سُجّل في {new Date(entry.recordedAt).toLocaleString('ar', { timeZone: options.zone, calendar: 'gregory' })}</span>
              </li>)}
            </ol>}
        </>}
      </fieldset>}
    </div>
  </Modal>;
}
