import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpToLine, Plus, X } from 'lucide-react';

interface Shortcut { id: string; label: string }

export function SimpleMenuEditor({ options, defaults, initial, save, cancel }: {
  options: Shortcut[];
  defaults: string[];
  initial: string[] | null;
  save: (items: string[] | null) => void;
  cancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [nextId, setNextId] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const allowed = new Map(options.map(item => [item.id, item]));
  const ids = (draft ?? defaults).filter(id => allowed.has(id));
  const remaining = options.filter(item => !ids.includes(item.id));
  const toAdd = remaining.some(item => item.id === nextId) ? nextId : '';
  const move = (from: number, to: number) => {
    if (to < 0 || to >= ids.length) return;
    const next = [...ids];
    next.splice(to, 0, next.splice(from, 1)[0]);
    setDraft(next);
  };
  const small = 'inline-grid size-11 place-items-center rounded-md text-slate-200 hover:bg-slate-800 disabled:opacity-40 lg:pointer-fine:size-9';
  const action = 'min-h-11 rounded-md px-2.5 text-xs font-semibold lg:pointer-fine:min-h-9';
  return <section aria-labelledby="madar-simple-menu-title" className="space-y-3 rounded-lg border border-slate-700 px-2.5 py-3">
    <h2 id="madar-simple-menu-title" ref={heading} tabIndex={-1} className="text-sm font-bold text-white">تخصيص القائمة المبسّطة</h2>
    <p className="text-xs leading-5 text-slate-300">اختر الصفحات التي تستخدمها أكثر. الرئيسية ثابتة، والقائمة الاحترافية تبقى كما هي.</p>
    <div className="sticky top-0 z-10 flex flex-wrap gap-2 border-b border-slate-700 bg-slate-950 py-2">
      <button type="button" className={action + ' bg-white text-slate-900'} onClick={() => save(draft === null ? null : ids)}>حفظ الترتيب</button>
      <button type="button" className={action + ' border border-slate-600 text-white'} onClick={cancel}>إلغاء</button>
    </div>
    <button type="button" className={action + ' text-blue-300'} onClick={() => { setDraft(null); setNextId(''); }}>استعادة القائمة الافتراضية</button>
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid min-w-0 flex-1 gap-1 text-xs text-slate-300">
        اختصار متاح
        <select value={toAdd} onChange={event => setNextId(event.target.value)} disabled={!remaining.length}
          className="min-h-11 w-full rounded-md border border-slate-600 bg-slate-900 p-1.5 text-xs text-white">
          <option value="">{remaining.length ? 'اختر صفحة' : 'لا اختصارات إضافية'}</option>
          {remaining.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
        </select>
      </label>
      <button type="button" disabled={!toAdd} onClick={() => { setDraft([...ids, toAdd]); setNextId(''); }}
        className={action + ' inline-flex items-center gap-1 border border-slate-600 text-white disabled:opacity-40'}>
        <Plus size={14} aria-hidden="true" />إضافة
      </button>
    </div>
    <p role="status" className="text-xs text-slate-300">{ids.length ? ids.length + ' اختصار بالترتيب' : 'لا اختصارات. تبقى الرئيسية متاحة.'}</p>
    {!!ids.length && <ol className="divide-y divide-slate-700 border-y border-slate-700">
      {ids.map((id, index) => {
        const label = allowed.get(id)!.label;
        return <li key={id} className="grid gap-0.5 py-1.5">
          <span className="min-w-0 break-words text-xs font-semibold text-white">{index + 1}. {label}</span>
          <div className="flex flex-wrap">
            <button type="button" disabled={index === 0} aria-label={'نقل ' + label + ' إلى البداية'} title="نقل إلى البداية" className={small} onClick={() => move(index, 0)}><ArrowUpToLine size={16} aria-hidden="true" /></button>
            <button type="button" disabled={index === 0} aria-label={'نقل ' + label + ' للأعلى'} title="نقل للأعلى" className={small} onClick={() => move(index, index - 1)}><ArrowUp size={16} aria-hidden="true" /></button>
            <button type="button" disabled={index === ids.length - 1} aria-label={'نقل ' + label + ' للأسفل'} title="نقل للأسفل" className={small} onClick={() => move(index, index + 1)}><ArrowDown size={16} aria-hidden="true" /></button>
            <button type="button" aria-label={'إزالة ' + label} title="إزالة الاختصار" className={small} onClick={() => { setDraft(ids.filter(item => item !== id)); heading.current?.focus(); }}><X size={16} aria-hidden="true" /></button>
          </div>
        </li>;
      })}
    </ol>}
  </section>;
}
