import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { confirmNamedChanges, describeNamedRows } from '../../services/dialogs';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { apiService } from '../../services/api';
import { newId } from '../../shared/ids';
import { bulletinTypeSettingsError, type BulletinTypeSettings } from '../../shared/bulletins';
import type { StoryFieldDefinition } from '../../shared/bulletinStoryFields';
import { MAX_TASK_CUSTOM_FIELDS, TASK_CUSTOM_FIELD_KINDS } from '../../shared/taskCustomization';
import { Modal } from '../common/Modal';

const names: Record<StoryFieldDefinition['kind'], string> = {
  text: 'نص قصير', longText: 'نص طويل', number: 'رقم', url: 'رابط', date: 'تاريخ', time: 'وقت',
  dateTime: 'تاريخ ووقت', select: 'قائمة اختيار', multiSelect: 'اختيار متعدد', checkbox: 'خانة تأكيد',
};
const input = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm disabled:bg-slate-100';
const button = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold disabled:opacity-50';
type Props = {
  typeId: string; typeName: string; initial: StoryFieldDefinition[]; busy: boolean; onClose: () => void;
  save: (build: () => BulletinTypeSettings, success: string) => Promise<boolean>;
};

export function BulletinFieldSettings({ typeId, typeName, initial, busy, save, onClose }: Props) {
  const [original] = useState(initial);
  const [fields, setFields] = useState(initial);
  const [error, setError] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const pending = busy || reviewing;
  const { dirty, confirmDiscard } = useUnsavedChangesGuard(JSON.stringify(fields) !== JSON.stringify(original));
  const close = async () => {
    if (!pending && await confirmDiscard()) onClose();
  };
  const moveFocus = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    moveFocus.current?.focus();
    moveFocus.current = null;
  }, [fields]);
  const update = (id: string, change: Partial<StoryFieldDefinition>) =>
    setFields(previous => previous.map(field => field.id === id ? { ...field, ...change } : field));

  function move(index: number, direction: number, trigger: HTMLButtonElement) {
    const target = index + direction;
    if (busy || target < 0 || target >= fields.length) return;
    const next = [...fields];
    [next[index], next[target]] = [next[target], next[index]];
    moveFocus.current = trigger;
    setFields(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || !dirty) return;
    setError('');
    const { changes, destructive } = describeNamedRows(
      original.map(field => ({ ...field, name: field.label })),
      fields.map(field => ({ ...field, name: field.label.trim() })),
      'حقل قصة',
      true,
    );
    setReviewing(true);
    try {
      if (!await confirmNamedChanges(changes, destructive)) return;
      const saved = await save(() => {
        const current = apiService.getSettings();
        let invalid: string | null = null;
        const clean = fields.map(field => ({
          ...field, label: field.label.trim(),
          options: ['select', 'multiSelect'].includes(field.kind) ? field.options?.map(value => value.trim()).filter(Boolean) : undefined,
        }));
        const patch = { bulletinStoryFields: { ...current.bulletinStoryFields, [typeId]: clean } };
        if (JSON.stringify(current.bulletinStoryFields?.[typeId] ?? []) !== JSON.stringify(original)) {
          invalid = 'غيّر مسؤول آخر حقول هذا النوع. أغلق النافذة وأعد فتحها لعرض أحدث نسخة.';
        } else invalid = bulletinTypeSettingsError({ ...current, ...patch }, current);
        if (invalid) { setError(invalid); throw new Error(invalid); }
        return patch;
      }, 'حُفظت حقول نوع القصة');
      if (saved) onClose();
      else setError(value => value || 'تعذّر حفظ الحقول. راجع الاتصال ثم أعد المحاولة.');
    } finally {
      setReviewing(false);
    }
  }

  return <Modal isOpen title={'حقول ' + typeName} maxWidth="lg" onClose={() => void close()}>
    <form className="grid gap-4" onSubmit={submit}>
      {fields.map((field, index) => {
        const persisted = original.some(old => old.id === field.id);
        return <fieldset key={field.id} disabled={pending} className="grid gap-2 rounded-lg border border-slate-200 p-3">
          <legend className="px-1 text-sm font-semibold">{field.label || 'حقل جديد'}{field.archived && ' (مؤرشف)'}</legend>
          <label className="grid gap-1 text-sm">اسم الحقل
            <input className={input} required maxLength={80} value={field.label} onChange={event => update(field.id, { label: event.target.value })} />
          </label>
          <label className="grid gap-1 text-sm">نوع البيانات
            <select className={input} disabled={persisted} value={field.kind} onChange={event => update(field.id, { kind: event.target.value as StoryFieldDefinition['kind'], options: undefined })}>
              {TASK_CUSTOM_FIELD_KINDS.map(kind => <option key={kind} value={kind}>{names[kind]}</option>)}
            </select>
          </label>
          {['select', 'multiSelect'].includes(field.kind) && <label className="grid gap-1 text-sm">الخيارات (خيار في كل سطر)
            <textarea className={input} rows={3} required value={(field.options || []).join('\n')} onChange={event => update(field.id, { options: event.target.value.split('\n') })} />
          </label>}
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={!!field.requiredForReview} onChange={event => update(field.id, { requiredForReview: event.target.checked })} />مطلوب عند الإرسال للمراجعة</label>
          <div className="flex flex-wrap items-center gap-2">
            {fields.length > 1 && [-1, 1].map(direction => {
              const label = `تحريك ${field.label || 'الحقل الجديد'} ${direction < 0 ? 'لأعلى' : 'لأسفل'}`;
              const Icon = direction < 0 ? ArrowUp : ArrowDown;
              return <button key={direction} type="button" title={label} aria-label={label}
                aria-disabled={busy || index + direction < 0 || index + direction >= fields.length}
                className={button + ' inline-grid min-w-11 place-items-center aria-disabled:opacity-40'}
                onClick={event => move(index, direction, event.currentTarget)}><Icon aria-hidden size={16} /></button>;
            })}
            <button type="button" className={button} onClick={() => persisted ? update(field.id, { archived: !field.archived }) : setFields(previous => previous.filter(item => item.id !== field.id))}>
              {persisted ? field.archived ? 'إعادة تفعيل الحقل' : 'أرشفة الحقل' : 'إزالة الحقل الجديد'}
            </button>
          </div>
        </fieldset>;
      })}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={pending || fields.length >= MAX_TASK_CUSTOM_FIELDS} className={button} onClick={() => setFields(previous => [...previous, { id: newId('bsf'), label: '', kind: 'text' }])}>إضافة حقل</button>
        <button type="button" disabled={pending} onClick={() => void close()} className={button}>إلغاء التعديلات</button>
        <button type="submit" disabled={pending || !dirty} className={button + ' bg-blue-700 text-white'}>حفظ الحقول</button>
      </div>
      {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
    </form>
  </Modal>;
}
