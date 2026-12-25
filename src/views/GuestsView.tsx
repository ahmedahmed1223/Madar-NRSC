import { ShowMore, useIncremental } from '../components/common/ShowMore';
import { arabicDate, fromLocalInputValue, stationTimeZone } from '../shared/dates';
import { GuestLocalTime, guestZoneLabel } from '../components/episodes/GuestLocalTime';
import { GregorianDateReadback } from '../components/common/GregorianDateReadback';
import { availableGuest } from '../shared/guestAvailability';
import { confirmDialog } from '../services/dialogs';
import { matchesRecordQuery } from '../shared/search';
import { FormPage } from '../components/common/FormPage';
import { FormSaveBar } from '../components/common/FormSaveBar';
import { ListEmptyState } from '../components/common/ListEmptyState';
import { SkeletonRows } from '../components/common/SkeletonRows';
import { useFieldIssues } from '../hooks/useFieldIssues';
import { useFormDraft } from '../hooks/useFormDraft';
import { Avatar } from '../components/common/Avatar';
import { RbacService } from '../services/rbacService';
import { useUiStyle } from '../hooks/useUiStyle';
import { countLabel } from '../shared/arabicPlural';
import { EP_NOUNS } from '../shared/episodeNouns';
import React, { useEffect, useState } from 'react';
import { Plus, Search, Phone, Mail, Edit2, Trash2, Download, Upload } from 'lucide-react';
import { Guest, User } from '../types';
import { Badge } from '../components/common/Badge';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { navigateTo } from '../services/uiEvents';
import { useLiveData } from '../hooks/useLiveData';
import { useEpisodeSummaries } from '../hooks/useEpisodeSummaries';
import { bookingStatusName, bookingStatusOf, connectionName, episodeGuestList, guestKey } from '../shared/episodePlan';
import { stationWall } from '../shared/stationTime';
import { airedGuestAppearances, guestAppearanceHistory, type GuestAppearance } from '../shared/guestAppearances';
import type { Episode, EpisodeGuest } from '../types';

const GuestTransfer = React.lazy(() => import('../components/guests/GuestTransfer')
  .then(module => ({ default: module.GuestTransfer })));
const transferButton = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';

interface GuestsViewProps {
  guests: Guest[];
  currentUser: User;
  onSaveGuest: (guest: Partial<Guest>) => boolean | Promise<boolean>;
  onDeleteGuest?: (guestId: string) => void;
  trashLink?: React.ReactNode;
}

export const GuestsView: React.FC<GuestsViewProps> = ({
  guests,
  currentUser,
  onSaveGuest,
  onDeleteGuest,
  trashLink,
}) => {
  const { isClassic, style } = useUiStyle();
  const canManage = RbacService.hasPermission(currentUser, 'guests.manage');
  const canSeeEpisode = RbacService.canOpenScreen(currentUser, 'episode-workspace');
  const canSeeBulletins = RbacService.canOpenScreen(currentUser, 'bulletins');
  useLiveData(['episodes', 'bulletins', 'bulletinStories', 'onAir', 'users', 'settings'], 60_000);
  const episodeSummaryState = useEpisodeSummaries();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSpecialty, setSelectedSpecialty] = useState('ALL');
  const [searchedGuests, setSearchedGuests] = useState<Guest[]>([]);
  const [searchState, setSearchState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const fields = useFieldIssues(isModalOpen);
  const [saveIssue, setSaveIssue] = useState('');
  const closeForm = () => { setSaveIssue(''); setIsModalOpen(false); };
  const [editingGuest, setEditingGuest] = useState<Guest | null>(null);
  const [transfer, setTransfer] = useState<'import' | 'export'>();
  const [selection, setSelection] = useState(new Set<string>());
  const [notice, setNotice] = useState('');
  useEffect(() => {
    setTransfer(undefined); setSelection(new Set()); setNotice('');
  }, [currentUser.id, canManage]);

  // Form fields
  const [fullName, setFullName] = useState('');
  const [organization, setOrganization] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [specialty, setSpecialty] = useState('');
  const [languageFilter, setLanguageFilter] = useState('');
  const [requiredAt, setRequiredAt] = useState('');
  const [languages, setLanguages] = useState('');
  const [timeZone, setTimeZone] = useState('');
  const [availableFrom, setAvailableFrom] = useState('');
  const [availableUntil, setAvailableUntil] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const draft = useFormDraft(`guest:${currentUser.id}:${editingGuest?.id || 'new'}`, isModalOpen,
    { fullName, organization, jobTitle, specialty, phone, email, notes, avatarUrl, languages, timeZone, availableFrom, availableUntil }, value => {
      setLanguages(value.languages || ''); setTimeZone(value.timeZone || '');
      setAvailableFrom(value.availableFrom || ''); setAvailableUntil(value.availableUntil || '');
      setFullName(value.fullName); setOrganization(value.organization); setJobTitle(value.jobTitle);
      setSpecialty(value.specialty); setPhone(value.phone); setEmail(value.email);
      setNotes(value.notes); setAvatarUrl(value.avatarUrl);
    });

  useEffect(() => {
    if (!searchQuery.trim()) {
      setSearchedGuests([]);
      setSearchState('idle');
      return;
    }
    const controller = new AbortController();
    setSearchState('loading');
    const timer = window.setTimeout(() => {
      void dataStore.searchCollection('guests', searchQuery, controller.signal)
        .then(rows => {
          if (controller.signal.aborted) return;
          setSearchedGuests(rows.map(row => row.d as Guest));
          setSearchState('ready');
        })
        .catch(() => { if (!controller.signal.aborted) setSearchState('error'); });
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [searchQuery, searchAttempt]);

  const SPECIALTY_PRESETS = [
    'علاقات دولية ودبلوماسية',
    'اقتصاد وأسواق مالية',
    'أمن ودفاع واستراتيجيا',
    'طاقة ونفط ومناخ',
    'ذكاء اصطناعي وتقنية',
    'قانون دستوري وتشريع',
    'شؤون اجتماعية وصحة',
  ];

  const ORG_PRESETS = [
    'مركز الدراسات الاستراتيجية',
    'جامعة الملك سعود',
    'منظمة الصحة العالمية',
    'صندوق النقد والبنك الدولي',
    'هيئة الفضاء والتقنية',
  ];


  const allGuests = Array.from(new Map([...guests, ...searchedGuests].map(guest => [guest.id, guest])).values());
  const specialties = Array.from(new Set(allGuests.map((g) => g.specialty).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ar'));

  const handleOpenAdd = () => {
    setEditingGuest(null);
    setFullName('');
    setOrganization('');
    setJobTitle('');
    setSpecialty('شؤون سياسية');
    setPhone('');
    setEmail('');
    setNotes('');
    setLanguages(''); setTimeZone(''); setAvailableFrom(''); setAvailableUntil('');
    setAvatarUrl('');
    setIsModalOpen(true);
  };

  const handleOpenEdit = (guest: Guest) => {
    setEditingGuest(guest);
    setFullName(guest.fullName);
    setOrganization(guest.organization);
    setJobTitle(guest.jobTitle);
    setSpecialty(guest.specialty);
    setPhone(guest.phone || '');
    setEmail(guest.email || '');
    setNotes(guest.notes || '');
    setLanguages(guest.languages || ''); setTimeZone(guest.timeZone || '');
    setAvailableFrom(guest.availableFrom || ''); setAvailableUntil(guest.availableUntil || '');
    setAvatarUrl(guest.avatarUrl === '/avatar.svg' ? '' : guest.avatarUrl || '');
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaveIssue('');
    setSaving(true);
    try {
      const saved = await onSaveGuest({
        id: editingGuest?.id,
        fullName: fullName.trim(),
        organization: organization.trim(),
        jobTitle: jobTitle.trim(),
        specialty: specialty.trim(),
        languages: languages.trim(), timeZone, availableFrom, availableUntil,
        phone: phone.trim(),
        email: email.trim(),
        notes: notes.trim(),
        avatarUrl: avatarUrl || '/avatar.svg',
      });
      if (saved) { draft.clearDraft(); closeForm(); }
      else setSaveIssue('لم يتأكد حفظ الضيف. راجع حالة الاتصال قبل إعادة المحاولة.');
    } catch {
      setSaveIssue('تعذر حفظ الضيف. ما زالت بياناتك في النموذج.');
    } finally { setSaving(false); }
  };

  const zone = stationTimeZone(apiService.getSettings().defaultTimezone);
  const instant = requiredAt ? Date.parse(fromLocalInputValue(requiredAt, zone)) : undefined;
  const filteredGuests = allGuests.filter((g) => {
    if (!availableGuest(g, languageFilter, instant)) return false;
    if (selectedSpecialty !== 'ALL' && g.specialty !== selectedSpecialty) return false;
    if (searchQuery.trim()) {
      return matchesRecordQuery(searchQuery, g.id, g.fullName, g.organization, g.jobTitle, g.specialty, ...(canManage ? [g.email, g.phone] : []));
    }
    return true;
  });
  const guestPage = useIncremental(filteredGuests, 48, `${searchQuery}|${selectedSpecialty}|${languageFilter}|${requiredAt}`);
  const today = stationWall(Date.now(), zone).date;
  const episodes = canSeeEpisode ? apiService.getEpisodes() : [];
  const bulletins = canSeeBulletins ? apiService.getAirShows().filter(show => show.kind === 'bulletin') : [];
  const showPaths = new Map<string, string>([
    ...episodes.map(episode => [episode.id, `/episodes/${encodeURIComponent(episode.id)}`] as const),
    ...bulletins.map(bulletin => [bulletin.id, `/bulletins/${encodeURIComponent(bulletin.id)}`] as const),
  ]);
  const airedAppearances = airedGuestAppearances([...episodes, ...bulletins], apiService.getOnAirStates(), zone);
  const followUps = new Map<string, { episode: Episode; booking: EpisodeGuest }>();
  if (canSeeEpisode) {
    const upcoming = episodes.filter(episode => episode.broadcastDate >= today && !['CANCELLED', 'BROADCASTED', 'ARCHIVED'].includes(episode.status))
      .sort((a, b) => `${a.broadcastDate}${a.startTime}`.localeCompare(`${b.broadcastDate}${b.startTime}`));
    for (const episode of upcoming) for (const booking of episodeGuestList(episode) as EpisodeGuest[]) {
      const key = guestKey(booking);
      if (key && bookingStatusOf(booking) !== 'DECLINED' && !followUps.has(key)) followUps.set(key, { episode, booking });
    }
  }
  const ownerNames = new Map(followUps.size ? apiService.getUsers().map(user => [user.id, user.fullName]) : []);

  const availabilityFilters = (
    <div className="midone-guest-availability flex flex-wrap gap-3 text-xs font-bold text-slate-700">
        <label className="grid min-w-0 max-w-full gap-1">لغة الضيف<input className="min-h-11 w-full min-w-0 max-w-full rounded-lg border px-2" placeholder={style === 'midone' ? 'مثال: العربية، الإنجليزية' : undefined} value={languageFilter} onChange={e => setLanguageFilter(e.target.value)} /></label>
        <label className="grid min-w-0 max-w-full gap-1">متاح بتوقيت المحطة ({guestZoneLabel(zone)})<input className="min-h-11 w-full min-w-0 max-w-full rounded-lg border px-2" type="datetime-local" aria-describedby="guest-availability-date-readback" value={requiredAt} onChange={e => setRequiredAt(e.target.value)} /><GregorianDateReadback id="guest-availability-date-readback" value={requiredAt} withTime /></label>
        {requiredAt && <span className="self-center">يشمل من سُجّلت أوقات توفّرهم فقط.</span>}
      </div>
  );

  return (
    <div data-midone-communication="guests" className={isClassic ? 'space-y-6' : 'space-y-4'}>
      {/* Header */}
      <div className={isClassic ? 'flex flex-col sm:flex-row sm:items-center justify-between gap-4' : 'workspace-heading'}>
        <div>
          {isClassic ? (
            <h1 className="text-xl sm:text-2xl font-bold text-slate-800 tracking-tight">
              الضيوف
            </h1>
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                الضيوف
              </h1>
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-2xs font-bold bg-blue-50 text-blue-700 border border-blue-200/70 tabular-nums">
                {countLabel(filteredGuests.length, EP_NOUNS.guest)}
              </span>
            </div>
          )}
          <p className={isClassic ? 'text-xs sm:text-sm text-slate-500 mt-1' : 'text-xs text-slate-600 mt-1'}>
            دليل الضيوف وسجل الظهور والحجوزات المقبلة المتاحة لك.{zone && <> المواعيد حسب {guestZoneLabel(zone)}.</>}
          </p>
        </div>

        <div className="workspace-actions flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {!isClassic && trashLink}
          {canManage && <>
            <button type="button" className={transferButton} onClick={() => { setNotice(''); setTransfer('import'); }}>
              <Upload size={16} aria-hidden /> استيراد الضيوف
            </button>
            <button type="button" className={transferButton} onClick={() => { setNotice(''); setTransfer('export'); }}>
              <Download size={16} aria-hidden /> تصدير الضيوف
            </button>
          </>}
          {canManage && (
          <button
            type="button"
            onClick={handleOpenAdd}
            className={isClassic
              ? 'flex items-center gap-2 min-h-11 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold self-start sm:self-auto'
              : 'inline-flex items-center gap-2 min-h-11 sm:min-h-10 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-2xs transition-colors'}
          >
            <Plus className="w-4 h-4" />
            إضافة ضيف جديد
          </button>
          )}
        </div>
      </div>

      {canManage && transfer && <React.Suspense fallback={<p role="status">جارٍ فتح أدوات الضيوف…</p>}>
        <GuestTransfer key={currentUser.id} mode={transfer} actorId={currentUser.id} selected={[...selection]}
          onClose={message => {
            setTransfer(undefined);
            if (message) { setNotice(message); setSearchAttempt(attempt => attempt + 1); }
          }} />
      </React.Suspense>}
      {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}

      {/* Filter Bar */}
      <div role="group" aria-label="تصفية دليل الضيوف" className={isClassic
        ? 'bg-white p-3 rounded-xl border border-slate-200 grid sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] sm:items-end gap-3'
        : 'midone-guest-filters midone-toolbar bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-2xs grid sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] sm:items-center gap-3'}>
        <div className="relative min-w-0">
          <Search className="w-4 h-4 text-slate-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="guests-search-input"
            type="search"
            aria-label="البحث في دليل الضيوف"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="بحث بالاسم، المؤسسة، أو التخصص..."
            autoComplete="off"
            spellCheck="false"
            className={isClassic
              ? 'w-full min-h-11 ps-10 pe-3 bg-white border border-slate-300 rounded-lg text-sm text-slate-800 placeholder:text-slate-500 focus-visible:ring-2 focus-visible:ring-blue-500'
              : 'w-full min-h-11 sm:min-h-10 ps-10 pe-3 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-sm text-slate-800 placeholder:text-slate-500 focus-visible:ring-2 focus-visible:ring-blue-500 transition-colors'}
          />
        </div>

        <div className={isClassic ? 'grid gap-1 min-w-0' : 'min-w-0'}>
          <label htmlFor="guests-specialty-filter" className={isClassic ? 'text-xs text-slate-700 font-semibold' : 'sr-only'}>مجال التخصص</label>
          <select
            id="guests-specialty-filter"
            value={selectedSpecialty}
            onChange={(e) => setSelectedSpecialty(e.target.value)}
            className={isClassic
              ? 'w-full min-w-0 min-h-11 px-3 bg-white border border-slate-300 rounded-lg text-sm text-slate-800 focus-visible:ring-2 focus-visible:ring-blue-500'
              : 'w-full min-w-0 min-h-11 sm:min-h-10 ps-3 pe-8 bg-slate-50/60 hover:bg-white focus:bg-white border border-slate-200 rounded-xl text-sm font-medium text-slate-800 focus-visible:ring-2 focus-visible:ring-blue-500 transition-colors'}
          >
            <option value="ALL">جميع المجالات</option>
            {specialties.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        {style === 'midone' && availabilityFilters}
      </div>

      {style !== 'midone' && availabilityFilters}

      {canManage && <div role="group" aria-label="تحديد الضيوف للتصدير" className="midone-guest-selection flex flex-wrap items-center gap-2 text-sm text-slate-700">
        <button type="button" className={transferButton} disabled={!guestPage.visible.length} onClick={() =>
          setSelection(new Set([...selection, ...guestPage.visible.map(item => item.id)]))}>
          تحديد الظاهر ({guestPage.visible.length})
        </button>
        <span aria-live="polite">المحدد للتصدير {selection.size}</span>
        {selection.size > 0 && <button type="button" className="min-h-11 px-2 font-semibold text-blue-700 hover:underline"
          onClick={() => setSelection(new Set())}>إلغاء التحديد</button>}
      </div>}
      {searchState === 'error' && filteredGuests.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
        <p role="alert" className="text-sm text-amber-800">تعذّر البحث في الدليل الكامل. يقتصر البحث الآن على الضيوف المحمّلين.</p>
        <button type="button" onClick={() => { document.getElementById('guests-search-input')?.focus(); setSearchAttempt(value => value + 1); }} className="min-h-11 rounded-lg px-3 text-sm font-semibold text-amber-900 underline">إعادة المحاولة</button>
      </div>}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
        {guestPage.visible.map((guest) => {
          const followUp = followUps.get(guest.id);
          const guestSummary = episodeSummaryState.status === 'ready' && episodeSummaryState.summaries.available
            ? episodeSummaryState.summaries.guestSummaries[guest.id] || {
              totalAppearances: 0,
              appearanceHistory: [],
              monthlyAppearanceCounts: {},
            }
            : undefined;
          const history = guestSummary
            ? guestAppearanceHistory({ ...guest, appearanceHistory: guestSummary.appearanceHistory }, airedAppearances.get(guest.id))
            : [];
          const latest = history[0]?.date || guestSummary?.lastAppearanceDate;
          return (
          <article
            key={guest.id}
            data-midone-guest-card=""
            className={canManage && selection.has(guest.id)
              ? 'flex min-w-0 flex-col rounded-xl border border-blue-400 bg-blue-50 p-3 ring-1 ring-blue-300 sm:p-4'
              : isClassic
              ? 'min-w-0 bg-white rounded-xl border border-slate-200 p-3 sm:p-4 flex flex-col'
              : 'min-w-0 bg-white rounded-2xl border border-slate-200/90 shadow-2xs hover:border-blue-200 transition-colors p-3.5 sm:p-4 flex flex-col wrap-anywhere'}
          >
            <div className="midone-guest-card-content space-y-3 flex-1 min-w-0">
              <div className="midone-guest-card-heading flex items-start gap-3 min-w-0">
                <Avatar src={guest.avatarUrl} name={guest.fullName} className={isClassic ? 'size-14 shrink-0 rounded-xl ring-2 ring-slate-100' : 'size-11 shrink-0 rounded-xl'} />
                <div className="min-w-0 grow [overflow-wrap:anywhere]">
                  <h2 className="font-bold text-slate-900 text-base leading-snug">{guest.fullName}</h2>
                  <p className="text-xs text-slate-500">{guest.jobTitle}</p>
                  <p className="text-xs text-blue-700 font-semibold">{guest.organization}</p>
                </div>
                {canManage && <label className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-lg hover:bg-slate-100">
                  <input type="checkbox" aria-label={'تحديد للتصدير ' + guest.fullName} checked={selection.has(guest.id)}
                    className="size-5" onChange={e => {
                      const next = new Set(selection);
                      if (e.target.checked) next.add(guest.id); else next.delete(guest.id);
                      setSelection(next);
                    }} />
                </label>}
              </div>

              {/* Specialty & last appearance */}
              <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs">
                {guest.specialty && (
                  <Badge variant="primary" size="sm" className="max-w-full whitespace-normal! leading-snug">
                    {guest.specialty}
                  </Badge>
                )}
                <p className="text-2xs text-slate-500">
                  {latest ? `آخر ظهور: ${arabicDate(latest)}` : 'لم يُسجل ظهور'}
                </p>
              </div>
              {guestSummary && <AppearanceHistory
                entries={history}
                monthCount={guestSummary.monthlyAppearanceCounts[today.slice(0, 7)] || 0}
                showPaths={showPaths}
              />}

              {followUp && <div className={isClassic
                ? 'space-y-1 pt-2 border-t border-slate-200 text-xs text-slate-700'
                : 'border-t border-slate-200 pt-2 space-y-1 text-xs text-slate-700 min-w-0'} aria-label="متابعة الظهور">
                <p className="font-bold text-slate-900">
                  {bookingStatusName(bookingStatusOf(followUp.booking))}{followUp.booking.connectionType ? ` · ${connectionName(followUp.booking.connectionType)}` : ''}
                </p>
                <p className="text-slate-600">مسؤول التواصل {ownerNames.get(followUp.booking.contactOwnerId || '') || 'غير مسند'}</p>
                <GuestLocalTime show={followUp.episode} stationZone={zone} guestZone={guest.timeZone} />
                <button type="button" onClick={() => navigateTo.emit(`/episodes/${encodeURIComponent(followUp.episode.id)}`)} className={isClassic ? 'min-h-11 font-semibold text-blue-700 hover:underline break-words' : 'min-h-11 lg:pointer-fine:min-h-9 max-w-full text-start font-semibold text-blue-700 hover:underline wrap-anywhere'}>{followUp.episode.title}</button>
              </div>}
              {/* Contact Info */}
              {canManage && (guest.phone || guest.email || guest.notes) && (
              <div className={isClassic
                ? 'text-xs text-slate-700 bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200'
                : 'text-xs text-slate-700 border-t border-slate-200 pt-1 space-y-0.5 min-w-0'}>
                {guest.phone && (
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <a href={`tel:${guest.phone.replace(/[^\d+]/g, '')}`} className="flex items-center gap-2 min-h-11 lg:pointer-fine:min-h-9 hover:text-blue-700 hover:underline min-w-0" aria-label={`اتصال بـ ${guest.fullName}: ${guest.phone}`}>
                      <Phone className="w-3.5 h-3.5 shrink-0 text-slate-500" aria-hidden />
                      <span dir="ltr" className={isClassic ? 'min-w-0 tabular-nums [overflow-wrap:anywhere]' : 'min-w-0 font-mono tabular-nums [overflow-wrap:anywhere]'}>{guest.phone}</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(guest.phone).catch(() => {});
                      }}
                      className="shrink-0 min-h-11 min-w-11 lg:pointer-fine:min-h-9 px-2 py-1 rounded-md text-2xs font-bold text-blue-700 hover:bg-blue-50"
                      aria-label={`نسخ رقم هاتف ${guest.fullName}`}
                    >
                      نسخ
                    </button>
                  </div>
                )}
                {guest.email && (
                  <a href={`mailto:${guest.email}`} className="flex items-center gap-2 min-h-11 lg:pointer-fine:min-h-9 hover:text-blue-700 hover:underline min-w-0" title={guest.email}>
                    <Mail className="w-3.5 h-3.5 shrink-0 text-slate-500" aria-hidden />
                    <span dir="ltr" className={isClassic ? 'min-w-0 [overflow-wrap:anywhere]' : 'min-w-0 font-mono [overflow-wrap:anywhere]'}>{guest.email}</span>
                  </a>
                )}
                {guest.notes && (
                  <p className="py-1 text-xs text-slate-600 line-clamp-2 [overflow-wrap:anywhere]">
                    {guest.notes}
                  </p>
                )}
              </div>
              )}
            </div>

            {isClassic ? (
              <>
                <div className="pt-4 border-t border-slate-100 mt-4 space-y-1.5 text-xs text-slate-500">
                  <span>عدد مرات الظهور: <strong className="text-slate-800 font-mono">{guestSummary?.totalAppearances ?? '—'}</strong></span>
                  {!guestSummary && (
                    <p role="status" className="text-2xs text-slate-500">
                      {episodeSummaryState.status === 'loading'
                        ? 'جارٍ تحميل العدد الدقيق...'
                        : episodeSummaryState.status === 'error'
                          ? 'تعذر تحميل العدد الدقيق.'
                          : 'عدد الظهور غير متاح لحسابك.'}
                    </p>
                  )}
                </div>
                {canManage && (
                  <div className="flex items-center gap-1 border-t border-slate-100 mt-3 pt-2">
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(guest)}
                      className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
                      aria-label={`تعديل بيانات الضيف: ${guest.fullName}`}
                      title="تعديل بيانات الضيف"
                    >
                      <Edit2 className="w-4 h-4" aria-hidden />
                    </button>

                    {onDeleteGuest && (
                      <button
                        type="button"
                        onClick={async () => {
                          if ((await confirmDialog(`هل أنت متأكد من حذف الضيف: "${guest.fullName}"؟`))) {
                            onDeleteGuest(guest.id);
                          }
                        }}
                        className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center text-red-600 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors"
                        aria-label={`حذف الضيف: ${guest.fullName}`}
                        title="حذف الضيف من الأرشيف"
                      >
                        <Trash2 className="w-4 h-4" aria-hidden />
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="pt-2 mt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 min-w-0">
                <div className="space-y-0.5 min-w-0">
                  <span>عدد مرات الظهور: <strong className="text-slate-900 font-mono tabular-nums">{guestSummary?.totalAppearances ?? '—'}</strong></span>
                  {!guestSummary && (
                    <p role="status" className="text-2xs text-slate-500">
                      {episodeSummaryState.status === 'loading'
                        ? 'جارٍ تحميل العدد الدقيق...'
                        : episodeSummaryState.status === 'error'
                          ? 'تعذر تحميل العدد الدقيق.'
                          : 'عدد الظهور غير متاح لحسابك.'}
                    </p>
                  )}
                </div>
                {canManage && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(guest)}
                      className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
                      aria-label={`تعديل بيانات الضيف: ${guest.fullName}`}
                      title="تعديل بيانات الضيف"
                    >
                      <Edit2 className="w-4 h-4" aria-hidden />
                    </button>

                    {onDeleteGuest && (
                      <button
                        type="button"
                        onClick={async () => {
                          if ((await confirmDialog(`هل أنت متأكد من حذف الضيف: "${guest.fullName}"؟`))) {
                            onDeleteGuest(guest.id);
                          }
                        }}
                        className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center text-red-600 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors"
                        aria-label={`حذف الضيف: ${guest.fullName}`}
                        title="حذف الضيف من الأرشيف"
                      >
                        <Trash2 className="w-4 h-4" aria-hidden />
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </article>
        ); })}
        {filteredGuests.length === 0 && (
          searchState === 'loading' ? (
            <SkeletonRows label="جارٍ البحث في دليل الضيوف…" rows={3} variant="cards" className="col-span-full" />
          ) : searchState === 'error' ? (
            <ListEmptyState
              message="تعذّر البحث في الدليل الكامل ولا نتائج ضمن الضيوف المحمّلين؛ جرّب إعادة المحاولة."
              action={{ label: 'إعادة المحاولة', run: () => {
                document.getElementById('guests-search-input')?.focus();
                setSearchAttempt(value => value + 1);
              } }}
            />
          ) : (
            <ListEmptyState
              message={languageFilter || requiredAt ? 'لا ضيوف يطابقون شروط التوفّر واللغة.' : searchQuery.trim() || selectedSpecialty !== 'ALL' ? 'لا ضيوف يطابقون البحث أو التخصص.' : 'لا ضيوف في الدليل بعد.'}
              action={languageFilter || requiredAt || searchQuery || selectedSpecialty !== 'ALL' ? { label: 'مسح الفلاتر', run: () => {
                setSearchQuery('');
                setSelectedSpecialty('ALL');
                setLanguageFilter(''); setRequiredAt('');
                document.getElementById('guests-search-input')?.focus();
              } } : undefined}
            />
          )
        )}
      </div>
      <ShowMore
        remaining={guestPage.remaining + (searchQuery.trim()
          ? Number(dataStore.collectionSearchHasMore('guests', searchQuery))
          : Number(dataStore.collectionHasMore('guests')))}
        onMore={() => {
          guestPage.showMore();
          if (searchQuery.trim()) void dataStore.loadMoreSearchCollection('guests', searchQuery);
          else void dataStore.loadMoreCollection('guests');
        }}
        noun="ضيف"
      />

      {/* Add/Edit Modal */}
      <FormPage drawer={!editingGuest}
        isOpen={isModalOpen}
        draft={draft}
        closeDisabled={saving}
        onClose={closeForm}
        title={editingGuest ? 'تعديل بيانات الضيف' : 'إضافة ضيف جديد للأرشيف'}
        maxWidth="md"
      >
        <form onSubmit={handleSubmit} inert={saving} aria-busy={saving} className="midone-guest-form space-y-4"
          onFocus={({ target, currentTarget }) => {
            // WebKit can leave a focused time input under the sticky bar despite scroll-margin.
            if (!target.matches('input, textarea, select')) return;
            requestAnimationFrame(() => {
              if (document.activeElement !== target) return;
              const bar = currentTarget.querySelector('[data-form-save-bar].sticky');
              if (bar && target.getBoundingClientRect().bottom > bar.getBoundingClientRect().top) {
                target.scrollIntoView({ block: 'center', inline: 'nearest' });
              }
            });
          }}>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="guest-fullname-input" className="block text-xs font-bold text-slate-700">الاسم الكامل واللقب العلمي *</label>
              {fullName && (
                <button
                  type="button"
                  onClick={() => setFullName('')}
                  className="text-2xs text-slate-500 hover:text-rose-500"
                >
                  مسح
                </button>
              )}
            </div>
            <input
              id="guest-fullname-input"
              type="text"
              required pattern=".*\S.*" {...fields.props('name', 'أدخل اسم الضيف.')}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="مثال: د. عبد الله السعيد أو سعادة السفير..."
              className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
            />
            {fields.hint('name')}
          </div>

          <div className="midone-guest-dual grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="guest-jobtitle-input" className="block text-xs font-bold text-slate-700 mb-1">المسمى الوظيفي</label>
              <input
                id="guest-jobtitle-input"
                type="text"
                value={jobTitle}
                onChange={(e) => setJobTitle(e.target.value)}
                placeholder="مثال: كبير المحللين الماليين"
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              />
            </div>
            <div>
              <label htmlFor="guest-organization-input" className="block text-xs font-bold text-slate-700 mb-1">المؤسسة / الجهة</label>
              <input
                id="guest-organization-input"
                type="text"
                list="guest-organizations"
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                placeholder="مثال: مركز الدراسات الدولية"
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              />
              <datalist id="guest-organizations">
                {[...new Set(allGuests.map(item => item.organization).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'))
                  .map(name => <option value={name} key={name} />)}
              </datalist>
            </div>
          </div>

          {/* Quick Organization Presets */}
          <div className="midone-guest-presets flex flex-wrap gap-1">
            <span className="text-2xs text-slate-500 font-bold">مقترحات جهات:</span>
            {ORG_PRESETS.map((org) => (
              <button
                key={org}
                type="button"
                onClick={() => setOrganization(org)}
                className="text-2xs bg-slate-100 hover:bg-blue-50 text-slate-600 hover:text-blue-700 px-1.5 py-0.5 rounded transition-colors"
              >
                {org}
              </button>
            ))}
          </div>

          <div>
            <label htmlFor="guest-specialty-input" className="block text-xs font-bold text-slate-700 mb-1">مجال التخصص والخبرة</label>
            <input
              id="guest-specialty-input"
              type="text"
              value={specialty}
              onChange={(e) => setSpecialty(e.target.value)}
              placeholder="مثال: علاقات دولية، نفط وغاز، ذكاء اصطناعي"
              className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
            />
            {/* Quick Specialty Chips */}
            <div className="mt-1.5 flex flex-wrap gap-1">
              {SPECIALTY_PRESETS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => setSpecialty(sp)}
                  className={`text-2xs px-2 py-0.5 rounded-full transition-all ${
                    specialty === sp
                      ? 'bg-blue-600 text-white font-bold'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-600'
                  }`}
                >
                  {sp}
                </button>
              ))}
            </div>
          </div>

          <div className="midone-guest-dual grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="guest-phone-input" className="block text-xs font-bold text-slate-700 mb-1">رقم الهاتف والتواصل المباشر</label>
              <input
                id="guest-phone-input"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+966 50 000 0000"
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-left font-mono text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                dir="ltr"
              />
            </div>
            <div>
              <label htmlFor="guest-email-input" className="block text-xs font-bold text-slate-700 mb-1">البريد الإلكتروني</label>
              <input
                id="guest-email-input"
                {...fields.props('email', 'أدخل بريدًا إلكترونيًا صالحًا مثل name@example.com.')}
                type="email"
                inputMode="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="expert@domain.com"
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-left font-mono text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                dir="ltr"
              />
              {fields.hint('email')}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="guest-avatar-input" className="block text-xs font-bold text-slate-700">رابط الصورة الشخصية</label>
              {avatarUrl && (
                <button
                  type="button"
                  onClick={() => setAvatarUrl('')}
                  className="text-2xs text-slate-500 hover:text-rose-500"
                >
                  مسح
                </button>
              )}
            </div>
            <input
              id="guest-avatar-input"
              type="url"
              inputMode="url"
              autoCapitalize="none"
              spellCheck="false"
              value={avatarUrl}
              onChange={(e) => setAvatarUrl(e.target.value)}
              placeholder="https://...jpg"
              className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-left font-mono text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              dir="ltr"
            />
          </div>

          <div>
            <label htmlFor="guest-notes-textarea" className="block text-xs font-bold text-slate-700 mb-1">ملاحظات التحرير والتنسيق والتوفر</label>
            <textarea
              id="guest-notes-textarea"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="أي قيود أو اشتراطات إضافية..."
              className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
            />
          </div>

          <fieldset className="min-w-0 grid gap-3 text-xs font-bold text-slate-700 sm:grid-cols-2">
            <legend className="mb-2">التوفّر اليومي بتوقيت الضيف</legend>
            <label className="grid gap-1">اللغات (افصل بفاصلة)<input className="min-h-11 w-full min-w-0 max-w-full rounded-lg border px-2" value={languages} onChange={e => setLanguages(e.target.value)} /></label>
            <label className="grid gap-1">المنطقة الزمنية
              <select className="min-h-11 min-w-0 rounded-lg border px-2" value={timeZone} {...fields.props('zone', 'اختر المنطقة الزمنية للضيف.')} required={!!availableFrom || !!availableUntil} onChange={e => setTimeZone(e.target.value)}>
                <option value="">غير محددة</option>
                {[...new Set(['UTC', zone, timeZone, 'Asia/Hebron', 'Asia/Gaza', ...(Intl.supportedValuesOf?.('timeZone') || [])])].filter(Boolean).map(tz => <option key={tz} value={tz}>{guestZoneLabel(tz)} · {tz}</option>)}
              </select>
              {fields.hint('zone')}
            </label>
            <label className="grid min-w-0 max-w-full gap-1">متاح من<input className="min-h-11 w-full min-w-0 max-w-full rounded-lg border px-2" type="time" value={availableFrom} {...fields.props('from', 'حدد بداية التوفّر.')} required={!!availableUntil} onChange={e => { setAvailableFrom(e.target.value); if (!e.target.value && !availableUntil) fields.reset(); }} />{fields.hint('from')}</label>
            <label className="grid min-w-0 max-w-full gap-1">متاح إلى<input className="min-h-11 w-full min-w-0 max-w-full rounded-lg border px-2" type="time" value={availableUntil} {...fields.props('until', 'حدد نهاية التوفّر.')} required={!!availableFrom} onChange={e => { setAvailableUntil(e.target.value); if (!e.target.value && !availableFrom) fields.reset(); }} />{fields.hint('until')}</label>
          </fieldset>
          {/* Offset the drawer's bottom padding so fields cannot peek out under the bar. */}
          <FormSaveBar saving={saving} error={saveIssue} draft={draft}
            className="[.form-drawer_&]:-bottom-[max(2rem,env(safe-area-inset-bottom))] [.form-drawer_&]:pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            <button
              type="button"
              onClick={() => void draft.close(closeForm)}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-xs font-bold bg-blue-600 text-white rounded-xl hover:bg-blue-700 shadow-xs"
            >
              حفظ في الأرشيف
            </button>
          </FormSaveBar>
        </form>
      </FormPage>
    </div>
  );
};

function AppearanceHistory({ entries, monthCount, showPaths }: {
  entries: GuestAppearance[];
  monthCount: number;
  showPaths: ReadonlyMap<string, string>;
}) {
  return (
    <details className="border-t border-slate-100 text-xs text-slate-700">
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2 font-semibold">
        <span>سجل الظهور</span><span className="text-slate-600">هذا الشهر <bdi>{monthCount}</bdi></span>
      </summary>
      {entries.length === 0 ? <p className="pb-2">لا توجد مشاركات موثقة.</p> : (
        <ul className="space-y-2 pb-2">
          {entries.slice(0, 5).map(entry => (
            <li key={entry.episodeId} className="min-w-0 rounded-md bg-slate-50 p-2 [overflow-wrap:anywhere]">
              <p>{arabicDate(entry.date)}{entry.programName ? ` · ${entry.programName}` : ''}</p>
              {showPaths.has(entry.episodeId) ? (
                <button type="button" className="min-h-11 text-start font-semibold text-blue-700 hover:underline" onClick={() => navigateTo.emit(showPaths.get(entry.episodeId)!)}>{entry.episodeTitle}</button>
              ) : <p className="mt-1 font-semibold">{entry.episodeTitle}</p>}
              {entry.topics.length > 0 && <p>{entry.topics.join('، ')}</p>}
              <p>اختبار الاتصال · {entry.connectionQuality
                ? ({ PASSED: 'ناجح', FAILED: 'متعثّر', PENDING: 'بانتظار الاختبار', NOT_REQUIRED: 'غير مطلوب' })[entry.connectionQuality]
                : 'غير مسجل'}</p>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
