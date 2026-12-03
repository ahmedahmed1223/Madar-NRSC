import { useState } from 'react';
import { ClipboardList } from 'lucide-react';
import { Modal } from '../common/Modal';
import { TASK_RECURRENCE_LABELS } from '../../shared/taskScheduling';
import { matchesQuery } from '../../shared/search';
import type { TaskCategoryDef, TaskTemplateDef } from '../../shared/taskCustomization';

const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-800 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50';
const input = 'min-h-11 w-full rounded-lg border border-slate-300 p-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-700';

export function TaskTemplatePicker({ templates, categories, onApply }: {
  templates: readonly TaskTemplateDef[]; categories: readonly TaskCategoryDef[]; onApply: (template: TaskTemplateDef) => void | Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [selected, setSelected] = useState('');
  const matched = templates.filter(template => (!categoryId || template.categoryId === categoryId) &&
    matchesQuery(query, template.name, template.title, template.description));
  const chosen = matched.find(template => template.id === selected);
  return <>
    <button type="button" className={button + ' mt-2'} onClick={() => setOpen(true)} aria-haspopup="dialog">
      <ClipboardList size={16} aria-hidden="true" /> اختيار قالب مهمة
    </button>
    <Modal isOpen={open} title="اختيار قالب مهمة" onClose={() => setOpen(false)} maxWidth="lg">
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm font-semibold">بحث القوالب
            <input type="search" className={input} value={query} onChange={event => setQuery(event.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-semibold">تصنيف القالب
            <select className={input} value={categoryId} onChange={event => setCategoryId(event.target.value)}>
              <option value="">كل التصنيفات</option>
              {categories.filter(category => templates.some(template => template.categoryId === category.id)).map(category =>
                <option key={category.id} value={category.id}>{category.name}</option>)}
            </select>
          </label>
        </div>
        {matched.length ? <label className="grid gap-1 text-sm font-semibold">القالب
          <select className={input} value={chosen?.id ?? ''} onChange={event => setSelected(event.target.value)}>
            <option value="">اختر قالبًا</option>
            {matched.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
          </select>
        </label> : <p role="status" className="text-sm text-slate-600">لا توجد قوالب مطابقة.</p>}
        {chosen && <section className="space-y-2 rounded-lg border border-slate-200 p-3 text-sm">
          <h3 className="font-bold">{chosen.title}</h3>
          {chosen.description && <p>{chosen.description}</p>}
          {chosen.recurrenceFrequency && <p>التكرار المقترح <strong>{TASK_RECURRENCE_LABELS[chosen.recurrenceFrequency]}</strong></p>}
          {chosen.dueHours && <p>مهلة التنفيذ المقترحة {chosen.dueHours} ساعة</p>}
          {chosen.checklist?.length ? <ul className="list-disc space-y-1 ps-5">
            {chosen.checklist.map((item, index) => <li key={index}>{item}</li>)}
          </ul> : null}
        </section>}
        <button type="button" className={button + ' bg-slate-100'} disabled={!chosen} onClick={() => {
          if (!chosen) return;
          setOpen(false);
          void onApply(chosen);
        }}>تطبيق القالب</button>
      </div>
    </Modal>
  </>;
}
