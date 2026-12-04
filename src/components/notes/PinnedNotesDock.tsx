import { useId, useRef, useState } from 'react';
import { ArrowUpLeft, ListChecks, Pin, PinOff, Plus, StickyNote, X } from 'lucide-react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { notify } from '../../services/notify';
import { navigateTo } from '../../services/uiEvents';
import type { PersonalNotesModel } from './personalNotesModel';

type DockModel = Pick<PersonalNotesModel, 'notes' | 'save' | 'pending'> & {
  open(id?: string): void;
};

export function PinnedNotesDock({ model }: { model?: DockModel } = {}) {
  return model ? <NotesDock model={model} /> : <ConnectedNotesDock />;
}

function ConnectedNotesDock() {
  useLiveData(['personalNotes']);
  return <NotesDock model={{
    notes: apiService.getPersonalNotes(),
    pending: id => dataStore.hasPendingWrite('personalNotes', id),
    save: note => {
      apiService.savePersonalNote(note);
      return dataStore.awaitWrite('personalNotes', note.id);
    },
    open: id => navigateTo.emit(id ? `/personal-notes/${encodeURIComponent(id)}` : '/personal-notes'),
  }} />;
}

const iconButton = 'grid size-11 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-2.5 text-xs font-bold text-white hover:bg-blue-700';

function NotesDock({ model }: { model: DockModel }) {
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const pinned = model.notes.filter(note => note.pinned && !note.archived)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));

  function dismiss() {
    setExpanded(false);
    trigger.current?.focus();
  }

  function open(id?: string) {
    setExpanded(false);
    model.open(id);
  }

  async function unpin(id: string) {
    const note = model.notes.find(item => item.id === id);
    if (!note?.pinned || saving || model.pending?.(id)) return;
    setSaving(id);
    try {
      const result = await model.save({ ...note, pinned: false });
      if (result.queued || (result.ok && result.pending)) {
        notify({ type: 'info', message: 'حُفظ التغيير على هذا الجهاز.' });
      } else if (result.ok) {
        notify({ type: 'success', message: 'أُلغي تثبيت الملاحظة.' });
      } else {
        notify({ type: result.pending ? 'warning' : 'error', message: result.message || 'لم يتأكد إلغاء التثبيت بعد.' });
      }
    } catch {
      notify({ type: 'error', message: 'تعذّر إلغاء تثبيت الملاحظة.' });
    } finally {
      setSaving(null);
    }
  }

  return (
    <aside aria-label="ملصقاتي"
      onKeyDown={event => { if (event.key === 'Escape' && expanded) { event.stopPropagation(); dismiss(); } }}
      className="pinned-notes-dock pointer-events-none fixed bottom-[max(4.5rem,calc(4rem+env(safe-area-inset-bottom)))] end-3 z-20 flex w-[min(34rem,calc(100vw-1.5rem))] flex-col-reverse items-end gap-2 lg:bottom-4 lg:end-4">
      <button type="button" ref={trigger} aria-expanded={expanded} aria-controls={expanded ? panelId : undefined}
        onClick={() => setExpanded(!expanded)}
        className="pointer-events-auto inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900 shadow-md hover:border-blue-500 hover:text-blue-800">
        <StickyNote className="size-4 shrink-0 text-blue-700" aria-hidden="true" />
        ملاحظاتي
        {pinned.length > 0 && <span className="min-w-5 rounded-full bg-blue-100 px-1 text-center text-xs text-blue-900 tabular-nums" aria-label={`${pinned.length} مثبتة`}>{pinned.length}</span>}
      </button>
      {expanded && <section id={panelId} aria-label="الملاحظات المثبتة" className="pointer-events-auto w-full overflow-hidden rounded-xl bg-white text-slate-900 shadow-xl ring-1 ring-slate-300">
        <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-1.5">
          <h2 className="flex min-w-0 items-center gap-1.5 text-sm font-bold"><Pin className="size-4 text-blue-700" aria-hidden="true" /> المثبّتة</h2>
          <div className="flex shrink-0 items-center">
            <button type="button" className={primary} onClick={() => open('new')}><Plus className="size-4" aria-hidden="true" /> ملاحظة جديدة</button>
            <button type="button" className={iconButton} aria-label="إخفاء الملصقات" onClick={dismiss}><X className="size-4" aria-hidden="true" /></button>
          </div>
        </header>
        {pinned.length ? <ul className="grid max-h-[min(45dvh,22rem)] grid-cols-1 gap-px overflow-y-auto bg-slate-200 sm:grid-cols-2">
          {pinned.map(note => {
            const total = note.checklist?.length ?? 0;
            const completed = note.checklist?.filter(item => item.checked).length ?? 0;
            return <li key={note.id} className="min-w-0 bg-slate-50 px-3 pb-3 pt-1">
              <div className="flex items-center justify-between gap-1">
                <button type="button" onClick={() => open(note.id)} className="min-h-11 min-w-0 text-start text-sm font-bold text-blue-800 hover:underline">
                  <span dir="auto" className="line-clamp-2 [overflow-wrap:anywhere]">{note.title}</span>
                </button>
                <button type="button" aria-label={`إلغاء تثبيت ${note.title}`} title="إلغاء التثبيت"
                  disabled={!!saving || !!model.pending?.(note.id)} className={iconButton}
                  onClick={() => void unpin(note.id)}><PinOff className="size-4" aria-hidden="true" /></button>
              </div>
              {note.body && <p dir="auto" className="line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-slate-700 [overflow-wrap:anywhere]">{note.body}</p>}
              {total > 0 && <p className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-600"><ListChecks className="size-4" aria-hidden="true" /> {completed} من {total} مكتملة</p>}
            </li>;
          })}
        </ul> : <p className="px-3 py-4 text-sm text-slate-700">ثبّت ملاحظة لتبقى أمامك أثناء التنقّل.</p>}
        <footer className="flex justify-end border-t border-slate-200 px-3">
          <button type="button" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-blue-800 hover:underline" onClick={() => open()}>
            عرض كل الملاحظات <ArrowUpLeft className="size-4" aria-hidden="true" />
          </button>
        </footer>
      </section>}
    </aside>
  );
}
