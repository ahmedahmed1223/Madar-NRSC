import { relatedIdea } from '../../shared/editorialIdeaBank';
import { knowledgeLines, knowledgeNames, knowledgeSchema } from '../../shared/editorialKnowledge';
import { KnowledgeFields, KnowledgePreview } from './KnowledgeFields';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Check, Clock3, Edit2, Plus, RefreshCw, Search, UserRound, Users, X } from 'lucide-react';
import { Badge } from '../common/Badge';
import { Modal } from '../common/Modal';
import { ApiError, apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { matchesQuery } from '../../shared/search';
import { arabicDate } from '../../shared/dates';
import type { EditorialIdea, IdeaBankAction, IdeaBankDomain, IdeaBankList, IdeaBankScope, IdeaBankWrite, IdeaStatus, IdeaText, ProgrammeIdeaTarget } from '../../shared/editorialIdeaBank';

export type IdeaSeed = Partial<IdeaText> & { source?: { wireId: string; version: number } };
export type IdeaProgrammeOption = Pick<ProgrammeIdeaTarget, 'programId' | 'programVersion'> & { name: string };
type Form = {
  template?: boolean;
  draft: IdeaText;
  requestId: string;
  source?: IdeaSeed['source'];
  existing?: EditorialIdea;
  sourceReviewed?: boolean;
};
type WithoutScope<Action extends { scope: IdeaBankScope }> = Action extends IdeaBankAction ? Omit<Action, 'scope'> : never;
type Command = WithoutScope<IdeaBankAction>;

const labels: Record<IdeaStatus, string> = { candidate: 'قيد المراجعة', accepted: 'مقبولة', rejected: 'مرفوضة', deferred: 'مؤجلة' };
const badge = { candidate: 'default', accepted: 'success', rejected: 'danger', deferred: 'warning' } as const;
const button = 'inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-blue-700 px-3 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50';
const field = 'block min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900';
const limits = { title: 180, angle: 420, reason: 500 } as const;
const formFields = [
  { key: 'title', label: 'عنوان الفكرة' },
  { key: 'angle', label: 'الزاوية أو المحور' },
  { key: 'reason', label: 'سبب اختيار الفكرة' },
] as const;

const initialForm = (seed?: IdeaSeed, existing?: EditorialIdea): Form => ({
  draft: {
    knowledge: existing?.knowledge,
    title: (existing?.title ?? seed?.title ?? '').slice(0, limits.title),
    angle: (existing?.angle ?? seed?.angle ?? '').slice(0, limits.angle),
    reason: (existing?.reason ?? seed?.reason ?? '').slice(0, limits.reason),
  },
  requestId: crypto.randomUUID(),
  source: seed?.source,
  existing,
});

export function StudioIdeaBank({ domain, userId, seed, programmeOptions, onNavigate }: {
  domain: IdeaBankDomain;
  userId: string;
  seed?: IdeaSeed;
  programmeOptions: IdeaProgrammeOption[];
  onNavigate: (href: string) => void;
}) {
  const endpoint = '/api/v1/editorial-ideas/' + domain;
  const [list, setList] = useState<IdeaBankList>();
  const [area, setArea] = useState<'mine' | 'team'>('mine');
  const [status, setStatus] = useState<IdeaStatus | ''>('');
  const [query, setQuery] = useState('');
  const [form, setForm] = useState<Form>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>();
  const [pendingDecision, setPendingDecision] = useState<{ idea: EditorialIdea; mode: 'reject' | 'convert' | 'share' }>();
  const [chosenProgramme, setChosenProgramme] = useState<IdeaProgrammeOption>();
  const [season, setSeason] = useState('1');
  const [episode, setEpisode] = useState('');
  const running = useRef<AbortController | undefined>(undefined);
  const consumedSeed = useRef<IdeaSeed | undefined>(undefined);
  const listEntry = useRef<string | null>(null);

  const withRequest = useCallback(async <T,>(perform: (signal: AbortSignal) => Promise<T>, receive: (response: T) => void) => {
    if (running.current) return;
    const entry = dataStore.workspaceEntryScope(userId);
    if (!entry) {
      setFeedback({ error: true, message: 'اتصل بمدار للتحقق من إتاحة بنك الأفكار.' });
      return;
    }
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && dataStore.workspaceEntryScope(userId) === entry;
    running.current = controller;
    setBusy(true);
    setFeedback(undefined);
    try {
      const result = await perform(controller.signal);
      if (isCurrent()) receive(result);
    } catch (error) {
      if (!isCurrent()) return;
      const stale = error instanceof ApiError && error.status === 409;
      const inaccessible = error instanceof ApiError && (error.status === 403 || error.status === 404);
      if (inaccessible) {
        setList(undefined);
        setPendingDecision(undefined);
      }
      setFeedback({
        error: true,
        message: stale ? 'تغيّرت الفكرة أو صلاحية المصدر. حدّث القائمة وراجع النسخة الحالية.'
          : inaccessible ? 'الفكرة غير متاحة ضمن صلاحياتك الحالية. حدّث القائمة.'
          : error instanceof ApiError ? error.message : 'تعذّر الاتصال ببنك الأفكار. أعد المحاولة.',
      });
    } finally {
      if (running.current === controller) {
        running.current = undefined;
        setBusy(false);
      }
    }
  }, [userId]);

  const refresh = useCallback(() => {
    void withRequest(signal => apiFetch<{ data: IdeaBankList }>(endpoint, { signal, cache: 'no-store' }), ({ data }) => {
      if (data.scope.userId !== userId || data.scope.dbId !== dataStore.workspaceDatabase(userId)) return;
      listEntry.current = dataStore.workspaceEntryScope(userId);
      setList(data);
    });
  }, [endpoint, userId, withRequest]);

  useEffect(() => {
    refresh();
    return () => { running.current?.abort(); running.current = undefined; };
  }, [refresh]);
  useEffect(() => {
    const due = (list?.ideas || []).flatMap(i => i.status === 'deferred' && i.decision ? [Date.parse(i.decision.at) + 86400000] : []);
    if (!due.length || busy) return;
    const timer = setTimeout(refresh, Math.max(1000, Math.min(...due) - Date.now()));
    return () => clearTimeout(timer);
  }, [list, busy, refresh]);

  useEffect(() => {
    if (!seed || !list?.canCreate || consumedSeed.current === seed) return;
    consumedSeed.current = seed;
    setForm(initialForm(seed));
  }, [seed, list?.canCreate]);

  const submit = (command: Command, done: string) => {
    const entry = dataStore.workspaceEntryScope(userId);
    if (!list || !entry || listEntry.current !== entry) {
      setFeedback({ error: true, message: 'تغيّر نطاق عملك. حدّث القائمة قبل متابعة الإجراء.' });
      return;
    }
    void withRequest(signal => apiFetch<{ data: IdeaBankWrite }>(endpoint, {
      method: 'POST', json: { ...command, scope: list.scope }, signal,
    }), ({ data }) => {
      setList(previous => previous && {
        ...previous,
        ideas: [data.idea, ...previous.ideas.filter(item => item.id !== data.idea.id)],
      });
      if (command.action === 'create' || command.action === 'edit') setArea('mine');
      setForm(undefined);
      setPendingDecision(undefined);
      setFeedback({ message: done });
    });
  };

  const save = () => {
    if (!form) return;
    const parsed = knowledgeSchema.optional().safeParse(form.draft.knowledge);
    if (!parsed.success) {
      setFeedback({ error: true, message: 'أكمل حقول القالب واكتب القيم الرقمية وروابط المراجع بصيغة http أو https.' });
      return;
    }
    const knowledge = parsed.data;
    const draft = { title: form.draft.title.trim(), angle: form.draft.angle.trim(), reason: form.draft.reason.trim(), knowledge };
    if (knowledge) {
      draft.angle = (knowledgeNames[knowledge.kind] + ' · ' + knowledgeLines(knowledge)[0]).slice(0, limits.angle);
      draft.reason = ('المراجع · ' + knowledge.references.map(row => row.label).join('، ')).slice(0, limits.reason);
    }
    if ([draft.title, draft.angle, draft.reason].some(value => value.length < 3)) {
      setFeedback({ error: true, message: 'اكتب ثلاثة أحرف على الأقل في العنوان والزاوية والسبب.' });
      return;
    }
    if (form.existing) {
      submit({ action: 'edit', ideaId: form.existing.id, version: form.existing.version, ...draft,
        sourceVersion: form.sourceReviewed ? form.existing.source?.version : undefined }, 'حُفظت الفكرة المعدّلة.');
    } else {
      submit({ action: 'create', requestId: form.requestId, ...draft, source: form.source }, 'حُفظت الفكرة في مساحتك الخاصة.');
    }
  };

  const decide = (idea: EditorialIdea, decision: 'accept' | 'reject' | 'defer') => {
    if (decision === 'reject') setPendingDecision({ idea, mode: 'reject' });
    else submit({ action: 'decide', ideaId: idea.id, version: idea.version, decision }, decision === 'accept' ? 'قُبلت الفكرة.' : 'أُجّلت الفكرة.');
  };

  const programmeConversion = domain === 'programmes' && pendingDecision?.mode === 'convert';
  const seasonNumber = Number(season);
  const episodeNumber = Number(episode);
  const programmeTarget: ProgrammeIdeaTarget | undefined = programmeConversion && chosenProgramme &&
    Number.isSafeInteger(seasonNumber) && seasonNumber > 0 && Number.isSafeInteger(episodeNumber) && episodeNumber > 0
    ? { programId: chosenProgramme.programId, programVersion: chosenProgramme.programVersion, seasonNumber, episodeNumber } : undefined;

  const startConversion = (idea: EditorialIdea) => {
    setFeedback(undefined);
    setChosenProgramme(undefined);
    setSeason('1');
    setEpisode('');
    setPendingDecision({ idea, mode: 'convert' });
  };

  const confirm = () => {
    if (!pendingDecision) return;
    const { idea, mode } = pendingDecision;
    const version = { ideaId: idea.id, version: idea.version };
    if (mode === 'convert') {
      if (programmeConversion && !programmeTarget) return;
      submit({ action: 'convert', ...version, confirmed: true, programme: programmeTarget },
        programmeConversion ? 'حُفظت مسودة الحلقة. يمكنك اختيار موعدها من مساحة الحلقة.' : 'حُفظت مسودة الفكرة.');
    } else if (mode === 'share') submit({ action: 'visibility', ...version, visibility: 'team' }, 'أصبحت الفكرة متاحة لفريق محطتك وقسمك.');
    else submit({ action: 'decide', ...version, decision: 'reject' }, 'رُفضت الفكرة.');
  };

  const link = (href: string, title: string) => (
    <a className="inline-flex min-h-11 items-center text-sm font-semibold text-blue-700 wrap-anywhere hover:underline" href={href} onClick={event => {
      if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      onNavigate(href);
    }}>{title}</a>
  );
  const ideas = (list?.ideas || []).filter(idea => (area === 'mine' ? idea.ownerId === userId : idea.visibility === 'team') &&
    (!status || status === idea.status) && matchesQuery(query, idea.title, idea.angle, idea.reason, idea.source?.name,
      idea.knowledge && knowledgeLines(idea.knowledge).join(' ')));

  return (
    <section aria-labelledby="studio-ideas-title" className="min-w-0 rounded-xl border border-slate-200 bg-white">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 p-3">
        <h2 id="studio-ideas-title" tabIndex={-1} className="font-bold text-slate-900">بنك الأفكار</h2>
        <div className="flex flex-wrap gap-2">
          {list?.canCreate && <button type="button" className={primary} disabled={busy} onClick={() => { setFeedback(undefined); setForm(initialForm()); }}>
            <Plus size={16} aria-hidden="true" />فكرة جديدة
          </button>}
          {list?.canCreate && <button type="button" className={button} disabled={busy} onClick={() => {
            setFeedback(undefined); setForm({ ...initialForm(), template: true });
          }}><BookmarkPlus size={16} aria-hidden />قالب معرفي</button>}
          <button type="button" className={button} disabled={busy} onClick={refresh} aria-label="تحديث بنك الأفكار">
            <RefreshCw size={16} aria-hidden="true" />
          </button>
        </div>
      </header>
      {busy && <p role="status" className="px-3 pt-3 text-sm text-slate-700">جارٍ تحديث الأفكار…</p>}
      {feedback && !form && !pendingDecision && <p role={feedback.error ? 'alert' : 'status'} className="px-3 pt-3 text-sm text-slate-700">{feedback.message}</p>}
      {list && <>
        <div className="grid gap-2 p-3">
          <div role="group" aria-label="نطاق الأفكار" className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
            {([{ id: 'mine', name: 'أفكاري' }, { id: 'team', name: 'أفكار الفريق' }] as const).map(option =>
              <button type="button" key={option.id} aria-pressed={option.id === area}
                className="min-h-11 rounded-lg px-1.5 text-sm font-semibold text-slate-700 aria-pressed:bg-white aria-pressed:text-blue-800"
                onClick={() => setArea(option.id)}>{option.name}</button>)}
          </div>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(9rem,0.6fr)]">
            <label className="relative block">
              <span className="sr-only">ابحث في أحدث الأفكار</span>
              <Search size={16} aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input className={field + ' ps-9'} type="search" placeholder="ابحث في أحدث الأفكار" value={query} onChange={event => setQuery(event.target.value)} />
            </label>
            <label>
              <span className="sr-only">حالة الفكرة</span>
              <select className={field} value={status} onChange={event => setStatus(event.target.value as IdeaStatus | '')}>
                <option value="">جميع الحالات</option>
                {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
        </div>
        {ideas.length ? <ul className="divide-y divide-slate-200 border-t border-slate-200">
          {ideas.map(idea => <li key={idea.id} className="p-3">
            <article className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={badge[idea.status]} size="sm">{labels[idea.status]}</Badge>
                {idea.status === 'deferred' && idea.decision && <small>تعود عند تغيّر المصدر أو {new Date(Date.parse(idea.decision.at) + 86400000).toLocaleString('ar')}</small>}
                <span className="inline-flex items-center gap-1 text-xs text-slate-600">
                  {idea.visibility === 'team' ? <Users size={14} aria-hidden="true" /> : <UserRound size={14} aria-hidden="true" />}
                  {idea.visibility === 'team' ? 'مشتركة مع الفريق' : 'خاصة'}
                </span>
                <time className="text-xs text-slate-600" dateTime={idea.updatedAt}>{arabicDate(idea.updatedAt.slice(0, 10))}</time>
              </div>
              <h3 className="wrap-anywhere font-bold text-slate-900">{idea.title}</h3>
              {idea.knowledge ? <KnowledgePreview value={idea.knowledge} /> : <>
                <p className="whitespace-pre-line wrap-anywhere text-sm text-slate-800">{idea.angle}</p>
                <p className="whitespace-pre-line wrap-anywhere text-xs text-slate-600">{idea.reason}</p>
              </>}
              {idea.source && <div className="flex flex-wrap items-center gap-x-2">
                <span className="text-xs text-slate-600">{idea.source.name}</span>
                {link(idea.source.path, idea.source.title)}
              </div>}
              <div role="group" aria-label={'إجراءات ' + idea.title} className="flex flex-wrap gap-1.5">
                {idea.canEdit && <button className={button} type="button" disabled={busy} onClick={() => { setFeedback(undefined); setForm(initialForm(undefined, idea)); }}>
                  <Edit2 size={15} aria-hidden="true" />تعديل
                </button>}
                {(idea.canShare || idea.canUnshare) && <button className={button} type="button" disabled={busy} onClick={() => {
                  if (idea.visibility === 'team') {
                    submit({ action: 'visibility', ideaId: idea.id, version: idea.version, visibility: 'private' }, 'أصبحت الفكرة خاصة.');
                  } else setPendingDecision({ idea, mode: 'share' });
                }}><Users size={15} aria-hidden="true" />{idea.visibility === 'team' ? 'اجعلها خاصة' : 'شارك مع الفريق'}</button>}
                {idea.canDecide && idea.status !== 'accepted' && <button className={button} type="button" disabled={busy} onClick={() => decide(idea, 'accept')}>
                  <Check size={15} aria-hidden="true" />قبول
                </button>}
                {idea.canDecide && idea.status !== 'deferred' && <button className={button} type="button" disabled={busy} onClick={() => decide(idea, 'defer')}>
                  <Clock3 size={15} aria-hidden="true" />تأجيل
                </button>}
                {idea.canDecide && idea.status !== 'rejected' && <button className={button} type="button" disabled={busy} onClick={() => decide(idea, 'reject')}>
                  <X size={15} aria-hidden="true" />رفض
                </button>}
                {idea.draft ? link(idea.draft.path, domain === 'news' ? 'فتح مسودة الخبر' : 'فتح مسودة الحلقة') : idea.canConvert &&
                  <button className={primary} type="button" disabled={busy} onClick={() => startConversion(idea)}>
                    <BookmarkPlus size={15} aria-hidden="true" />{domain === 'news' ? 'حوّل إلى مسودة' : 'حوّل إلى مسودة حلقة'}
                  </button>}
              </div>
            </article>
          </li>)}
        </ul> : <p className="border-t border-slate-200 p-4 text-sm text-slate-700">
          {query || status ? 'لا توجد أفكار مطابقة للبحث.' : area === 'team' ? 'لا توجد أفكار مشتركة في فريقك حاليًا.' : 'لا توجد أفكار محفوظة بعد. اختر «فكرة جديدة» أو احفظ مقترحًا من المساعد.'}
        </p>}
      </>}
      {form && <Modal isOpen onClose={() => { if (!busy) { setFeedback(undefined); setForm(undefined); } }} title={form.template || form.draft.knowledge ? 'قالب معرفي' : form.existing ? 'تعديل الفكرة' : 'حفظ فكرة'} maxWidth="lg">
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); save(); }}>
          {formFields.filter(({ key }) => key === 'title' || (!form.template && !form.draft.knowledge)).map(({ key, label }) => <label key={key} className="block space-y-1 text-sm font-semibold text-slate-900">
            <span>{label}</span>
            {key === 'title' ? <input required maxLength={limits[key]} className={field} value={form.draft[key]}
              onChange={event => setForm({ ...form, draft: { ...form.draft, [key]: event.target.value } })} />
              : <textarea required maxLength={limits[key]} rows={3} className={field} value={form.draft[key]}
                onChange={event => setForm({ ...form, draft: { ...form.draft, [key]: event.target.value } })} />}
          </label>)}
          {(form.template || form.draft.knowledge) && <KnowledgeFields value={form.draft.knowledge} fixed={!!form.existing}
            onChange={knowledge => setForm({ ...form, draft: { ...form.draft, knowledge } })} />}
          {(form.template || form.draft.knowledge) && <p className="text-xs text-slate-600">بعد القبول يمكنك اختيار النص وإدراجه من محرّر قصة النشرة أو فقرة الحلقة.</p>}
          {list?.ideas.filter(i => i.id !== form.existing?.id && relatedIdea(i.title, form.draft.title)).map(i =>
            <p key={i.id} className="bg-amber-50 p-2 text-sm">فكرة مشابهة · {i.title} — {i.angle}</p>)}
          {form.source && <p className="text-xs text-slate-600">يرتبط الاقتراح بنسخة من المادة الواردة التي راجعتها.</p>}
          {form.existing?.source && form.existing.source.reviewedVersion !== form.existing.source.version && <div className="space-y-1 rounded-lg border border-amber-200 p-2 text-sm text-slate-700">
            <p>تغيّرت مادة المصدر. راجعها قبل ربط نسختها الحالية بالفكرة.</p>
            {link(form.existing.source.path, form.existing.source.title)}
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={Boolean(form.sourceReviewed)} onChange={event => setForm({ ...form, sourceReviewed: event.target.checked })} />
              راجعت النسخة الحالية للمصدر
            </label>
          </div>}
          <p className="text-xs text-slate-600">{form.existing ? 'ترجع الفكرة إلى المراجعة بعد تعديل مضمونها.' : 'تُحفظ الفكرة خاصة. يمكنك مشاركتها بعد الحفظ.'}</p>
          {feedback?.error && <p role="alert" className="text-sm text-rose-700">{feedback.message}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primary} disabled={busy || !list?.canCreate}>{busy ? 'جارٍ الحفظ…' : form.template || form.draft.knowledge ? 'حفظ القالب' : 'حفظ الفكرة'}</button>
            <button type="button" className={button} disabled={busy} onClick={() => { setFeedback(undefined); setForm(undefined); }}>إلغاء</button>
          </div>
        </form>
      </Modal>}
      {pendingDecision && <Modal isOpen onClose={() => { if (!busy) setPendingDecision(undefined); }}
        title={{ convert: programmeConversion ? 'إعداد مسودة حلقة' : 'تأكيد إنشاء مسودة', reject: 'تأكيد رفض الفكرة', share: 'مشاركة الفكرة مع الفريق' }[pendingDecision.mode]} maxWidth="lg">
        <p className="break-words text-sm text-slate-800">{pendingDecision.idea.title}</p>
        {pendingDecision.mode === 'share' && <p className="mt-2 text-sm text-slate-700">سيتمكن المخوّلون في محطتك وقسمك من قراءة الفكرة.</p>}
        {programmeConversion && <div className="mt-3 space-y-3">
          <p className="text-sm text-slate-700">ستفتح المسودة في مرحلة التخطيط. أضف مواعيد التسجيل والبث من مساحة الحلقة عندما تصبح جاهزة.</p>
          {programmeOptions.length ? <>
            <label className="block space-y-1 text-sm font-semibold text-slate-900">
              <span>البرنامج</span>
              <select aria-label="البرنامج" className={field} disabled={busy} value={chosenProgramme?.programId ?? ''}
                onChange={event => setChosenProgramme(programmeOptions.find(item => item.programId === event.target.value))}>
                <option value="">اختر برنامجًا</option>
                {programmeOptions.map(item => <option key={item.programId} value={item.programId}>{item.name}</option>)}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1 text-sm font-semibold text-slate-900">
                <span>رقم الموسم</span>
                <input className={field} type="number" min={1} step={1} disabled={busy} value={season} onChange={event => setSeason(event.target.value)} />
              </label>
              <label className="block space-y-1 text-sm font-semibold text-slate-900">
                <span>رقم الحلقة</span>
                <input className={field} type="number" min={1} step={1} disabled={busy} value={episode} onChange={event => setEpisode(event.target.value)} />
              </label>
            </div>
          </> : <p role="status" className="text-sm text-slate-700">لا توجد برامج متاحة في محطتك. يمكنك إبقاء الفكرة محفوظة.</p>}
        </div>}
        {feedback?.error && <p role="alert" className="mt-2 text-sm text-rose-700">{feedback.message}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={busy || (programmeConversion && !programmeTarget)} onClick={confirm}>{{ convert: 'إنشاء المسودة', reject: 'رفض الفكرة', share: 'تأكيد المشاركة' }[pendingDecision.mode]}</button>
          <button type="button" className={button} disabled={busy} onClick={() => setPendingDecision(undefined)}>إلغاء</button>
        </div>
      </Modal>}
    </section>
  );
}
