import { GregorianDateField } from '../components/common/GregorianDateReadback';
import { DraftTextInsertion } from '../components/editor/DraftTextInsertion';
import { FormSaveBar } from '../components/common/FormSaveBar';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Bell, CheckCircle2, Circle, Copy, Plus, Search, Trash2 } from 'lucide-react';
import { FormPage } from '../components/common/FormPage';
import { FilterTabs } from '../components/common/FilterTabs';
import { ListEmptyState } from '../components/common/ListEmptyState';
import { useLiveData } from '../hooks/useLiveData';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { confirmDialog } from '../services/dialogs';
import { appLocale, basisZone, zoneOptions } from '../shared/dateFormat';
import { fromLocalInputValue, toLocalInputValue, tomorrowMorningInput } from '../shared/dates';
import { newId } from '../shared/ids';
import { PERSONAL_TASK_NOTES_LIMIT, PERSONAL_TASK_TITLE_LIMIT, type PersonalTask, type PersonalTaskInput } from '../shared/personalTasks';
import { matchesQuery } from '../shared/search';
import { copyTextToClipboard } from '../services/clipboard';
import { collectMissedReminders } from '../services/missedPersonalReminders';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

const button = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-semibold disabled:opacity-50';
const secondary = `${button} border border-slate-300 bg-white text-slate-800 hover:bg-slate-50`;
const primary = `${button} bg-blue-600 text-white hover:bg-blue-700`;
const field = 'mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
type Filter = 'OPEN' | 'DONE' | 'ALL';
type ReminderMode = 'none' | 'due' | 'custom';
type Draft = Pick<PersonalTask, 'id' | 'title' | 'notes' | 'completed'> & { due: string; reminder: string; mode: ReminderMode; sourceUpdatedAt?: string };
type Feedback = { text: string; error?: boolean };

const filters: { id: Filter; label: string }[] = [
  { id: 'OPEN', label: 'مفتوحة' }, { id: 'DONE', label: 'مكتملة' }, { id: 'ALL', label: 'الكل' },
];

function taskDraft(task?: PersonalTask): Draft {
  return {
    id: task?.id || newId('personal-task'),
    title: task?.title || '',
    notes: task?.notes || '',
    completed: task?.completed || false,
    sourceUpdatedAt: task?.updatedAt,
    due: task?.dueAt ? toLocalInputValue(task.dueAt) : '',
    reminder: task?.reminderAt ? toLocalInputValue(task.reminderAt) : '',
    mode: !task?.reminderAt ? 'none' : task.reminderAt === task.dueAt ? 'due' : 'custom',
  };
}

function TaskTime({ value }: { value: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' })}</time>;
}

export interface PersonalTasksModel {
  tasks: readonly PersonalTask[];
  save(id: string, input: PersonalTaskInput): Promise<{ ok: boolean; pending?: boolean; message?: string }>;
  remove(id: string): Promise<{ ok: boolean; pending?: boolean; message?: string }>;
  pending?(id: string): boolean;
}

export function PersonalTasksView({ userId, focusId, onClearFocus, model }: {
  userId: string; focusId?: string | null; onClearFocus: () => void; model?: PersonalTasksModel;
}) {
  useLiveData(['personalTasks'], 30_000);
  const [filter, setFilter] = useState<Filter>('OPEN');
  const [query, setQuery] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const writing = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const tasks = (model?.tasks ?? apiService.getPersonalTasks()).filter(task => task.ownerId === userId);
  const now = Date.now();
  const { isOnline } = useOnlineStatus();
  const [digest, setDigest] = useState<PersonalTask[]>([]);
  useEffect(() => {
    if (!isOnline || document.visibilityState !== 'visible') return;
    try {
      const missed = collectMissedReminders(tasks, userId, now, localStorage);
      if (missed.length) setDigest(missed);
    } catch { /* A browser may prohibit access to localStorage. */ }
  }, [isOnline, tasks, userId, now]);
  const missed = digest.filter(item => tasks.some(task => task.id === item.id && task.ownerId === item.ownerId &&
    !task.completed && task.reminderAt === item.reminderAt));
  const matches = tasks.filter(task => focusId ? task.id === focusId : !query.trim() || matchesQuery(query, task.title, task.notes));
  const visible = matches.filter(task => focusId || filter === 'ALL' || task.completed === (filter === 'DONE'))
    .filter(task => focusId || !overdueOnly || (!task.completed && !!task.dueAt && Date.parse(task.dueAt) < now))
    .sort((a, b) => (a.dueAt || '\uffff').localeCompare(b.dueAt || '\uffff') || b.updatedAt.localeCompare(a.updatedAt));
  const editing = !!draft && tasks.some(task => task.id === draft.id);
  const pending = (id: string) => model ? !!model.pending?.(id) : dataStore.hasPendingWrite('personalTasks', id);

  const write = async (id: string, apply: () => ReturnType<PersonalTasksModel['save']>, success: string, afterSave?: () => void) => {
    if (writing.current || pending(id) || (!model && apiService.getCurrentUser().id !== userId)) return;
    writing.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await apply();
      if (!model && apiService.getCurrentUser().id !== userId) return;
      if (result.ok || result.pending) {
        setFeedback({ text: result.ok ? success : 'حُفظ التغيير على هذا الجهاز. تبدأ التذكيرات بعد المزامنة مع الخادم.' });
        afterSave?.();
      } else {
        setFeedback({ error: true, text: result.message || 'تعذر حفظ المهمة الشخصية.' });
      }
    } catch (error) {
      setFeedback({ error: true, text: error instanceof Error ? error.message : 'تعذر حفظ المهمة الشخصية.' });
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };

  const canInsertNotes = () => {
    if (model || !draft || busy || writing.current || pending(draft.id)) return false;
    const task = apiService.getPersonalTasks().find(item => item.id === draft.id);
    return draft.sourceUpdatedAt ? task?.ownerId === userId && task.updatedAt === draft.sourceUpdatedAt : !task;
  };
  const saveTask = (id: string, input: PersonalTaskInput) => {
    if (model) return model.save(id, input);
    apiService.savePersonalTask(id, input);
    return dataStore.awaitWrite('personalTasks', id);
  };
  const deleteTask = (id: string) => {
    if (model) return model.remove(id);
    apiService.deletePersonalTask(id);
    return dataStore.awaitWrite('personalTasks', id);
  };

  const start = (task?: PersonalTask) => {
    setFeedback(null);
    setDraft(taskDraft(task));
  };

  useEffect(() => {
    if (focusId !== 'new') return;
    start();
    onClearFocus();
  }, [focusId, userId]);

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft) return;
    if (model && draft.sourceUpdatedAt && tasks.find(task => task.id === draft.id)?.updatedAt !== draft.sourceUpdatedAt) {
      setFeedback({ error: true, text: 'تغيّرت المهمة منذ فتحها. انسخ تعديلك قبل إعادة فتح أحدث نسخة.' });
      return;
    }
    const dueAt = draft.due ? fromLocalInputValue(draft.due) : null;
    const reminderAt = draft.mode === 'due' ? dueAt : draft.mode === 'custom' ? fromLocalInputValue(draft.reminder) : null;
    if ((draft.due && !dueAt) || (draft.mode !== 'none' && !reminderAt)) {
      setFeedback({ error: true, text: 'أدخل تاريخًا ووقتًا صالحين للموعد أو التذكير.' });
      return;
    }
    void write(draft.id, () => saveTask(draft.id, { title: draft.title, notes: draft.notes, completed: draft.completed, dueAt, reminderAt }), 'حُفظت المهمة الشخصية.', () => {
      setDraft(null);
      if (!editing) {
        setFilter(draft.completed ? 'DONE' : 'OPEN');
        setOverdueOnly(false);
        setQuery('');
        if (focusId) onClearFocus();
      }
    });
  };

  const remove = async (task: PersonalTask) => {
    if (await confirmDialog({ title: 'حذف المهمة الشخصية', message: `نقل «${task.title}» إلى سلة محذوفات المهام الشخصية؟ يتوقف تذكيرها أثناء وجودها في السلة.`, confirmLabel: 'حذف', danger: true })) {
      void write(task.id, () => deleteTask(task.id), 'نُقلت المهمة إلى سلة محذوفات المهام الشخصية.', () => { if (focusId) onClearFocus(); });
    }
  };
  const copyTask = async (task: PersonalTask, trigger: HTMLButtonElement) => {
    const copied = await copyTextToClipboard([task.title, task.notes, task.dueAt ? `الموعد: ${new Date(task.dueAt).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' })}` : ''].filter(Boolean).join('\n'), trigger);
    setFeedback({ error: !copied, text: copied ? 'نُسخت المهمة إلى الحافظة.' : 'تعذّر النسخ إلى الحافظة.' });
  };
  const setDueInHours = (hours: number) => {
    if (draft) setDraft({ ...draft, due: toLocalInputValue(new Date(Date.now() + hours * 60 * 60 * 1000)) });
  };
  const setDueTomorrow = () => {
    if (!draft) return;
    setDraft({ ...draft, due: tomorrowMorningInput() });
  };

  const status = feedback && <p role={feedback.error ? 'alert' : 'status'} className={`rounded-lg border px-3 py-2 text-sm ${feedback.error ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>{feedback.text}</p>;
  const zone = basisZone();
  const completed = matches.filter(task => task.completed).length;
  const tabCounts = { OPEN: matches.length - completed, DONE: completed, ALL: matches.length };
  const changeFilter = (next: Filter) => {
    if (next === 'DONE') setOverdueOnly(false);
    setFilter(next);
  };

  return (
    <div data-midone-daily="personal-tasks" className="space-y-4">
      <header className="workspace-heading flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1>مهامي الشخصية</h1>
          <p className="mt-1 text-xs text-slate-600">قائمة خاصة بحسابك لمتابعة المواعيد والتذكيرات.</p>
        </div>
        <button type="button" onClick={() => start()} className={primary}><Plus className="size-4" aria-hidden="true" /> مهمة شخصية جديدة</button>
      </header>
      {!!missed.length && <aside aria-label="التذكيرات الفائتة" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
        <div className="flex items-center justify-between gap-2">
          <strong>التذكيرات الفائتة ({missed.length}) · بتوقيت الجهاز</strong>
          <button type="button" className="min-h-11 px-2" onClick={() => setDigest([])}>إخفاء الموجز</button>
        </div>
        <ul>{missed.map(task => <li key={task.id} className="break-words">{task.title} · <time dateTime={task.reminderAt!}>
          {new Date(task.reminderAt!).toLocaleString(appLocale(), { dateStyle: 'short', timeStyle: 'short' })}</time></li>)}</ul>
      </aside>}

      {focusId
        ? <button type="button" className={secondary} onClick={onClearFocus}>عرض كل مهامي</button>
        : <div className="midone-toolbar space-y-2 rounded-xl border border-slate-200 bg-white p-3">
          <FilterTabs<Filter> label="تصفية المهام الشخصية" tabs={filters.map(item => ({ ...item, count: tabCounts[item.id] }))} active={filter} onChange={changeFilter} />
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-1 sm:max-w-md">
              <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
              <input ref={search} type="search" aria-label="بحث في المهام الشخصية" value={query} onChange={event => setQuery(event.target.value)} className={`${field} mt-0! ps-9`} placeholder="بحث في مهامي" />
            </div>
            <label className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700 cursor-pointer hover:bg-slate-100">
              <input type="checkbox" checked={overdueOnly} onChange={event => {
                if (event.target.checked && filter === 'DONE') setFilter('OPEN');
                setOverdueOnly(event.target.checked);
              }} className="size-4 accent-amber-600" />
              متأخرة فقط
            </label>
          </div>
          {(query.trim() || overdueOnly) && <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
            <span role="status">النتائج المطابقة ({visible.length})</span>
            {visible.length > 0 && <button type="button" className="min-h-11 px-2 font-bold text-blue-700 hover:underline" onClick={() => {
              setQuery('');
              setOverdueOnly(false);
              search.current?.focus();
            }}>مسح البحث والتصفية</button>}
          </div>}
        </div>}
      {!draft && status}
      {visible.length === 0 ? (
        <ListEmptyState
          message={focusId ? 'هذه المهمة غير متاحة في حسابك.' : overdueOnly ? 'لا توجد مهام شخصية متأخرة تطابق البحث.' : query ? 'لا توجد مهام شخصية تطابق البحث.' : filter === 'DONE' ? 'لا توجد مهام شخصية مكتملة.' : 'لا توجد مهام شخصية في هذه القائمة.'}
          action={!focusId && (query || overdueOnly || (tasks.length > 0 && filter !== 'ALL')) ? { label: 'مسح الفلاتر', run: () => {
            setQuery('');
            setOverdueOnly(false);
            setFilter('ALL');
            search.current?.focus();
          } } : undefined}
        />
      ) : (
        <ul aria-label="قائمة المهام الشخصية" className="midone-work-surface midone-daily-list divide-y divide-slate-200/80 rounded-2xl border border-slate-200/90 bg-white shadow-2xs overflow-hidden">
          {visible.map(task => (
            <li key={task.id} className="flex flex-col gap-2 p-3.5 transition-colors hover:bg-slate-50/70 sm:flex-row sm:items-start">
              <div className="min-w-0 flex-1">
                <button type="button" disabled={busy || pending(task.id)} onClick={() => start(task)} className="min-h-11 max-w-full text-start text-sm font-bold text-slate-900 hover:text-blue-700 [overflow-wrap:anywhere] disabled:opacity-50">{task.title}</button>
                {task.notes && <p className="whitespace-pre-wrap text-sm text-slate-700 [overflow-wrap:anywhere]">{task.notes}</p>}
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                  <span className={task.completed ? 'font-semibold text-emerald-700' : 'font-semibold text-slate-700'}>{task.completed ? 'مكتملة' : 'مفتوحة'}</span>
                  {task.dueAt && <span>الموعد <TaskTime value={task.dueAt} /></span>}
                  {task.reminderAt && !task.completed && <span className="inline-flex flex-wrap items-center gap-1"><Bell className="size-3" aria-hidden="true" /> {task.reminderSentFor ? 'أُرسل التذكير' : <><span>التذكير</span><TaskTime value={task.reminderAt} /></>}</span>}
                  {pending(task.id) && <span>بانتظار المزامنة</span>}
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <button type="button" disabled={busy || pending(task.id)} className={secondary} onClick={() => void write(task.id, () => saveTask(task.id, { ...task, completed: !task.completed }), task.completed ? 'أُعيد فتح المهمة.' : 'أُكملت المهمة.')}>
                  {task.completed ? <Circle className="size-4" aria-hidden="true" /> : <CheckCircle2 className="size-4" aria-hidden="true" />}
                  {task.completed ? 'إعادة فتح' : 'إكمال'}
                </button>
                <button type="button" disabled={busy || pending(task.id)} className={`${secondary} min-w-11 justify-center`} aria-label={`نسخ ${task.title}`} onClick={(event) => void copyTask(task, event.currentTarget)}>
                  <Copy className="size-4" aria-hidden="true" />
                </button>
                <button type="button" disabled={busy || pending(task.id)} className={`${secondary} min-w-11 text-rose-700`} aria-label={`حذف ${task.title}`} onClick={() => void remove(task)}><Trash2 className="size-4" aria-hidden="true" /></button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <FormPage isOpen={!!draft} onClose={() => { if (writing.current) return false; setDraft(null); }} title={editing ? 'تعديل مهمة شخصية' : 'مهمة شخصية جديدة'}>
        {draft && <form onSubmit={save} className="max-w-xl space-y-4">
          {status}
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <label className="block text-sm font-semibold">عنوان المهمة
              <input className={field} value={draft.title} maxLength={PERSONAL_TASK_TITLE_LIMIT} required onChange={event => setDraft({ ...draft, title: event.target.value })} />
              <span className="mt-1 block text-end text-xs font-normal text-slate-500">{draft.title.length}/{PERSONAL_TASK_TITLE_LIMIT}</span>
            </label>
            <label className="block text-sm font-semibold">ملاحظات
              <textarea id="personal-task-notes" className={field} rows={3} value={draft.notes} maxLength={PERSONAL_TASK_NOTES_LIMIT} onChange={event => setDraft({ ...draft, notes: event.target.value })} />
              <span className="mt-1 block text-end text-xs font-normal text-slate-500">{draft.notes.length}/{PERSONAL_TASK_NOTES_LIMIT}</span>
            </label>
            {canInsertNotes() && <DraftTextInsertion key={draft.id} fieldId="personal-task-notes" screen="personal-tasks"
              label="ملاحظات المهمة الشخصية" subtitle={draft.title} value={draft.notes} maxLength={PERSONAL_TASK_NOTES_LIMIT}
              canEdit={canInsertNotes} onChange={notes => setDraft({ ...draft, notes })} />}
            <p className="text-xs text-slate-600">{zone ? <>التوقيت المعتمد للمواعيد <bdi>{zone}</bdi></> : 'تُعرض المواعيد بتوقيت جهازك.'}</p>
            <label className="block min-w-0 text-sm font-semibold">موعد المهمة
              <GregorianDateField className={field} type="datetime-local" dir="ltr" value={draft.due} required={draft.mode === 'due'} onChange={event => setDraft({ ...draft, due: event.target.value })} />
              <span className="mt-1 flex flex-wrap gap-1">
                <button type="button" onClick={() => setDueInHours(1)} className="min-h-9 rounded-lg border border-slate-300 px-2 text-xs text-blue-700">+1 ساعة</button>
                <button type="button" onClick={setDueTomorrow} className="min-h-9 rounded-lg border border-slate-300 px-2 text-xs text-blue-700">غداً 9:00</button>
              </span>
            </label>
            <label className="block text-sm font-semibold">التذكير
              <select className={field} value={draft.mode} onChange={event => setDraft({ ...draft, mode: event.target.value as ReminderMode })}>
                <option value="none">دون تذكير</option>
                <option value="due">عند موعد المهمة</option>
                <option value="custom">في وقت أختاره</option>
              </select>
            </label>
            {draft.mode === 'custom' && <label className="block min-w-0 text-sm font-semibold">موعد التذكير
              <GregorianDateField className={field} type="datetime-local" dir="ltr" value={draft.reminder} required onChange={event => setDraft({ ...draft, reminder: event.target.value })} />
            </label>}
          </fieldset>
          <FormSaveBar saving={busy}>
            <button type="button" disabled={busy} onClick={() => setDraft(null)}
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50">إلغاء</button>
            <button type="submit" className={primary} disabled={busy || pending(draft.id) || !draft.title.trim()}>حفظ المهمة</button>
          </FormSaveBar>
        </form>}
      </FormPage>
    </div>
  );
}
