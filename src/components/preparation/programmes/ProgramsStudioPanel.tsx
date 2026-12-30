import { useEffect, useMemo, useState } from 'react';
import { ArrowUpLeft, BookOpen, Check, ChevronDown, Clock3, Copy, FileText, ListChecks, Sparkles, Users } from 'lucide-react';
import { apiFetch, ApiError } from '../../../services/http';
import { dataStore } from '../../../services/dataStore';
import { apiService } from '../../../services/api';
import { overlappingGuestBookings } from '../../../shared/coverageOverlap';
import { normalizeArabic } from '../../../shared/search';
import { ContextualAssignmentButton } from '../../tasks/ContextualAssignmentButton';
import { EpisodeResearchPanel } from '../EpisodeResearchPanel';
import { programmeStudioSuggestions, programmeTaskDraftKey } from './programmeStudioSuggestions';
import type { Episode, Guest, User } from '../../../types';
import type { EpisodeResearch } from '../../../shared/episodeResearch';
import type { ProgrammeTaskDraft } from '../../../server/programmeStudioDrafts';

type Tab = 'research' | 'rundown' | 'production';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const card = 'min-w-0 rounded-xl border border-slate-200 bg-white p-4';

export function ProgramsStudioPanel({ episode, user, onNavigate }: {
  episode: Episode;
  user: User;
  onNavigate?: (href: string) => void;
}) {
  const [tab, setTab] = useState<Tab>('research');
  const [research, setResearch] = useState<EpisodeResearch>();
  const [feedback, setFeedback] = useState('');
  const [selectedDrafts, setSelectedDrafts] = useState<string[]>([]);
  const [savedDrafts, setSavedDrafts] = useState<ProgrammeTaskDraft[]>([]);
  const [savingDrafts, setSavingDrafts] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const confirmedEpisodeVersion = Number(dataStore.confirmedRow('episodes', episode.id)?.v || 0);
  const [selectedScriptSnippets, setSelectedScriptSnippets] = useState<string[]>([]);
  const [scriptCopied, setScriptCopied] = useState(false);
  const suggestions = useMemo(() => programmeStudioSuggestions(episode, research), [episode, research]);
  const guests = (episode.guests || []).filter(guest => 'guestId' in guest && guest.guestId);
  const assignedGuestIds = new Set(guests.map(guest => guest.guestId));
  const airShows = apiService.getAirShows();
  const userDirectory = apiService.getUsers();
  const overlaps = guests.flatMap(guest => overlappingGuestBookings(
    guest.guestId, episode.id, airShows, userDirectory, episode.stationId || user.stationId,
  ).map(overlap => ({ guest: guest.guestName, episode: overlap.episode.title, stationId: overlap.stationId })));
  const searchableTerms = new Set(normalizeArabic([
    episode.title, episode.brief?.idea, episode.brief?.angle, ...(episode.topics || []).map(topic => topic.title),
  ].filter(Boolean).join(' ')).split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 3));
  const guestCandidates = apiService.getGuests().filter(guest => !assignedGuestIds.has(guest.id)).map((guest: Guest) => {
    const expertise = [guest.specialty, guest.jobTitle, guest.organization].filter(Boolean).join(' ');
    const terms = normalizeArabic(expertise).split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 3);
    const matched = [...new Set(terms.filter(term => searchableTerms.has(term)))];
    return { guest, matched, expertise };
  }).filter(candidate => candidate.matched.length > 0)
    .sort((a, b) => b.matched.length - a.matched.length || (a.guest.fullName || '').localeCompare(b.guest.fullName || '', 'ar'))
    .slice(0, 4).map(candidate => ({ ...candidate, conflicts: overlappingGuestBookings(
      candidate.guest.id, episode.id, airShows, userDirectory, episode.stationId || user.stationId,
    ) }));

  useEffect(() => { setResearch(undefined); setSelectedDrafts([]); setSelectedScriptSnippets([]); setReviewOpen(false); }, [episode.id]);

  useEffect(() => {
    setSavedDrafts([]);
    const entry = dataStore.workspaceEntryScope(user.id);
    if (!entry) return;
    const request = new AbortController();
    void apiFetch<{ data: { episodeVersion: number; drafts: ProgrammeTaskDraft[] } }>(
      `/api/v1/programme-studio/${encodeURIComponent(episode.id)}/drafts`, { cache: 'no-store', signal: request.signal },
    ).then(({ data }) => {
      if (!request.signal.aborted && dataStore.workspaceEntryScope(user.id) === entry &&
          data.drafts.every(draft => draft.episodeId === episode.id && draft.ownerId === user.id)) setSavedDrafts(data.drafts);
    }).catch(() => { /* Local suggestions remain available when the drafts cannot be loaded. */ });
    return () => request.abort();
  }, [episode.id, user.id]);

  useEffect(() => { setReviewOpen(false); setSelectedDrafts([]); }, [confirmedEpisodeVersion]);
  const toggleDraft = (key: string) => {
    setReviewOpen(false);
    setSelectedDrafts(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key]);
  };
  const reviewedDrafts = suggestions.productionDrafts.filter(draft => selectedDrafts.includes(draft.key));
  const saveReviewedDrafts = async () => {
    if (!reviewedDrafts.length || savingDrafts) return;
    const episodeVersion = confirmedEpisodeVersion;
    if (!episodeVersion) { setFeedback('ثبّت النسخة المحفوظة للحلقة قبل حفظ مسودات الإنتاج.'); return; }
    setSavingDrafts(true);
    try {
      const { data } = await apiFetch<{ data: { episodeVersion: number; drafts: ProgrammeTaskDraft[] } }>(
        `/api/v1/programme-studio/${encodeURIComponent(episode.id)}/drafts`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ episodeVersion, proposals: reviewedDrafts }),
        });
      setSavedDrafts(data.drafts); setFeedback('حُفظت مسودات المراجعة دون إنشاء تكليف أو تحديد مسؤول.');
      setSelectedDrafts([]); setReviewOpen(false);
    } catch (error) {
      setFeedback(error instanceof ApiError && error.status === 409
        ? 'تغيّرت نسخة الحلقة. أعد تحميلها ثم راجع المسودات.'
        : error instanceof ApiError && error.status === 403
          ? 'لا تملك صلاحية حفظ مسودات إنتاج لهذه الحلقة.' : 'تعذّر حفظ المسودات. بقيت الاختيارات ظاهرة للمراجعة.');
    } finally { setSavingDrafts(false); }
  };
  const openStage = (stage: string) => onNavigate?.(`/episodes/${encodeURIComponent(episode.id)}?stage=${encodeURIComponent(stage)}`);
  const scriptOptions = [
    { id: 'intro', label: 'مقدمة', text: suggestions.script.intro },
    { id: 'transition', label: 'انتقال', text: suggestions.script.transition },
    { id: 'outro', label: 'خاتمة', text: suggestions.script.outro },
  ].filter(option => option.text);
  const toggleScriptSnippet = (id: string) => setSelectedScriptSnippets(current => current.includes(id)
    ? current.filter(item => item !== id) : [...current, id]);
  const copySelectedScript = async () => {
    const selected = scriptOptions.filter(option => selectedScriptSnippets.includes(option.id));
    if (!selected.length) return;
    try {
      await navigator.clipboard.writeText(selected.map(option => `${option.label}: ${option.text}`).join('\n\n'));
      setScriptCopied(true); window.setTimeout(() => setScriptCopied(false), 1800);
    } catch { setFeedback('تعذّر النسخ تلقائيًا. حدّد النص المقترح وانسخه يدويًا.'); }
  };
  const copyPromo = async () => {
    const text = [suggestions.promo.title, suggestions.promo.description, suggestions.promo.clip].filter(Boolean).join('\n\n');
    try { await navigator.clipboard.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1800); }
    catch { setFeedback('تعذّر النسخ تلقائيًا. حدّد نص الترويج وانسخه يدويًا.'); }
  };

  return <section className="space-y-4" aria-labelledby="programs-studio-title">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><p className="text-xs font-semibold text-blue-700">استوديو البرامج</p><h3 id="programs-studio-title" className="mt-1 text-lg font-bold text-slate-950">من البحث إلى خطة قابلة للمراجعة</h3>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">الاقتراحات أدناه مبنية على سجل الحلقة والمصادر الظاهرة. لا تُحفظ في الحلقة ولا تنشئ تكليفًا أو نشرًا تلقائيًا.</p></div>
    </header>
    {feedback && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{feedback}</p>}
    <nav data-madar-tabs aria-label="مراحل إعداد الحلقة" className="flex flex-wrap gap-2">
      {([['research', 'البحث والضيوف', BookOpen], ['rundown', 'النص والرانداون', FileText], ['production', 'الإنتاج والترويج', Sparkles]] as const).map(([id, label, Icon]) =>
        <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)} className={`${button} ${tab === id ? 'border-blue-700 bg-blue-50 text-blue-900' : ''}`}>
          <Icon size={16} aria-hidden="true" />{label}
        </button>)}
    </nav>

    {tab === 'research' && <div className="grid gap-3 lg:grid-cols-2">
      <EpisodeResearchPanel episodeId={episode.id} userId={user.id} onNavigate={onNavigate || (() => {})} onRead={setResearch} />
      <section className={card} aria-labelledby="programme-guest-title">
        <h4 id="programme-guest-title" className="flex items-center gap-2 font-bold text-slate-900"><Users size={17} aria-hidden="true" />الضيوف والأسئلة المفتوحة</h4>
        {overlaps.length ? <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">حجز مؤكد قريب؛ راجع التوفر مع الضيف قبل الاعتماد.</p><ul className="mt-2 list-disc ps-5">{overlaps.map((entry, i) => <li key={`${entry.guest}-${entry.episode}-${i}`}>{entry.guest} · {entry.episode}</li>)}</ul>
        </div> : <p className="mt-2 text-sm text-slate-600">لا يظهر تعارض حجز مؤكد في بيانات المحطة المتاحة. هذا لا يؤكد توفر الضيف.</p>}
        <div className="mt-3 space-y-2">{suggestions.questions.length ? suggestions.questions.map((item, i) => <article key={`${item.topic}-${i}`} className="rounded-lg bg-slate-50 p-3">
          <p className="text-sm font-semibold text-slate-900">{item.question}</p><p className="mt-1 text-xs text-slate-600">محور: {item.topic} · {item.basis}</p>
        </article>) : <p className="text-sm text-slate-600">أضف محورًا أو زاوية محفوظة لاقتراح أسئلة مرتبطة بالسجل.</p>}</div>
        <button type="button" className={`${button} mt-3`} onClick={() => openStage('questions')}><ArrowUpLeft size={16} aria-hidden="true" />مراجعة أسئلة الحلقة</button>
        <div className="mt-4 border-t border-slate-200 pt-3">
          <h5 className="font-bold text-slate-900">اقتراحات من دليل الضيوف الظاهر</h5>
          <p className="mt-1 text-xs text-slate-600">مطابقة نصية للتخصص أو الجهة مع موضوع الحلقة. لا تثبت التوفر ولا تضيف الضيف إلى الحلقة.</p>
          {guestCandidates.length ? <ul className="mt-2 space-y-2">{guestCandidates.map(({ guest, matched, expertise, conflicts }) => <li key={guest.id} className="rounded-lg border border-slate-200 p-3">
            <p className="font-semibold text-slate-900">{guest.fullName}</p><p className="text-sm text-slate-600">{expertise || 'لا يوجد تخصص مسجل'}</p>
            <p className="mt-1 text-xs text-slate-600">تطابق في: {matched.join('، ')}</p>
            {conflicts.length ? <p className="mt-1 text-sm font-semibold text-amber-800">تعارض حجز مرصود: {conflicts.map(item => item.episode.title).join('، ')}</p>
              : <p className="mt-1 text-sm text-slate-600">التوفر غير مؤكد؛ لا يظهر تعارض حديث في الحجوزات المرئية.</p>}
          </li>)}</ul> : <p className="mt-2 text-sm text-slate-600">لا يظهر تطابق نصي في دليل الضيوف المرئي. استكمل البحث يدويًا.</p>}
          <button type="button" className={`${button} mt-2`} onClick={() => openStage('guests')}><ArrowUpLeft size={16} aria-hidden="true" />مراجعة دليل الضيوف</button>
        </div>
      </section>
    </div>}

    {tab === 'rundown' && <div className="grid gap-3 lg:grid-cols-[minmax(0,1.4fr)_minmax(260px,.6fr)]">
      <section className={card} aria-labelledby="programme-timing-title">
        <h4 id="programme-timing-title" className="font-bold text-slate-900">اقتراح ترتيب ومدد الفقرات</h4><p className="mt-1 text-sm text-slate-600">التوقيت الحسابي يعتمد على المدد المحفوظة؛ الفقرة بلا مدة لا تُقدّر تلقائيًا.</p>
        <div className="mt-3 grid gap-3 xl:grid-cols-2">
          <section aria-label="الترتيب الحالي المحفوظ" className="rounded-lg border border-slate-200 p-3">
            <h5 className="font-semibold text-slate-900">الترتيب الحالي المحفوظ</h5>
            <ol className="mt-2 divide-y divide-slate-100">{suggestions.timing.rows.map((row, index) => <li key={row.id} className="py-2 text-sm">
              <span>{index + 1}. {row.title}</span><span className="ms-2 text-slate-600">{row.seconds == null ? 'المدة غير محددة' : `${Math.floor(row.seconds / 60)}:${String(row.seconds % 60).padStart(2, '0')}`}</span>
            </li>)}</ol>
          </section>
          <section aria-label="ترتيب مقترح للمراجعة فقط" className="rounded-lg border border-blue-200 bg-blue-50/40 p-3">
            <h5 className="font-semibold text-slate-900">{suggestions.timing.proposedOrder.some(row => row.moved) ? 'ترتيب بديل للمراجعة فقط' : 'مراجعة الترتيب الحالي'}</h5>
            <p className="mt-1 text-xs text-slate-600">الاقتراح يضع المقدمة أولًا، ثم المحتوى حسب المحاور مع مواد السياق قبل النقاش، ويؤخر الفواصل والخاتمة. لا يغيّر الصفوف المحفوظة.</p>
            <ol className="mt-2 divide-y divide-blue-100">{suggestions.timing.proposedOrder.map((row, index) => <li key={row.id} className="py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2"><span>{index + 1}. {row.title}</span>{row.moved && <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs text-blue-900">من الموضع {row.currentIndex + 1}</span>}</div>
              <p className="mt-1 text-xs text-slate-600">{row.reason}</p>
            </li>)}</ol>
          </section>
        </div>
        <div className="mt-4 border-t border-slate-200 pt-3">
          <h5 className="font-bold text-slate-900">مسودات نص المقدّم</h5><p className="mt-1 text-xs text-slate-600">{suggestions.script.basis}</p>
          <ul className="mt-2 space-y-2 text-sm">{scriptOptions.map(option => <li key={option.id} className="rounded-lg bg-slate-50 p-2">
            <label className="flex min-h-11 cursor-pointer items-start gap-2"><input type="checkbox" className="mt-1 size-5" checked={selectedScriptSnippets.includes(option.id)} onChange={() => toggleScriptSnippet(option.id)} />
              <span><strong className="text-slate-700">{option.label}</strong><span className="mt-1 block text-slate-800">{option.text}</span></span></label>
          </li>)}</ul>
          <div className="mt-3 flex flex-wrap gap-2"><button type="button" className={button} disabled={!selectedScriptSnippets.length} onClick={() => void copySelectedScript()}><Copy size={16} aria-hidden="true" />{scriptCopied ? 'نُسخت النصوص المحددة' : 'نسخ النصوص المحددة'}</button>
            <button type="button" className={button} onClick={() => openStage('script')}><ArrowUpLeft size={16} aria-hidden="true" />فتح محرر نص المقدّم</button></div>
        </div>
      </section>
      <aside className={`${card} flex flex-col justify-between`}><div><div className="flex items-center gap-2"><Clock3 size={18} aria-hidden="true" /><h4 className="font-bold text-slate-900">زمن الحلقة</h4></div>
        <p className="mt-3 text-2xl font-bold text-slate-950">{suggestions.timing.summary}</p>
        {suggestions.timing.remainingSeconds >= 0 ? <p className="mt-1 text-sm text-slate-600">متبقٍ {Math.floor(suggestions.timing.remainingSeconds / 60)} دقيقة و{suggestions.timing.remainingSeconds % 60} ثانية.</p>
          : <p className="mt-1 text-sm text-rose-700">يتجاوز الرانداون الوقت المخصص بـ {Math.floor(-suggestions.timing.remainingSeconds / 60)} دقيقة و{(-suggestions.timing.remainingSeconds) % 60} ثانية.</p>}</div>
        <button type="button" className={`${button} mt-4`} onClick={() => openStage('rundown')}><ArrowUpLeft size={16} aria-hidden="true" />فتح محرر الرانداون</button></aside>
    </div>}

    {tab === 'production' && <div className="grid gap-3 lg:grid-cols-2">
      <section className={card} aria-labelledby="programme-production-title">
        <div className="flex flex-wrap items-start justify-between gap-2"><div><h4 id="programme-production-title" className="font-bold text-slate-900">خطة الإنتاج ومسودات التكليف</h4><p className="mt-1 text-sm text-slate-600">اختر الأعمال التي تريد تجهيزها للمراجعة. لا يُحدد مسؤول أو موعد ولا يُنشأ إسناد هنا.</p></div><ListChecks size={20} aria-hidden="true" /></div>
        <ul className="mt-3 space-y-2">{suggestions.productionDrafts.map(draft => <li key={draft.key} className="rounded-lg border border-slate-200 p-3">
          <label className="flex min-h-11 cursor-pointer items-start gap-3"><input type="checkbox" className="mt-1 size-5" checked={selectedDrafts.includes(draft.key)} onChange={() => toggleDraft(draft.key)} />
            <span><strong className="text-sm text-slate-900">{draft.title}</strong><span className="mt-1 block text-sm text-slate-600">{draft.detail}</span><span className="mt-1 block text-xs text-slate-500">القسم المقترح: {draft.department} · المصدر: {draft.source === 'research' ? 'البحث' : 'الحلقة'}</span></span></label>
        </li>)}</ul>
        <button type="button" className={`${button} mt-3`} disabled={!selectedDrafts.length} onClick={() => setReviewOpen(true)}><Check size={16} aria-hidden="true" />مراجعة {selectedDrafts.length || ''} مسودة تكليف</button>
        {reviewOpen && <div role="dialog" aria-modal="true" aria-labelledby="programme-task-review" className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3">
          <div className="flex items-start justify-between gap-2"><div><h5 id="programme-task-review" className="font-bold text-blue-950">مراجعة مسودات العمل</h5><p className="mt-1 text-sm text-blue-900">هذه مسودات محلية للمراجعة، وليست تكليفات محفوظة. افتح سجل الحلقة لإكمال التعيين من المسار المعتاد.</p></div><button type="button" className={button} onClick={() => setReviewOpen(false)} aria-label="إغلاق المراجعة"><ChevronDown size={16} /></button></div>
          <ul className="mt-2 space-y-1 text-sm text-blue-950">{reviewedDrafts.map(draft => <li key={programmeTaskDraftKey(episode.id, Number(dataStore.confirmedRow('episodes', episode.id)?.v || 0), draft.key)}>{draft.title} · {draft.department}</li>)}</ul>
          <div className="mt-3 flex flex-wrap gap-2"><button type="button" className={button} disabled={savingDrafts || !reviewedDrafts.length} onClick={() => void saveReviewedDrafts()}><Check size={16} aria-hidden="true" />{savingDrafts ? 'جارٍ حفظ المسودات…' : 'حفظ مسودات المراجعة'}</button>
            <button type="button" className={button} onClick={() => openStage('plan')}><ArrowUpLeft size={16} aria-hidden="true" />فتح خطة الحلقة</button></div>
        </div>}
        {savedDrafts.length > 0 && <section className="mt-4 border-t border-slate-200 pt-3" aria-label="مسودات الإنتاج المحفوظة">
          <h5 className="font-bold text-slate-900">مسودات محفوظة للمراجعة ({savedDrafts.length})</h5>
          <p className="mt-1 text-xs text-slate-600">راجع النص ثم اختر المسؤول والموعد من معالج التكليف.</p>
          <ul className="mt-2 space-y-2">{savedDrafts.map(draft => <li key={draft.id} className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
            <strong>{draft.title}</strong>
            <p className="text-slate-600">{draft.detail || 'لا توجد تفاصيل إضافية'} · {draft.department}</p>
            {draft.episodeVersion === confirmedEpisodeVersion
              ? <ContextualAssignmentButton user={user} kind="EPISODE" id={episode.id} proposalId={draft.id} />
              : <p className="text-xs text-amber-800">تغيّرت الحلقة. راجع الاقتراح واحفظ مسودة للنسخة الحالية.</p>}
          </li>)}</ul>
        </section>}
      </section>
      <section className={card} aria-labelledby="programme-promo-title">
        <h4 id="programme-promo-title" className="font-bold text-slate-900">مسودة ترويج الحلقة</h4><p className="mt-1 text-xs text-slate-600">{suggestions.promo.basis}</p>
        <dl className="mt-3 space-y-3"><div><dt className="text-xs font-semibold text-slate-600">عنوان مقترح</dt><dd className="mt-1 rounded-lg bg-slate-50 p-3 text-sm font-semibold">{suggestions.promo.title || 'أضف عنوان الحلقة'}</dd></div>
          <div><dt className="text-xs font-semibold text-slate-600">وصف موجز</dt><dd className="mt-1 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm">{suggestions.promo.description || 'أضف زاوية أو وصفًا للحلقة.'}</dd></div>
          <div><dt className="text-xs font-semibold text-slate-600">فكرة مقطع</dt><dd className="mt-1 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm">{suggestions.promo.clip || 'حدّد رسالة الحلقة.'}</dd></div></dl>
        <button type="button" className={`${button} mt-3`} onClick={() => void copyPromo()}><Copy size={16} aria-hidden="true" />{copied ? 'نُسخت المسودة' : 'نسخ للمراجعة والتحرير'}</button>
      </section>
    </div>}
  </section>;
}
