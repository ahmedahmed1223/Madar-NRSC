import { useState } from 'react';
import { Modal } from '../common/Modal';
import { bridgePath, cgCommand, type CgStation, type CgUrgentTimingValue, useCgCommand, useCgQuery } from './cgApi';
import { CgError, cgButton, cgInput, cgPanel, cgPrimary } from './CgControls';

interface Timing {
  revision: string;
  intervalSeconds: number;
  repeats: number;
  totalSeconds: number;
  exitGapSeconds: number;
  mode: string;
  repeatMode: string;
  canEdit: boolean;
  bounds: Record<string, { minimum: number; maximum: number }>;
}
const fields = [
  ['interval', 'intervalSeconds', 'مدة عرض الخبر بالثواني'],
  ['repeats', 'repeats', 'مرات التكرار'],
  ['total', 'totalSeconds', 'المدة القصوى للدورة بالثواني'],
  ['gap', 'exitGapSeconds', 'الفاصل في نمط الخروج'],
] as const;
const modes = [
  ['text', 'تحديث النص'],
  ['exit', 'خروج قبل الخبر'],
  ['auto_hide', 'إخفاء بعد الخبر'],
] as const;
const orders = [['cycle', 'إعادة الجدول كاملًا'], ['item', 'تكرار كل خبر على حدة']] as const;

export function CgUrgentTiming({ station, canAir }: { station: CgStation; canAir: boolean }) {
  const [open, setOpen] = useState(false);
  const timing = useCgQuery<Timing>(open ? bridgePath(station.id, '/urgent/timing') : null);
  const command = useCgCommand();
  const data = timing.data;
  const editable = Boolean(data?.canEdit && canAir && !timing.error);
  const save = (field: string, value: number | string) => command.run(async () => {
    if (!editable) return;
    try {
      await cgCommand(station.id, '/urgent/timing', { action: 'save', field, revision: data?.revision,
        ...(typeof value === 'number' ? { number: value } : { option: value }) });
    } finally { await timing.refresh(); }
  });
  return <details className={cgPanel} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="min-h-11 cursor-pointer font-bold">إعدادات توقيت العواجل</summary>
    <CgError error={timing.error || command.error} />
    {timing.pending && <p role="status">جارٍ تحميل التوقيت…</p>}
    {data && <div className="grid gap-3 sm:grid-cols-2">
      {fields.map(([field, key, label]) => {
        const range = data.bounds[field];
        return <form key={key + data.revision} className="grid gap-2" onSubmit={event => {
          event.preventDefault();
          void save(field, Number(new FormData(event.currentTarget).get('number')));
        }}>
          <label className="grid gap-1 text-sm">{label}<input className={cgInput} type="number" name="number" defaultValue={data[key]} required
            min={range?.minimum} max={range?.maximum} readOnly={!editable} /></label>
          {editable && <button className={cgButton} disabled={command.busy}>حفظ {label}</button>}
        </form>;
      })}
      {([['mode', 'mode', 'نمط العرض الافتراضي', modes], ['order', 'repeatMode', 'ترتيب التكرار', orders]] as const).map(([field, key, label, options]) =>
        <form className="grid gap-2" key={key + data.revision} onSubmit={event => {
          event.preventDefault();
          void save(field, String(new FormData(event.currentTarget).get('option')));
        }}>
          <label className="grid gap-1 text-sm">{label}
            <select name="option" className={cgInput} disabled={!editable} defaultValue={data[key]}>
              {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>
          {editable && <button className={cgButton} disabled={command.busy}>حفظ {label}</button>}
        </form>)}
    </div>}
  </details>;
}

export function CgUrgentRowTiming({ title, initial, busy, stale, error, onClose, onSave }: {
  title: string; initial?: CgUrgentTimingValue; busy: boolean; stale: boolean; error?: string;
  onClose: () => void; onSave: (value: CgUrgentTimingValue) => void;
}) {
  const [timing, setTiming] = useState(initial ?? { mode: '', intervalSeconds: 0, repeats: 0 });
  return <Modal isOpen title="توقيت العاجل" subtitle={title} onClose={() => { if (!busy) onClose(); }}>
    <form className="space-y-3" onSubmit={event => { event.preventDefault(); if (!stale) onSave(timing); }}>
      <label className="grid gap-1">نمط العرض<select className={cgInput} value={timing.mode} onChange={event => setTiming({ ...timing, mode: event.target.value })}>
        <option value="">إعداد الجدول</option>{modes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label className="grid gap-1">مدة العرض بالثواني<input className={cgInput} type="number" min={0} max={3600} required
        value={Number.isFinite(timing.intervalSeconds) ? timing.intervalSeconds : ''} onChange={event => setTiming({ ...timing, intervalSeconds: event.target.valueAsNumber })} /></label>
      <label className="grid gap-1">مرات التكرار<input className={cgInput} type="number" min={0} max={99} required
        value={Number.isFinite(timing.repeats) ? timing.repeats : ''} onChange={event => setTiming({ ...timing, repeats: event.target.valueAsNumber })} /></label>
      <p className="text-sm text-slate-600">تُستخدم قيمة الجدول عند إدخال صفر.</p>
      <CgError error={error || (stale ? 'تغيّر جدول العواجل. افتح توقيت العاجل مجددًا.' : '')} />
      <button className={cgPrimary} disabled={busy || stale}>حفظ توقيت العاجل</button>
    </form>
  </Modal>;
}
