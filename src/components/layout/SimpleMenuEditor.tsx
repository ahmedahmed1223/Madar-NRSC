import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpToLine, Plus, X, RotateCcw } from 'lucide-react';
import { DragHandle, SortableItem, SortableList, SortableScope } from '../dnd/Sortable';

interface Shortcut { id: string; label: string; group: string }
const normalize = (s:string) => s.trim().toLowerCase().replace(/[أإآ]/g,'ا').replace(/[ً-ٟـ]/g,'');

export function SimpleMenuEditor({ options, defaults, initial, save, cancel }: {
  options: Shortcut[];
  defaults: string[];
  initial: string[] | null;
  save: (items: string[] | null) => void;
  cancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [nextId, setNextId] = useState('');
  const [search,setSearch] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const allowed = new Map(options.map(item => [item.id, item]));
  const ids = (draft ?? defaults).filter(id => allowed.has(id));
  const remaining = options.filter(item => !ids.includes(item.id) && normalize(item.label+' '+item.group).includes(normalize(search)));
  const reveal = (id:string) => requestAnimationFrame(() => {
    const row = heading.current?.closest('section')?.querySelector<HTMLElement>('[data-sortable-item="'+CSS.escape(id)+'"]');
    row?.querySelector('button')?.focus({preventScroll:true});
    row?.scrollIntoView({block:'nearest'});
  });
  const toAdd = remaining.some(item => item.id === nextId) ? nextId : '';
  const move = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= ids.length) return;
    const next = [...ids];
    next.splice(to, 0, next.splice(from, 1)[0]);
    setDraft(next);
    reveal(ids[from]);
  };
  const small = 'inline-grid size-11 place-items-center rounded-md text-slate-200 hover:bg-slate-800 disabled:opacity-40 lg:pointer-fine:size-9';
  const action = 'min-h-11 rounded-md px-2.5 text-xs font-semibold lg:pointer-fine:min-h-9';
  return <section aria-labelledby="madar-simple-menu-title" className="space-y-3 rounded-lg border border-slate-700 px-2.5 py-3">
    <h2 id="madar-simple-menu-title" ref={heading} tabIndex={-1} className="text-sm font-bold text-white">تخصيص القائمة المبسّطة</h2>
    <div className="sticky top-0 z-10 flex flex-wrap gap-2 border-b border-slate-700 bg-slate-950 py-2">
      <button type="button" className={action + ' bg-white text-slate-900'} onClick={() => save(draft === null ? null : ids)}>حفظ الترتيب</button>
      <button type="button" className={action + ' border border-slate-600 text-white'} onClick={cancel}>إلغاء</button>
      <button type="button" className={small} title="استعادة القائمة الافتراضية" aria-label="استعادة القائمة الافتراضية" onClick={() => { setDraft(null); setNextId(''); setSearch(''); }}><RotateCcw size={16} aria-hidden="true"/></button>
    </div>
    <input type="search" aria-label="بحث في الصفحات" placeholder="ابحث باسم الصفحة أو القسم" className="min-h-11 w-full rounded-md border border-slate-600 bg-slate-900 px-2 text-xs text-white" value={search} onChange={e=>{setSearch(e.target.value);setNextId('');}} />
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid min-w-0 flex-1 gap-1 text-xs text-slate-300">
        اختصار متاح
        <select value={toAdd} onChange={event => setNextId(event.target.value)} disabled={!remaining.length}
          className="min-h-11 w-full rounded-md border border-slate-600 bg-slate-900 p-1.5 text-xs text-white">
          <option value="">{remaining.length ? 'اختر صفحة' : search ? 'لا نتائج جديدة' : 'لا اختصارات إضافية'}</option>
          {[...new Set(remaining.map(item=>item.group))].map(group=><optgroup key={group} label={group}>{remaining.filter(item=>item.group===group).map(item => <option value={item.id} key={item.id}>{item.label}</option>)}</optgroup>)}
        </select>
      </label>
      <button type="button" disabled={!toAdd} onClick={() => { setDraft([...ids, toAdd]); setNextId(''); setSearch(''); reveal(toAdd); }}
        className={action + ' inline-flex items-center gap-1 border border-slate-600 text-white disabled:opacity-40'}>
        <Plus size={14} aria-hidden="true" />إضافة
      </button>
    </div>
    <p role="status" className="text-xs text-slate-300">{search ? remaining.length+' صفحة متاحة للإضافة' : ids.length ? ids.length + ' اختصار · اسحب المقبض للترتيب' : 'لا اختصارات. تبقى الرئيسية متاحة.'}</p>
    {!!ids.length && <SortableScope onDrop={({id,index})=>move(ids.indexOf(id),index)}><SortableList as="ol" id="shortcuts" className="divide-y divide-slate-700 border-y border-slate-700">
      {ids.map((id, index) => {
        const label = allowed.get(id)!.label;
        return <SortableItem as="li" container="shortcuts" key={id} id={id} label={label} className="scroll-mt-20 py-1">{({handleProps})=><>
          <div className="flex items-center gap-1">
            <DragHandle label={label} handleProps={handleProps} className={small+' shrink-0 !text-slate-300 hover:!text-slate-950'}/>
            <span className="min-w-0 break-words text-xs font-semibold text-white">{index + 1}. {label}</span>
          </div>
          <div className="flex flex-wrap justify-end">
            <button type="button" disabled={index === 0} aria-label={'نقل ' + label + ' إلى البداية'} title="نقل إلى البداية" className={small} onClick={() => move(index, 0)}><ArrowUpToLine size={16} aria-hidden="true" /></button>
            <button type="button" disabled={index === 0} aria-label={'نقل ' + label + ' للأعلى'} title="نقل للأعلى" className={small} onClick={() => move(index, index - 1)}><ArrowUp size={16} aria-hidden="true" /></button>
            <button type="button" disabled={index === ids.length - 1} aria-label={'نقل ' + label + ' للأسفل'} title="نقل للأسفل" className={small} onClick={() => move(index, index + 1)}><ArrowDown size={16} aria-hidden="true" /></button>
            <button type="button" aria-label={'إزالة ' + label} title="إزالة الاختصار" className={small} onClick={() => { setDraft(ids.filter(item => item !== id)); heading.current?.focus(); }}><X size={16} aria-hidden="true" /></button>
          </div>
        </>}</SortableItem>;
      })}
    </SortableList></SortableScope>}
  </section>;
}
