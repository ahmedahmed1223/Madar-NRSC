import { NoteTextEditor } from './NoteText';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { ListChecks, Maximize2, Minimize2, Plus, Save, Tag, X } from 'lucide-react';
import {
  PERSONAL_NOTE_ITEM_COUNT, PERSONAL_NOTE_ITEM_LIMIT,
  PERSONAL_NOTE_LABEL_COUNT, PERSONAL_NOTE_LABEL_LIMIT, PERSONAL_NOTE_TITLE_LIMIT, type PersonalNote,
} from '../../shared/personalWorkspace';
import { newId } from '../../shared/ids';
import type { PersonalNoteDraft } from './personalNotesModel';

export const noteAction = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50 pointer-fine:min-h-9';
export const noteSecondary = `${noteAction} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`;
export const notePrimary = `${noteAction} bg-blue-600 text-white hover:bg-blue-700`;
export const noteInput = 'block w-full min-w-0 rounded-lg border border-slate-300 bg-white p-2.5 text-base text-slate-900 sm:text-sm';

interface EditorProps {
  draft: PersonalNoteDraft;
  onChange(draft: PersonalNoteDraft): void;
  save(event: FormEvent): void;
  close(): void;
  busy: boolean;
  pending: boolean;
  localStatus: ReactNode;
  conflict?: { latest?: PersonalNote; useLatest(): void; keepCopy(): void };
}

export function PersonalNoteEditor({ draft, onChange, save, close, busy, pending, localStatus, conflict }: EditorProps) {
  const [expanded, setExpanded] = useState(false);
  const [tag, setTag] = useState('');
  const labelId = useId();
  const labels = draft.labels ?? [];
  const checklist = draft.checklist ?? [];
  const label = tag.trim().normalize('NFC');
  const canAddLabel = !!label && !labels.includes(label) && labels.length < PERSONAL_NOTE_LABEL_COUNT;
  const addLabel = () => {
    if (!canAddLabel) return;
    onChange({ ...draft, labels: [...labels, label] });
    setTag('');
  };
  const addItem = () => onChange({ ...draft, checklist: [...checklist, { id: newId('note-item'), checked: false, text: '' }] });

  return (
    <form onSubmit={save} onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        if (!busy && !pending && !conflict) event.currentTarget.requestSubmit();
      }
    }} className="midone-note-editor mx-auto max-w-[44rem] space-y-4">
      {localStatus}
      {conflict && (
        <section aria-label="مراجعة تعارض الملاحظة" className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
          <p role="alert" className="text-sm font-semibold text-amber-900">
            {conflict.latest ? 'تغيّرت هذه الملاحظة بعد بدء التحرير. تعديلاتك في الحقول أدناه.' : 'حُذفت الملاحظة أثناء التحرير. يمكنك حفظ تعديلاتك كملاحظة جديدة.'}
          </p>
          {conflict.latest && <div className="space-y-1 text-sm text-slate-800">
            <h2 className="font-semibold">النسخة الحالية · <span dir="auto">{conflict.latest.title}</span></h2>
            {conflict.latest.body && <p dir="auto" className="max-h-32 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{conflict.latest.body}</p>}
            {conflict.latest.labels?.length ? <p>الوسوم · {conflict.latest.labels.join('، ')}</p> : null}
            {conflict.latest.checklist?.length ? <ul className="list-disc space-y-0.5 ps-5">
              {conflict.latest.checklist.map(item => <li key={item.id}>{item.text} · {item.checked ? 'مكتمل' : 'غير مكتمل'}</li>)}
            </ul> : null}
          </div>}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={conflict.keepCopy} className={noteSecondary}>حفظ تعديلي كنسخة مستقلة</button>
            {conflict.latest && <button type="button" onClick={conflict.useLatest} className={noteSecondary}>فتح النسخة الحالية</button>}
          </div>
        </section>
      )}
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <label className="block space-y-1 text-sm font-semibold text-slate-800">
          العنوان
          <input dir="auto" className={`${noteInput} min-h-11`} value={draft.title} maxLength={PERSONAL_NOTE_TITLE_LIMIT} placeholder="عنوان الملاحظة" required
            onChange={event => onChange({ ...draft, title: event.target.value })} />
        </label>
        <NoteTextEditor body={draft.body} expanded={expanded} inputClass={noteInput} onChange={body => onChange({ ...draft, body })} />
        <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
          <span className="tabular-nums">{draft.body.trim() ? draft.body.trim().split(/\s+/).length : 0} كلمة</span>
          <button type="button" aria-pressed={expanded} className={`${noteAction} hover:bg-slate-100`} onClick={() => setExpanded(value => !value)}>
            {expanded ? <Minimize2 className="size-4" aria-hidden="true" /> : <Maximize2 className="size-4" aria-hidden="true" />}
            {expanded ? 'تصغير مساحة الكتابة' : 'توسيع مساحة الكتابة'}
          </button>
        </div>
        <div className="space-y-2 border-t border-slate-200 pt-3">
          <label htmlFor={labels.length < PERSONAL_NOTE_LABEL_COUNT ? labelId : undefined} className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
            <Tag className="size-4" aria-hidden="true" /> الوسوم
          </label>
          {labels.length > 0 && <ul aria-label="وسوم الملاحظة" className="flex flex-wrap gap-1.5">
            {labels.map(value => <li key={value} className="max-w-full">
              <button type="button" onClick={() => onChange({ ...draft, labels: labels.filter(item => item !== value) })}
                aria-label={`إزالة وسم ${value}`} className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg bg-blue-50 px-2.5 text-sm text-blue-900 hover:bg-blue-100">
                <span dir="auto" className="[overflow-wrap:anywhere]">{value}</span><X className="size-4 shrink-0" aria-hidden="true" />
              </button>
            </li>)}
          </ul>}
          {labels.length < PERSONAL_NOTE_LABEL_COUNT && <div className="flex items-center gap-2">
            <input id={labelId} dir="auto" className={`${noteInput} min-h-11`} value={tag} onChange={event => setTag(event.target.value)}
              maxLength={PERSONAL_NOTE_LABEL_LIMIT} onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); addLabel(); }
              }} placeholder="مثلاً متابعة النشرة" />
            <button type="button" disabled={!canAddLabel} onClick={addLabel} className={`${noteSecondary} shrink-0`}>إضافة وسم</button>
          </div>}
          {labels.length === PERSONAL_NOTE_LABEL_COUNT && <p className="text-xs text-slate-600">وصلت إلى الحد الأقصى للوسوم.</p>}
        </div>
        <div className="space-y-2 border-t border-slate-200 pt-3">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-800"><ListChecks className="size-4" aria-hidden="true" /> قائمة التحقق</h2>
          {checklist.length > 0 && <ul aria-label="بنود التحقق" className="space-y-2">
            {checklist.map((item, index) => <li key={item.id} className="flex items-center gap-1.5">
              <label className="grid size-11 shrink-0 cursor-pointer place-items-center">
                <input type="checkbox" className="size-4 accent-blue-700" aria-label={item.text ? `إكمال ${item.text}` : `إكمال البند ${index + 1}`}
                  checked={item.checked} onChange={event => onChange({ ...draft, checklist: checklist.map(entry => entry.id === item.id ? { ...entry, checked: event.target.checked } : entry) })} />
              </label>
              <input dir="auto" className={`${noteInput} min-h-11`} value={item.text} maxLength={PERSONAL_NOTE_ITEM_LIMIT}
                aria-label={`نص البند ${index + 1}`} placeholder="أدخل بندًا" required
                onChange={event => onChange({ ...draft, checklist: checklist.map(entry => entry.id === item.id ? { ...entry, text: event.target.value } : entry) })} />
              <button type="button" aria-label={`حذف البند ${index + 1}`} className={`${noteSecondary} min-w-11`}
                onClick={() => onChange({ ...draft, checklist: checklist.filter(entry => entry.id !== item.id) })}><X className="size-4" aria-hidden="true" /></button>
            </li>)}
          </ul>}
          {checklist.length < PERSONAL_NOTE_ITEM_COUNT && <button type="button" onClick={addItem} className={noteSecondary}>
            <Plus className="size-4" aria-hidden="true" /> إضافة بند
          </button>}
        </div>
        <label className="flex min-h-11 items-center gap-2 border-t border-slate-200 pt-2 text-sm font-semibold text-slate-800">
          <input type="checkbox" checked={draft.pinned} disabled={draft.archived} className="size-4 accent-blue-700"
            onChange={event => onChange({ ...draft, pinned: event.target.checked })} />
          إظهار الملاحظة في الملصقات
        </label>
        <div className="midone-note-editor-footer sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-white py-2">
          <button type="button" onClick={close} className={noteSecondary}>إغلاق</button>
          <button type="submit" disabled={busy || pending || !!conflict || !draft.title.trim() || checklist.some(item => !item.text.trim())} className={notePrimary}>
            <Save className="size-4" aria-hidden="true" /> {busy || pending ? 'بانتظار التأكيد' : 'حفظ الملاحظة'}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
