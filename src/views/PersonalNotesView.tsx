import { workspaceDraftStorage, sharedTerminalEnabled } from '../services/sharedTerminal';
import { NoteText } from '../components/notes/NoteText';
import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Archive, ArchiveRestore, Copy, ListChecks, Pin, PinOff, Plus, Search, StickyNote, Trash2, Undo2 } from 'lucide-react';
import { FormPage } from '../components/common/FormPage';
import { ListEmptyState } from '../components/common/ListEmptyState';
import { PersonalNoteEditor, noteAction, noteInput, notePrimary, noteSecondary } from '../components/notes/PersonalNoteEditor';
import { readNoteDrafts, updateNoteDraft, type PersonalNoteDraft, type PersonalNotesModel, type PersonalNoteWriteResult } from '../components/notes/personalNotesModel';
import { useLiveData } from '../hooks/useLiveData';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { confirmDialog } from '../services/dialogs';
import { appLocale, zoneOptions } from '../shared/dateFormat';
import { newId } from '../shared/ids';
import type { PersonalNote, PersonalNoteContent } from '../shared/personalWorkspace';
import { matchesQuery } from '../shared/search';
import type { User } from '../types';
import { copyTextToClipboard } from '../services/clipboard';

type Feedback = { kind: 'error' | 'pending' | 'success'; text: string };
type Section = 'active' | 'archived';
type FocusProps = { focusId?: string | null; onClearFocus?: () => void };
function content(note: PersonalNoteContent): PersonalNoteContent {
  return { title: note.title, body: note.body, pinned: note.pinned, archived: note.archived ?? false, labels: note.labels ?? [], checklist: note.checklist ?? [] };
}

function createDraft(note?: PersonalNote): PersonalNoteDraft {
  return note
    ? { ...content(note), id: note.id, editing: true, sourceUpdatedAt: note.updatedAt }
    : { id: newId('note'), title: '', body: '', pinned: false, editing: false };
}

export function PersonalNotesView({ currentUser, model, ...focus }: { currentUser: Pick<User, 'id'>; model?: PersonalNotesModel } & FocusProps) {
  return model
    ? <AccountNotes key={currentUser.id} userId={currentUser.id} model={model} {...focus} />
    : <ConnectedNotes key={currentUser.id} userId={currentUser.id} {...focus} />;
}

function ConnectedNotes({ userId, ...focus }: { userId: string } & FocusProps) {
  useLiveData(['personalNotes']);
  const draftKey = `madar:personal-note-draft:${userId}`;
  const assertCurrent = () => {
    if (apiService.getCurrentUser().id !== userId) throw new Error('انتهت جلسة الحساب. أعد تسجيل الدخول.');
  };

  return <AccountNotes userId={userId} {...focus} model={{
    notes: apiService.getPersonalNotes(),
    pending: id => dataStore.hasPendingWrite('personalNotes', id),
    syncStatus: id => {
      const row = dataStore.confirmedRow('personalNotes', id);
      return row?.d.ownerId === userId ? 'آخر نسخة مؤكدة من الخادم · ' + row.v : 'بانتظار التحقق من النسخة';
    },
    save: note => {
      assertCurrent();
      apiService.savePersonalNote(note);
      return dataStore.awaitWrite('personalNotes', note.id);
    },
    remove: id => {
      assertCurrent();
      apiService.deletePersonalNote(id);
      return dataStore.awaitWrite('personalNotes', id);
    },
    loadDrafts: async () => {
      const load = () => {
        assertCurrent();
        const stored = JSON.parse(workspaceDraftStorage().getItem(draftKey) ?? 'null');
        const drafts = readNoteDrafts(stored);
        if (stored && !Array.isArray(stored)) workspaceDraftStorage().setItem(draftKey, JSON.stringify(drafts));
        return drafts;
      };
      return navigator.locks ? navigator.locks.request(draftKey, load) : load();
    },
    storeDraft: async (id, draft, expected) => {
      const save = () => {
        assertCurrent();
        const stored = JSON.parse(workspaceDraftStorage().getItem(draftKey) ?? 'null');
        const drafts = updateNoteDraft(stored, id, draft, expected);
        if (drafts) workspaceDraftStorage().setItem(draftKey, JSON.stringify(drafts));
        else workspaceDraftStorage().removeItem(draftKey);
      };
      if (navigator.locks) await navigator.locks.request(draftKey, save);
      else save();
    },
  }} />;
}

function AccountNotes({ userId, model, focusId, onClearFocus }: { userId: string; model: PersonalNotesModel } & FocusProps) {
  const [section, setSection] = useState<Section>('active');
  const [query, setQuery] = useState('');
  const [labelFilter, setLabelFilter] = useState('');
  const [sort, setSort] = useState('recent');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [draft, setDraft] = useState<PersonalNoteDraft | null>(null);
  const [drafts, setDrafts] = useState<PersonalNoteDraft[]>([]);
  const recoverableDraft = drafts.find(value => value.id === draft?.id);
  const [draftStorage, setDraftStorage] = useState<'saving' | 'saved' | 'error' | null>(null);
  const [draftReady, setDraftReady] = useState(!model.loadDrafts);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [undo, setUndo] = useState<{ note: PersonalNote; id: string } | null>(null);
  const running = useRef(false);
  const draftWrites = useRef(Promise.resolve());
  const persistedDrafts = useRef(new Map<string, PersonalNoteDraft>());
  const draftWriteCount = useRef(0);
  const search = useRef<HTMLInputElement>(null);
  const records = model.notes.filter(note => note.ownerId === userId);
  const active = records.filter(note => !note.archived).length;
  const labels = [...new Set(records.flatMap(note => note.labels ?? []))].sort((a, b) => a.localeCompare(b, 'ar'));
  const notes = records.filter(note => !!note.archived === (section === 'archived') && (section !== 'active' || !pinnedOnly || note.pinned) &&
    (!labelFilter || note.labels?.includes(labelFilter)) && matchesQuery(query, note.title, note.body, ...(note.labels ?? []), ...(note.checklist?.map(item => item.text) ?? []))).sort((a, b) => Number(b.pinned) - Number(a.pinned) ||
      (sort === 'title' ? a.title.localeCompare(b.title, 'ar') : sort === 'oldest' ? a.updatedAt.localeCompare(b.updatedAt) : b.updatedAt.localeCompare(a.updatedAt)) || a.id.localeCompare(b.id));
  const pending = (id: string) => model.pending?.(id) === true;

  const loadDraft = useEffectEvent(() => model.loadDrafts?.());
  useEffect(() => {
    let mounted = true;
    void loadDraft()?.then(saved => {
      if (mounted && draftWriteCount.current === 0) {
        persistedDrafts.current = new Map(saved.map(value => [value.id, value]));
        setDrafts(saved);
      }
    }).catch(() => {
      if (mounted && draftWriteCount.current === 0) setDraftStorage('error');
    }).finally(() => {
      if (mounted) setDraftReady(true);
    });
    return () => { mounted = false; };
  }, []);

  function persistDraft(value: PersonalNoteDraft | null, id = value?.id ?? draft?.id) {
    if (!id) return;
    setDrafts(previous => {
      const rest = previous.filter(item => item.id !== id);
      return value ? [value, ...rest] : rest;
    });
    const storeDraft = model.storeDraft;
    if (!storeDraft) return;
    const write = ++draftWriteCount.current;
    setDraftStorage(value ? 'saving' : null);
    draftWrites.current = draftWrites.current.then(async () => {
      await storeDraft(id, value, persistedDrafts.current.get(id) ?? null);
      if (value) persistedDrafts.current.set(id, value);
      else persistedDrafts.current.delete(id);
    }).then(() => {
      if (draftWriteCount.current === write) setDraftStorage(value ? 'saved' : null);
    }).catch(() => {
      if (draftWriteCount.current === write) setDraftStorage('error');
    });
  }

  function changeDraft(value: PersonalNoteDraft) {
    setDraft(value);
    persistDraft(value);
  }

  async function begin(note?: PersonalNote) {
    if (running.current || !draftReady) return;
    setFeedback(null);
    setDraft(drafts.find(item => item.id === note?.id) ?? createDraft(note));
  }

  const openFocus = useEffectEvent((id: string) => {
    const note = records.find(record => record.id === id);
    if (!note && id !== 'new') return;
    void begin(note);
    onClearFocus?.();
  });
  useEffect(() => {
    if (focusId && draftReady) openFocus(focusId);
  }, [focusId, draftReady, model.notes]);

  async function run(id: string, write: () => Promise<PersonalNoteWriteResult>, success: string, accepted?: () => void) {
    if (running.current || pending(id)) return;
    running.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await write();
      if (result.queued || (result.ok && result.pending)) {
        setFeedback({ kind: 'pending', text: 'محفوظ على هذا الجهاز · بانتظار المزامنة' });
        accepted?.();
      } else if (result.ok) {
        setFeedback({ kind: 'success', text: success });
        accepted?.();
      } else {
        setFeedback({ kind: result.pending ? 'pending' : 'error', text: result.message || 'تعذّر حفظ التغيير. أعد المحاولة.' });
      }
    } catch (error) {
      setFeedback({ kind: 'error', text: error instanceof Error ? error.message : 'تعذّر حفظ التغيير. أعد المحاولة.' });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const latest = draft?.editing ? records.find(note => note.id === draft.id) : undefined;
  const conflicting = !!draft?.editing && !busy && !pending(draft.id) &&
    (!latest || (!!draft.sourceUpdatedAt && latest.updatedAt !== draft.sourceUpdatedAt && JSON.stringify(content(latest)) !== JSON.stringify(content(draft))));

  function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !draft.title.trim() || conflicting) return;
    void run(draft.id, () => model.save({ ...content(draft), id: draft.id }), 'حُفظت الملاحظة.', () => {
      persistDraft(null);
      setDraft(null);
    });
  }

  async function remove(note: PersonalNote) {
    if (!(await confirmDialog({ title: 'حذف الملاحظة', message: `حذف «${note.title}»؟`, confirmLabel: 'حذف', danger: true }))) return;
    void run(note.id, () => model.remove(note.id), 'حُذفت الملاحظة.', () => setUndo({ note, id: newId('note') }));
  }

  async function copyNote(note: PersonalNote, trigger: HTMLButtonElement) {
    const checklist = note.checklist?.map(item => `[${item.checked ? '✓' : ' '}] ${item.text}`).join('\n');
    const copied = await copyTextToClipboard([note.title, note.body, checklist].filter(Boolean).join('\n\n'), trigger);
    setFeedback({ kind: copied ? 'success' : 'error', text: copied ? 'نُسخ محتوى الملاحظة.' : 'تعذّر النسخ إلى الحافظة.' });
  }

  async function closeDraft() {
    if (running.current) return false;
    if (draftStorage === 'error' && draft?.id === recoverableDraft?.id && !(await confirmDialog({
      title: 'تعذّر حفظ المسودة', message: 'قد تفقد آخر تعديلاتك إذا أغلقت الملاحظة.',
      confirmLabel: 'إغلاق الملاحظة', cancelLabel: 'استمرار التحرير', danger: true,
    }))) return false;
    setDraft(null);
    return true;
  }

  const status = feedback && <div className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 ${feedback.kind === 'error' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
    <p role={feedback.kind === 'error' ? 'alert' : 'status'} className="text-sm">{feedback.text}</p>
    {!draft && undo && <button type="button" disabled={busy || pending(undo.note.id)} className={noteSecondary}
      onClick={() => void run(undo.id, () => model.save({ ...content(undo.note), id: undo.id }), 'استُعيدت الملاحظة.', () => setUndo(null))}>
      <Undo2 className="size-4" aria-hidden="true" /> تراجع عن الحذف
    </button>}
  </div>;

  const firstNote = records.length === 0 && !drafts.length && !undo && !query && !labelFilter && !pinnedOnly && section === 'active';
  const createNote = <button type="button" onClick={() => void begin()} disabled={!draftReady || busy} className={notePrimary}>
    <Plus className="size-4" aria-hidden="true" /> ملاحظة جديدة
  </button>;

  return (
    <div data-midone-communication="notes" className="min-w-0 space-y-4">
      <header className="workspace-heading flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1>ملاحظاتي</h1>
          {!firstNote && <p className="mt-1 hidden text-xs text-slate-600 sm:block">افتح الملاحظات المثبّتة من زر «ملاحظاتي» أثناء التنقّل.</p>}
        </div>
        {!firstNote && createNote}
      </header>

      {!draft && drafts.map(recoverableDraft => <div key={recoverableDraft.id} role="group" aria-label={'مسودة ' + recoverableDraft.title} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-2.5 shadow-2xs">
        <p className="min-w-0 text-sm text-amber-900 [overflow-wrap:anywhere]">{recoverableDraft.title || 'مسودة ملاحظة بدون عنوان'}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={noteSecondary} onClick={() => { setFeedback(null); setDraft(recoverableDraft); }}>متابعة المسودة</button>
          <button type="button" className={noteAction} onClick={async () => {
            if (await confirmDialog({ title: 'حذف المسودة', message: 'سيُحذف النص غير المحفوظ من هذا الجهاز.', confirmLabel: 'حذف المسودة', danger: true })) persistDraft(null, recoverableDraft.id);
          }}>حذف المسودة</button>
        </div>
      </div>)}

      {!firstNote && <div className="midone-notes-toolbar midone-toolbar flex flex-wrap items-center gap-3">
        <div data-madar-tabs role="group" aria-label="عرض حالة الملاحظات" className="midone-communication-tabs midone-notes-tabs inline-flex w-full flex-wrap gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 sm:w-auto">
          {([
            { id: 'active', label: 'الحالية', count: active },
            { id: 'archived', label: 'الأرشيف', count: records.length - active },
          ] as const).map(tab => (
            <button key={tab.id} type="button" aria-pressed={section === tab.id} onClick={() => setSection(tab.id)}
              className={`inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg px-3 text-xs font-bold transition-colors sm:flex-auto pointer-fine:min-h-9 ${section === tab.id ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`}>
              {tab.label} <span className={`midone-note-counter min-w-5 px-1.5 py-px rounded-full text-2xs tabular-nums text-center ${section === tab.id ? 'bg-black/20 text-white' : 'bg-slate-200/80 text-slate-700'}`}>{tab.count}</span>
            </button>
          ))}
        </div>
        {records.length > 0 && <div className="flex min-w-0 flex-auto flex-wrap items-center gap-2">
          <div className="relative min-w-0 basis-full sm:flex-1 sm:min-w-52">
            <Search className="pointer-events-none absolute start-3 top-3.5 size-4 text-slate-500" aria-hidden="true" />
            <input ref={search} type="search" aria-label="بحث في ملاحظاتي" value={query} onChange={event => setQuery(event.target.value)}
              className={`${noteInput} min-h-11 ps-9`} placeholder="ابحث بالعنوان أو النص أو الوسم" />
          </div>
          {labels.length > 0 && <label className="min-w-0 flex-auto basis-32 sm:max-w-40"><span className="sr-only">الوسم</span>
            <select className={noteInput} value={labelFilter} onChange={event => setLabelFilter(event.target.value)}>
              <option value="">كل الوسوم</option>{labels.map(tag => <option key={tag}>{tag}</option>)}
            </select></label>}
          <label className="min-w-0 flex-auto basis-32 sm:max-w-40"><span className="sr-only">ترتيب الملاحظات</span>
            <select className={noteInput} value={sort} onChange={event => setSort(event.target.value)}>
              <option value="recent">آخر تعديل</option><option value="oldest">الأقدم تعديلًا</option><option value="title">العنوان</option>
            </select></label>
          {section === 'active' && <label className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700 cursor-pointer hover:bg-slate-100">
            <input type="checkbox" checked={pinnedOnly} onChange={event => setPinnedOnly(event.target.checked)} className="size-4 accent-blue-700" />
            المثبتة فقط
          </label>}
        </div>}
      </div>}

      {!draft && status}
      {!draft && draftStorage === 'error' && <p role="alert" className="text-sm text-rose-800">تعذّر الوصول إلى المسودة المحلية على هذا الجهاز.</p>}
      {notes.length ? <ul aria-label={section === 'archived' ? 'الملاحظات المؤرشفة' : 'قائمة الملاحظات'} className="midone-notes-list divide-y divide-slate-200/80 rounded-2xl border border-slate-200/90 bg-white shadow-2xs overflow-hidden">
        {notes.map(note => {
          const waiting = pending(note.id);
          const controls = busy || waiting;
          const checks = note.checklist?.length ?? 0;
          const done = note.checklist?.filter(item => item.checked).length ?? 0;
          return <li key={note.id} className="flex min-w-0 flex-col gap-2 px-3.5 py-2.5 transition-colors hover:bg-slate-50/70 sm:flex-row sm:items-start sm:gap-3 sm:px-4">
            <div className="min-w-0 flex-1">
              <button type="button" onClick={() => void begin(note)} disabled={!draftReady || busy} className="flex min-h-11 max-w-full items-center gap-2 text-start text-sm font-bold text-slate-900 hover:text-blue-700">
                {note.pinned && <Pin className="size-4 shrink-0" aria-hidden="true" />}
                <span dir="auto" className="[overflow-wrap:anywhere]">{note.title}</span>
              </button>
              {note.body && <NoteText text={note.body} className="line-clamp-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-700 [overflow-wrap:anywhere]" />}
              {!!note.labels?.length && <ul aria-label={`وسوم ${note.title}`} className="mt-2 flex flex-wrap gap-1.5">
                {note.labels.map(label => <li key={label} dir="auto" className="max-w-full rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700 [overflow-wrap:anywhere]"><button type="button" className="min-h-11 px-2 hover:underline" aria-label={'تصفية بوسم ' + label} onClick={() => setLabelFilter(label)}>{label}</button></li>)}
              </ul>}
              <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                <time dateTime={note.updatedAt}>{new Date(note.updatedAt).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' })}</time>
                {checks > 0 && <span className="inline-flex items-center gap-1"><ListChecks className="size-4" aria-hidden="true" /> {done} من {checks} مكتملة</span>}
                {waiting ? <span className="text-amber-800">بانتظار المزامنة</span>
                  : <span>{model.syncStatus?.(note.id) || 'آخر نسخة من الخادم'}</span>}
              </p>
            </div>
            <div className="midone-note-actions flex flex-wrap items-center gap-1.5 max-sm:justify-end sm:max-w-[45%]">
              {!note.archived && <button type="button" disabled={controls} onClick={() => void run(note.id,
                () => model.save({ ...content(note), id: note.id, pinned: !note.pinned }), note.pinned ? 'أُلغي تثبيت الملاحظة.' : 'ثُبّتت الملاحظة.')} className={noteSecondary}>
                {note.pinned ? <PinOff className="size-4" aria-hidden="true" /> : <Pin className="size-4" aria-hidden="true" />}
                {note.pinned ? 'إلغاء التثبيت' : 'تثبيت'}
              </button>}
              <NoteIcon icon={note.archived ? <ArchiveRestore className="size-4" aria-hidden="true" /> : <Archive className="size-4" aria-hidden="true" />}
                label={`${note.archived ? 'استعادة' : 'أرشفة'} ${note.title}`} disabled={controls} onClick={() => void run(note.id,
                  () => model.save({ ...content(note), id: note.id, pinned: false, archived: !note.archived }),
                  note.archived ? 'أُعيدت الملاحظة إلى الحالية.' : 'أُرشفت الملاحظة.')} />
              <NoteIcon icon={<Copy className="size-4" aria-hidden="true" />} label={`نسخ ${note.title}`} disabled={busy}
                onClick={event => void copyNote(note, event.currentTarget)} />
              <NoteIcon icon={<Trash2 className="size-4" aria-hidden="true" />} label={`حذف ${note.title}`} disabled={controls}
                onClick={() => void remove(note)} />
            </div>
          </li>;
        })}
      </ul> : firstNote ? <section className="midone-panel flex flex-col items-center gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-10 text-center sm:py-14">
        <StickyNote className="size-9 text-blue-700" strokeWidth={1.5} aria-hidden="true" />
        <h2 className="text-base font-bold text-slate-900">دوّن ملاحظتك الأولى</h2>
        <p className="max-w-sm text-sm leading-6 text-slate-600">اكتب فكرة أو أنشئ قائمة تحقق لمناوبتك. ثبّت الملاحظة لتفتحها من زر «ملاحظاتي» في أي صفحة.</p>
        {createNote}
      </section> : <ListEmptyState
        message={query || labelFilter || (section === 'active' && pinnedOnly) ? 'لا توجد ملاحظات مطابقة.' : section === 'archived' ? 'لا توجد ملاحظات مؤرشفة.' : 'لا توجد ملاحظات محفوظة.'}
        action={query || labelFilter || (section === 'active' && pinnedOnly) ? { label: 'مسح الفلاتر', run: () => {
          setQuery('');
          setPinnedOnly(false);
          setLabelFilter('');
          search.current?.focus();
        } } : undefined}
      />}

      <FormPage isOpen={!!draft} onClose={closeDraft} title={draft?.editing ? 'تحرير الملاحظة' : 'ملاحظة جديدة'} size="lg">
        {draft && <PersonalNoteEditor key={draft.id} draft={draft} onChange={changeDraft} save={save} close={() => void closeDraft()}
          busy={busy} pending={pending(draft.id)} conflict={conflicting ? {
            latest,
            keepCopy: () => changeDraft({ ...content(draft), id: newId('note'), editing: false, archived: false }),
            useLatest: () => { setDraft(createDraft(latest)); persistDraft(null); },
          } : undefined}
          localStatus={status || (draftStorage === 'error'
            ? <p role="alert" className="text-sm text-rose-800">تعذّر حفظ المسودة على هذا الجهاز. احفظ الملاحظة قبل الإغلاق.</p>
            : ((draftStorage === 'saving' || (draftStorage === 'saved' && recoverableDraft?.id === draft.id)) &&
              <p role="status" className="text-xs text-slate-600">{draftStorage === 'saving' ? 'جارٍ حفظ المسودة…' : sharedTerminalEnabled() ? 'مسودة مؤقتة حتى تُغلق الصفحة.' : 'المسودة محفوظة على هذا الجهاز.'}</p>))} />}
      </FormPage>
    </div>
  );
}

function NoteIcon({ icon, label, disabled, onClick }: {
  icon: ReactNode; label: string; disabled: boolean; onClick(event: React.MouseEvent<HTMLButtonElement>): void;
}) {
  return <button type="button" disabled={disabled} aria-label={label} title={label} onClick={onClick} className={`${noteSecondary} min-w-11`}>{icon}</button>;
}
