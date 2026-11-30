import { useEffect, useState } from 'react';
import type { WorkLogField, WorkLogTemplate } from '../../shared/workLogTemplates';
import { request, type Config, type Data } from '../tasks/WorkLogPanel';
import { GENERAL_INPUT as input } from './SettingsNav';
import { notify } from '../../services/notify';

const button = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 font-semibold hover:bg-slate-50 disabled:opacity-50';
const kinds: Record<WorkLogField['kind'], string> = {
  text: 'نص', number: 'رقم', date: 'تاريخ', choice: 'قائمة منسدلة',
  multiChoice: 'اختيار متعدد', checkbox: 'مربع تحديد', attachment: 'معرّف مرفق من المكتبة',
};

export function WorkLogSettings() {
  const [data, setData] = useState<Data | null>(null);
  const [editing, setEditing] = useState<Config | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void request<Data>().then(value => { if (active) setData(value); }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);
  async function save(configuration: Config) {
    setBusy(true);
    setError('');
    try {
      await request('/configuration', configuration, 'PUT');
      setData(await request<Data>());
      notify({ type: 'success', message: 'حُفظت إعدادات سجل العمل.' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'تعذّر حفظ إعدادات سجل العمل.';
      setError(message);
    } finally {
      setBusy(false);
    }
  }
  const patchTemplate = (index: number, value: WorkLogTemplate) =>
    setEditing(current => current && ({ ...current, templates: current.templates.map((item, i) => i === index ? value : item) }));
  return <div className="grid gap-4 text-sm">
    <header>
      <h1 className="text-xl font-bold">إعدادات سجل العمل</h1>
      <p className="mt-2 text-slate-600">اضبط مهلة التسجيل وصمّم أنواع الإنجازات والحقول وقواعد الاعتماد لكل قسم متاح.</p>
    </header>
    {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-800">{error}</p>}
    {!data && !error && <p role="status">جارٍ تحميل الإعدادات…</p>}
    {data?.manageable.length ? <section className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="font-bold">نماذج الأقسام</h2>
      <label>اختر القسم<select className={input} value={editing?.departmentId || ''}
        onChange={event => setEditing(data.manageable.find(item => item.departmentId === event.target.value) ?? null)}>
        <option value="">اختر</option>{data.manageable.map(item => <option key={item.departmentId} value={item.departmentId}>{item.name}</option>)}
      </select></label>
      {editing && <form className="grid gap-3" onSubmit={event => {
        event.preventDefault(); void save(editing);
      }}>
        <label className="max-w-xs">فترة السماح بالأيام<input className={input} required type="number" min={0} max={90} value={Number.isNaN(editing.graceDays) ? '' : editing.graceDays}
          onChange={event => setEditing({ ...editing, graceDays: event.target.valueAsNumber })} /></label>
        <p className="text-slate-600">صفر يعني أن التسجيل متاح في يوم العمل نفسه فقط.</p>
        {editing.templates.map((template, index) => <fieldset key={template.id} className="grid gap-3 rounded-lg border border-slate-200 p-3">
          <legend>نوع الإنجاز</legend>
          <label>الاسم<input className={input} required value={template.title} onChange={event => patchTemplate(index, { ...template, title: event.target.value })} /></label>
          <label><input type="checkbox" checked={template.reviewRequired}
            onChange={event => patchTemplate(index, { ...template, reviewRequired: event.target.checked })} /> يتطلب اعتماداً</label>
          {template.fields.map((field, i) => {
            const patch = (value: Partial<WorkLogField>) => patchTemplate(index, { ...template,
              fields: template.fields.map((old, j) => j === i ? { ...old, ...value } : old) });
            return <div key={field.id} className="grid gap-2 border-t pt-2 sm:grid-cols-2">
              <label>اسم الحقل<input className={input} required value={field.label} onChange={event => patch({ label: event.target.value })} /></label>
              <label>نوع الحقل<select className={input} value={field.kind} onChange={event => patch({ kind: event.target.value as WorkLogField['kind'] })}>
                {Object.entries(kinds).map(([kind, name]) => <option key={kind} value={kind}>{name}</option>)}
              </select></label>
              {['choice', 'multiChoice'].includes(field.kind) && <label>الخيارات، مفصولة بفاصلة
                <input className={input} required value={field.options?.join('،') ?? ''}
                  onChange={event => patch({ options: event.target.value.split('،') })} />
              </label>}
              <label><input type="checkbox" checked={!!field.required} onChange={event => patch({ required: event.target.checked })} /> مطلوب</label>
              <button type="button" className={button} disabled={template.fields.length <= 1}
                onClick={() => patchTemplate(index, { ...template, fields: template.fields.filter(item => item.id !== field.id) })}>إزالة الحقل</button>
            </div>;
          })}
          <button type="button" className={button} onClick={() => patchTemplate(index, { ...template,
            fields: [...template.fields, { id: crypto.randomUUID(), label: '', kind: 'text' }] })}>إضافة حقل</button>
          <button type="button" className={button} disabled={editing.templates.length <= 1}
            onClick={() => setEditing({ ...editing, templates: editing.templates.filter(item => item.id !== template.id) })}>إزالة النوع</button>
        </fieldset>)}
        <button type="button" className={button} onClick={() => setEditing({ ...editing, templates: [...editing.templates, {
          id: crypto.randomUUID(), title: '', reviewRequired: false, fields: [{ id: 'summary', label: 'ملخص الإنجاز', kind: 'text', required: true }],
        }] })}>إضافة نوع إنجاز</button>
        <button className="min-h-11 justify-self-start rounded-lg bg-blue-600 px-4 font-bold text-white hover:bg-blue-700 disabled:opacity-50" disabled={busy}>حفظ الإعدادات</button>
      </form>}
    </section> : data && <p role="status">لا توجد أقسام متاحة لإدارة النماذج.</p>}
  </div>;
}
