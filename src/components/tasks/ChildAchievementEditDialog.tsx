import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, apiFetch } from '../../services/http';

type Field = { id: string; label: string; kind: 'text' | 'longText'; required: boolean; value: string };
type EditData = { version: number; fields: Field[] };
type Props = { path: string; title: string; version: number; wasApproved: boolean; canSubmit: () => boolean; onClose: (refresh: boolean) => void;
  onSaved: () => void; onAccessLost: () => void };

const inputClass = 'w-full min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-600';
const secondary = 'min-h-11 rounded-lg border border-slate-300 px-3 font-semibold text-slate-700 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50';

export function ChildAchievementEditDialog({ path, title, version, wasApproved, canSubmit, onClose, onSaved, onAccessLost }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const alive = useRef(false);
  const writing = useRef(false);
  const prefix = useId();
  const [data, setData] = useState<EditData>();
  const [values, setValues] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);

  useEffect(() => {
    const node = dialog.current;
    alive.current = true;
    if (node && !node.open) node.showModal();
    return () => { alive.current = false; if (node?.open) node.close(); };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void apiFetch<EditData>(path, { signal: controller.signal, cache: 'no-store' }).then(result => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(result?.fields) || !Number.isSafeInteger(result.version)) throw new Error('Unexpected response');
      if (!canSubmit()) { onAccessLost(); return; }
      if (result.version !== version) {
        setStale(true);
        setError('تغيّر الإنجاز قبل فتحه. أغلق النافذة لعرض أحدث نسخة قبل التعديل.');
        return;
      }
      const fields = result.fields.filter(field => field.kind === 'text' || field.kind === 'longText');
      setData({ ...result, fields });
      setValues(Object.fromEntries(fields.map(field => [field.id, field.value])));
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && [401, 403, 404].includes(failure.status)) { onAccessLost(); return; }
      setError('تعذّر تحميل الحقول المتاحة للتعديل.');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  // Callbacks are guarded by the parent scope and must not re-trigger a private read on render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, retry, version]);

  const changed = Object.fromEntries((data?.fields ?? []).flatMap(field => {
    const value = values[field.id]?.trim() ?? '';
    return value === field.value.trim() ? [] : [[field.id, value]];
  }));
  const invalid = data?.fields.some(field => field.required && !values[field.id]?.trim());
  const ready = !!data && Object.keys(changed).length > 0 && !invalid && !!reason.trim() && !stale && !saving;

  const submit = async () => {
    if (!data || !ready || writing.current) return;
    if (!canSubmit()) { onAccessLost(); return; }
    writing.current = true;
    setSaving(true);
    setError('');
    try {
      const result = await apiFetch<{ success: boolean }>(path, { method: 'PATCH', json: {
        version: data.version, reason: reason.trim(), values: changed,
      } });
      if (!result?.success) throw new Error('Unconfirmed update');
      if (alive.current && canSubmit()) onSaved();
    } catch (failure) {
      if (!alive.current) return;
      if (!canSubmit() || (failure instanceof ApiError && [401, 403, 404].includes(failure.status))) {
        onAccessLost();
        return;
      }
      if (failure instanceof ApiError && failure.status === 409) {
        setStale(true);
        setError('تغيّر الإنجاز منذ فتحه. ما كتبته لا يزال هنا؛ راجعه ثم أعد فتح أحدث نسخة قبل الحفظ.');
      } else {
        setError(failure instanceof ApiError && [400, 422].includes(failure.status) ? failure.message
          : 'تعذّر تأكيد حفظ التعديل. احتُفظ بما كتبته في النافذة؛ لا يُعتبر التعديل محفوظًا.');
      }
    } finally {
      writing.current = false;
      if (alive.current) setSaving(false);
    }
  };

  return <dialog ref={dialog} aria-labelledby={prefix + '-title'} dir="rtl"
    className="m-auto max-h-[90dvh] w-[min(calc(100%-2rem),32rem)] max-w-[calc(100%-2rem)] overflow-auto rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-xl backdrop:bg-slate-950/60 sm:p-5"
    onCancel={event => { event.preventDefault(); if (!writing.current) onClose(stale); }}>
    <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <header>
        <h2 id={prefix + '-title'} className="text-lg font-bold">تعديل إنجاز القسم الفرعي</h2>
        <p className="mt-1 break-words text-sm text-slate-700">{title}</p>
      </header>
      {wasApproved && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
        بعد الحفظ يعود الإنجاز إلى «بانتظار الاعتماد». يجب اعتماده مرة أخرى بصلاحية مستقلة.
      </p>}
      {loading && <p role="status">جارٍ تحميل الحقول…</p>}
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {!loading && !data && !stale && <button type="button" className={secondary} onClick={() => setRetry(value => value + 1)}>إعادة المحاولة</button>}
      {data?.fields.length === 0 && <p className="text-sm text-slate-700">لا توجد حقول نصية متاحة للتعديل في هذا الإنجاز.</p>}
      {!!data?.fields.length && <fieldset disabled={saving} className="grid min-w-0 gap-3">
        {data.fields.map((field, index) => {
          const props = { id: prefix + '-field-' + index, className: inputClass, required: field.required,
            value: values[field.id] ?? '', onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
              setValues(previous => ({ ...previous, [field.id]: event.target.value })) };
          return <div key={field.id} className="grid min-w-0 gap-1 text-sm">
            <label htmlFor={props.id} className="break-words font-semibold">{field.label}</label>
            {field.kind === 'longText' ? <textarea {...props} rows={3} /> : <input {...props} type="text" />}
          </div>;
        })}
        <div className="grid gap-1 text-sm">
          <label htmlFor={prefix + '-reason'} className="font-semibold">سبب التعديل</label>
          <textarea id={prefix + '-reason'} rows={2} required maxLength={500} className={inputClass} value={reason}
            placeholder="مثال: غياب مدير القسم الفرعي" onChange={event => setReason(event.target.value)} />
        </div>
      </fieldset>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!ready} className="min-h-11 rounded-lg bg-blue-600 px-3 font-semibold text-white hover:bg-blue-700 focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50">
          {saving ? 'جارٍ الحفظ…' : 'حفظ التعديل'}
        </button>
        <button type="button" disabled={saving} onClick={() => onClose(stale)} className={secondary}>{stale ? 'إغلاق وتحديث القائمة' : 'إلغاء'}</button>
      </div>
    </form>
  </dialog>;
}
