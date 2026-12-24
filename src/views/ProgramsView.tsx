import { isProgramPresenterAccount, isProgramProducerAccount, programAssignmentLabel, type ProgramAssignment } from '../shared/programAssignments';
import { stationsOf, stationScope, stationGroupsOf } from '../shared/stations';
import { PROGRAM_CADENCES, type ProgramCadence } from '../shared/programClassification';
import { minutesLabel } from '../shared/durations';
import { confirmDialog } from '../services/dialogs';
import { matchesQuery } from '../shared/search';
import { SearchableSelect } from '../components/common/SearchableSelect';
import { FormPage } from '../components/common/FormPage';
import { ListEmptyState } from '../components/common/ListEmptyState';
import { useFormDraft } from '../hooks/useFormDraft';
import { RbacService } from '../services/rbacService';
import { useUiStyle } from '../hooks/useUiStyle';
import { countLabel } from '../shared/arabicPlural';
import { EP_NOUNS } from '../shared/episodeNouns';
import React, { useState , useEffect} from 'react';
import { Plus, Video, Edit2, Trash2, Search, Eye, X, Tv } from 'lucide-react';
import { Episode, Program, ProgramType, User } from '../types';
import { Badge } from '../components/common/Badge';
import { ProgramTeamField } from '../components/programs/ProgramTeamField';
import { arabicDate, stationTimeZone } from '../shared/dates';
import { nextProgrammeEpisodes } from '../shared/productionPreflight';
import { apiService } from '../services/api';
import { navigateTo } from '../services/uiEvents';
import { useLiveData } from '../hooks/useLiveData';
import { useEpisodeSummaries } from '../hooks/useEpisodeSummaries';

interface ProgramsViewProps {
  programs: Program[];
  programTypes: ProgramType[];
  currentUser: User;
  onSaveProgram: (program: Partial<Program>) => boolean | Promise<boolean>;
  onSelectProgramEpisodes: (programId: string) => void;
  onSelectProgram?: (programId: string) => void;
  onDeleteProgram?: (programId: string) => void;
  /** Opens the edit form for this program on arrival (e.g. from the program page). */
  initialEditProgramId?: string | null;
  onInitialEditHandled?: () => void;
  openNewRequest?: boolean;
  onOpenNewHandled?: () => void;
  trashLink?: React.ReactNode;
}



const choiceClass = 'w-full min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-800 focus-visible:outline-blue-600';
const DURATION_PRESETS = [30, 45, 50, 60, 90];

export const ProgramsView: React.FC<ProgramsViewProps> = ({
  programs = [],
  programTypes = [],
  currentUser,
  onSaveProgram,
  onSelectProgramEpisodes,
  onSelectProgram,
  onDeleteProgram,
  initialEditProgramId,
  onInitialEditHandled,
  openNewRequest,
  onOpenNewHandled,
  trashLink,
}) => {
  const { isClassic } = useUiStyle();
  const canManage = RbacService.hasPermission(currentUser, 'programs.manage');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<Program['status'] | 'ALL'>('ALL');
  const [missingCrew, setMissingCrew] = useState(false);
  const [order, setOrder] = useState<'default' | 'title' | 'newest' | 'next'>('default');
  const [layout, setLayout] = useState<'list' | 'cards'>('list');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingProgram, setEditingProgram] = useState<Program | null>(null);
  useLiveData(['episodes', 'settings', 'users', 'resources', 'programTypes'], 60_000);
  const episodeSummaryState = useEpisodeSummaries();

  // Form states
  const [name, setName] = useState('');
  const [shortName, setShortName] = useState('');
  const [description, setDescription] = useState('');
  const [typeId, setTypeId] = useState(programTypes[0]?.id || '');
  const [broadcastCadence, setBroadcastCadence] = useState<ProgramCadence | ''>('');
  const [isExclusive, setIsExclusive] = useState(false);
  const [presenterName, setPresenterName] = useState('');
  const [presenterId, setPresenterId] = useState('');
  const [presenterAssignment, setPresenterAssignment] = useState<ProgramAssignment>('LATER');
  const [producerName, setProducerName] = useState('');
  const [producerId, setProducerId] = useState('');
  const [producerAssignment, setProducerAssignment] = useState<ProgramAssignment>('LATER');
  const [studioAssignment, setStudioAssignment] = useState<ProgramAssignment>('LATER');
  const [broadcastDays, setBroadcastDays] = useState<string[]>(['الأحد']);
  const [broadcastTime, setBroadcastTime] = useState('20:00');
  const [durationMinutes, setDurationMinutes] = useState(50);
  const [channelName, setChannelName] = useState('');
  const [studioName, setStudioName] = useState('');
  const [coverImageUrl, setCoverImageUrl] = useState('');
  const [status, setStatus] = useState<Program['status']>('ACTIVE');
  const [notes, setNotes] = useState('');
  const [teamMembers, setTeamMembers] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const directory = apiService.getUsers();
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const allowedStations = stationScope(stations, currentUser, stationGroupsOf(settings));
  const allStations = RbacService.hasPermission(currentUser, 'system.settings');
  const presenters = directory.filter(user => isProgramPresenterAccount(user) &&
    (!user.stationId || allStations || allowedStations.has(user.stationId))).sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar'));
  const selectedPresenter = presenters.find(user => user.id === presenterId && user.fullName === presenterName);
  const historicalPresenter = !!editingProgram?.presenterName && editingProgram.presenterName === presenterName &&
    (editingProgram.presenterId || '') === presenterId;
  const producers = directory.filter(isProgramProducerAccount).sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar'));
  const employeeLabel = (user: User) => [user.fullName, stations.find(station => station.id === user.stationId)?.name]
    .filter(Boolean).join(' · ');
  const selectedProducer = producers.some(user => user.id === producerId && user.fullName === producerName);
  const studios = [...new Set(apiService.getResources(false).filter(resource => resource.kind === 'STUDIO' && resource.isActive !== false).map(resource => resource.name))]
    .sort((a, b) => a.localeCompare(b, 'ar'));
  const draft = useFormDraft(`program:${currentUser.id}:${editingProgram?.id || 'new'}`, isModalOpen,
    { name, shortName, description, typeId, broadcastCadence, isExclusive, presenterName, presenterId, presenterAssignment, producerName, producerId, producerAssignment, studioAssignment, broadcastDays,
      broadcastTime, durationMinutes, channelName, studioName, coverImageUrl, status, notes, teamMembers }, value => {
      setName(value.name); setShortName(value.shortName); setDescription(value.description);
      setTypeId(value.typeId); setBroadcastCadence(value.broadcastCadence || ''); setIsExclusive(!!value.isExclusive); setPresenterName(value.presenterName || ''); setPresenterId(value.presenterId || ''); setProducerName(value.producerName || ''); setProducerId(value.producerId || '');
      setPresenterAssignment(value.presenterAssignment || (value.presenterName ? 'ASSIGNED' : 'LATER'));
      setProducerAssignment(value.producerAssignment || (value.producerName ? 'ASSIGNED' : 'LATER'));
      setStudioAssignment(value.studioAssignment || (value.studioName ? 'ASSIGNED' : 'LATER'));
      setBroadcastDays(value.broadcastDays); setBroadcastTime(value.broadcastTime);
      setDurationMinutes(value.durationMinutes); setChannelName(value.channelName);
      setStudioName(value.studioName); setCoverImageUrl(value.coverImageUrl);
      setStatus(value.status || 'ACTIVE'); setNotes(value.notes || '');
      setTeamMembers(Array.isArray(value.teamMembers) ? value.teamMembers : []);
    });

  const daysOfWeek = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];

  const handleOpenAddModal = () => {
    setEditingProgram(null);
    setName('');
    setShortName('');
    setDescription('');
    setTypeId(programTypes[0]?.id || '');
    setBroadcastCadence('');
    setIsExclusive(false);
    setPresenterName('');
    setPresenterId('');
    setPresenterAssignment('LATER');
    setProducerName('');
    setProducerId('');
    setProducerAssignment('LATER');
    setStudioAssignment('LATER');
    setBroadcastDays(['الأحد']);
    setBroadcastTime('20:00');
    setDurationMinutes(50);
    setChannelName(apiService.getSettings().primaryChannelName || 'القناة الإخبارية الأولى');
    setStudioName('');
    setCoverImageUrl('');
    setStatus('ACTIVE');
    setNotes('');
    setTeamMembers([currentUser.fullName]);
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (prog: Program) => {
    setEditingProgram(prog);
    setName(prog.name);
    setShortName(prog.shortName);
    setDescription(prog.description);
    setTypeId(prog.typeId);
    setBroadcastCadence(prog.broadcastCadence || '');
    setIsExclusive(!!prog.isExclusive);
    setPresenterName(prog.presenterName || '');
    setPresenterId(prog.presenterId || '');
    setPresenterAssignment(prog.presenterAssignment || (prog.presenterName ? 'ASSIGNED' : 'LATER'));
    setProducerName(prog.producerName || '');
    setProducerId(prog.producerId || '');
    setProducerAssignment(prog.producerAssignment || (prog.producerName ? 'ASSIGNED' : 'LATER'));
    setStudioAssignment(prog.studioAssignment || (prog.studioName ? 'ASSIGNED' : 'LATER'));
    setBroadcastDays(prog.broadcastDays);
    setBroadcastTime(prog.broadcastTime);
    setDurationMinutes(prog.durationMinutes);
    setChannelName(prog.channelName);
    setStudioName(prog.studioName);
    setCoverImageUrl(prog.coverImageUrl || '');
    setStatus(prog.status || 'ACTIVE');
    setNotes(prog.notes || '');
    setTeamMembers(prog.teamMembers || []);
    setIsModalOpen(true);
  };

  useEffect(() => {
    if (!openNewRequest) return;
    if (canManage && !isModalOpen) handleOpenAddModal();
    onOpenNewHandled?.();
    // Open once per request, using the current form defaults.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openNewRequest]);

  useEffect(() => {
    if (!initialEditProgramId) return;
    const prog = programs.find((p) => p.id === initialEditProgramId);
    if (prog && canManage) handleOpenEditModal(prog);
    onInitialEditHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEditProgramId]);

  const handleToggleDay = (day: string) => {
    if (broadcastDays.includes(day)) {
      if (broadcastDays.length > 1) {
        setBroadcastDays(broadcastDays.filter((d) => d !== day));
      }
    } else {
      setBroadcastDays([...broadcastDays, day]);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
    const typeObj = programTypes.find((t) => t.id === typeId);

    const saved = await onSaveProgram({
      id: editingProgram?.id,
      name,
      shortName: shortName || name,
      description,
      typeId,
      broadcastCadence: broadcastCadence || undefined,
      isExclusive,
      typeName: typeObj?.nameAr || typeObj?.name || 'نشرة إخبارية',
      presenterName,
      presenterId,
      presenterAssignment,
      producerName,
      producerId,
      producerAssignment,
      studioAssignment,
      broadcastDays,
      broadcastTime,
      durationMinutes: Number(durationMinutes) || 50,
      channelName,
      studioName,
      coverImageUrl: coverImageUrl || '',
      status,
      notes: notes.trim() || undefined,
      teamMembers,
    });

    if (saved) { draft.clearDraft(); setIsModalOpen(false); }
    } finally { setSaving(false); }
  };

  const filteredPrograms = (programs || []).filter((p) => {
    if (missingCrew && (p.producerAssignment || (p.producerName ? 'ASSIGNED' : 'LATER')) === 'ASSIGNED'
      && (p.presenterAssignment || (p.presenterName ? 'ASSIGNED' : 'LATER')) === 'ASSIGNED') return false;
    if ((selectedType !== 'ALL' && p.typeId !== selectedType) || (statusFilter !== 'ALL' && (p.status || 'ACTIVE') !== statusFilter)) return false;
    if (searchQuery.trim()) {
      return matchesQuery(searchQuery, p.name, p.shortName, p.presenterName, p.producerName, p.channelName, p.studioName);
    }
    return true;
  });
  const canSeeEpisodes = RbacService.canOpenScreen(currentUser, 'episode-workspace');
  const upcoming = (layout === 'list' || order === 'next') && canSeeEpisodes
    ? nextProgrammeEpisodes(apiService.getEpisodes(), Date.now(), stationTimeZone(apiService.getSettings().defaultTimezone))
    : new Map<string, Episode>();
  const nextTime = (programId: string) => {
    const episode = upcoming.get(programId);
    return episode ? episode.broadcastDate + ' ' + episode.startTime : '9999';
  };
  if (order !== 'default' && (order !== 'next' || canSeeEpisodes)) {
    filteredPrograms.sort((a, b) => {
      const primary = order === 'newest' ? (b.createdAt || '').localeCompare(a.createdAt || '')
        : order === 'next' ? nextTime(a.id).localeCompare(nextTime(b.id)) : 0;
      return primary || a.name.localeCompare(b.name, 'ar');
    });
  }

  return (
    <div className={isClassic ? 'space-y-6' : 'space-y-4'}>
      {/* Header */}
      <div className="workspace-heading">
        <div>
          {isClassic ? (
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
              البرامج
            </h1>
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                البرامج
              </h1>
              <span role="status" className="inline-flex items-center px-2.5 py-0.5 rounded-full text-2xs font-bold bg-blue-50 text-blue-700 border border-blue-200/70 tabular-nums">
                {filteredPrograms.length === programs.length
                  ? countLabel(programs.length, EP_NOUNS.program)
                  : `${filteredPrograms.length} من ${programs.length} برنامجًا`}
              </span>
            </div>
          )}
          <p className="text-xs text-slate-600 mt-1">
            البرامج وطواقمها ومواعيد بثها واستوديوهاتها.
          </p>
        </div>

        <div className={isClassic ? 'self-start sm:self-auto' : 'workspace-actions flex flex-wrap items-center gap-2 self-start sm:self-auto'}>
          {!isClassic && trashLink}
          {!isClassic && RbacService.hasPermission(currentUser, 'system.settings') && (
            <button
              type="button"
              onClick={() => navigateTo.emit('/settings/programme-types')}
              className="inline-flex min-h-11 sm:min-h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-700 hover:bg-slate-50 shadow-2xs transition-colors"
            >
              إدارة أنواع البرامج
            </button>
          )}
          {canManage && (
          <button
            type="button"
            onClick={handleOpenAddModal}
            className={isClassic
              ? 'min-h-11 flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-2xs transition-colors self-start sm:self-auto'
              : 'inline-flex min-h-11 sm:min-h-10 items-center gap-2 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-2xs transition-colors'}
          >
            <Plus className="w-4 h-4" />
            إضافة برنامج جديد
          </button>
          )}
        </div>
      </div>

      {/* Filter Bar */}
      <div className={isClassic
        ? 'bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-2xs flex flex-wrap items-end gap-2.5'
        : 'midone-toolbar bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-2xs flex flex-col lg:flex-row lg:flex-wrap lg:items-center gap-2.5'}>
        <div className={isClassic ? 'relative w-full sm:w-56 xl:w-64' : 'relative w-full min-w-0 lg:flex-[1_1_14rem]'}>
          <Search className="w-4 h-4 text-slate-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="programs-search-input"
            type="search"
            aria-label="بحث عن برنامج"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="بحث بالاسم، مقدم البرنامج، أو المنتج..."
            autoComplete="off"
            spellCheck="false"
            className={isClassic
              ? 'w-full ps-10 pe-8 py-2.5 bg-slate-50/70 border border-slate-200 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all'
              : 'w-full min-h-11 sm:min-h-10 ps-10 pe-10 bg-slate-50/70 border border-slate-200 rounded-xl text-xs text-slate-800 placeholder:text-slate-500 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all [&::-webkit-search-cancel-button]:hidden'}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute end-0 top-1/2 -translate-y-1/2 grid min-h-11 min-w-11 place-items-center text-slate-600"
              aria-label="مسح البحث"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className={isClassic ? 'flex items-center gap-2 w-full sm:w-auto' : 'min-w-0 lg:w-44'}>
          <label htmlFor="programs-type-filter" className={isClassic ? 'text-xs text-slate-600 shrink-0 font-semibold' : 'sr-only'}>نوع البرنامج:</label>
          <select
            id="programs-type-filter"
            value={selectedType}
            onChange={(e) => setSelectedType(e.target.value)}
            className={isClassic
              ? 'px-3.5 py-2.5 border border-slate-200 rounded-xl text-xs bg-white text-slate-800 font-semibold focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 w-full sm:w-auto transition-all'
              : 'min-h-11 sm:min-h-10 w-full ps-3 pe-8 border border-slate-200 rounded-xl text-xs bg-slate-50/60 hover:bg-white focus:bg-white text-slate-800 font-semibold focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all'}
          >
            <option value="ALL">جميع الأنواع ({programTypes.length})</option>
            {programTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.nameAr || t.name || 'نوع بلا اسم'}
              </option>
            ))}
          </select>
          {isClassic && RbacService.hasPermission(currentUser, 'system.settings') && <button type="button"
            onClick={() => navigateTo.emit('/settings/programme-types')}
            className="min-h-11 px-2 text-xs font-semibold text-blue-700 underline sm:min-h-8">
            إدارة أنواع البرامج
          </button>}
        </div>
        <label className="inline-flex min-h-11 items-center gap-2 text-xs font-semibold text-slate-700">
          <input type="checkbox" checked={missingCrew} onChange={event => setMissingCrew(event.target.checked)} />
          طاقم ناقص (منتج أو مقدّم)
        </label>
        {isClassic ? (
          <>
            <label className="grid min-w-24 gap-1 text-2xs font-semibold text-slate-600">حالة البرنامج
              <select className="min-h-11 rounded-xl border border-slate-200 bg-white px-2.5 text-sm" value={statusFilter} onChange={event => {
                setStatusFilter(event.target.value as Program['status'] | 'ALL');
              }}>
                <option value="ALL">كل الحالات</option><option value="ACTIVE">نشط</option>
                <option value="HIATUS">متوقف مؤقتًا</option><option value="ARCHIVED">مؤرشف</option>
              </select>
            </label>
            <label className="grid min-w-24 gap-1 text-2xs font-semibold text-slate-600">ترتيب البرامج
              <select className="min-h-11 rounded-xl border border-slate-200 bg-white px-2.5 text-sm" value={order === 'next' && !canSeeEpisodes ? 'default' : order}
                onChange={event => setOrder(event.target.value as typeof order)}>
                <option value="default">ترتيب الدليل</option><option value="title">الاسم</option><option value="newest">الأحدث</option>
                {canSeeEpisodes && <option value="next">موعد الحلقة التالية</option>}
              </select>
            </label>
          </>
        ) : (
          <div className="grid grid-cols-2 lg:flex lg:items-center gap-2.5 shrink-0">
            <label className="min-w-0 lg:w-36">
              <span className="sr-only">حالة البرنامج</span>
              <select className="min-h-11 sm:min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50/60 hover:bg-white focus:bg-white ps-3 pe-8 text-xs font-semibold text-slate-800 transition-all" value={statusFilter} onChange={event => {
                setStatusFilter(event.target.value as Program['status'] | 'ALL');
              }}>
                <option value="ALL">كل الحالات</option><option value="ACTIVE">نشط</option>
                <option value="HIATUS">متوقف مؤقتًا</option><option value="ARCHIVED">مؤرشف</option>
              </select>
            </label>
            <label className="min-w-0 lg:w-40">
              <span className="sr-only">ترتيب البرامج</span>
              <select className="min-h-11 sm:min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50/60 hover:bg-white focus:bg-white ps-3 pe-8 text-xs font-semibold text-slate-800 transition-all" value={order === 'next' && !canSeeEpisodes ? 'default' : order}
                onChange={event => setOrder(event.target.value as typeof order)}>
                <option value="default">ترتيب الدليل</option><option value="title">الاسم</option><option value="newest">الأحدث</option>
                {canSeeEpisodes && <option value="next">موعد الحلقة التالية</option>}
              </select>
            </label>
          </div>
        )}
        <div role="group" aria-label="عرض البرامج" className={isClassic ? 'inline-flex gap-1 rounded-2xl border border-slate-200/80 bg-slate-100/80 p-1 sm:ms-auto' : 'inline-flex gap-1 rounded-xl border border-slate-200/80 bg-slate-100/80 p-1 lg:ms-auto shrink-0 self-start sm:self-auto'}>
          <button type="button" aria-pressed={layout === 'list'} onClick={() => setLayout('list')} className={`min-h-11 sm:min-h-9 rounded-lg px-3.5 text-xs font-bold transition-colors ${layout === 'list' ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-700 hover:bg-white'}`}>القائمة</button>
          <button type="button" aria-pressed={layout === 'cards'} onClick={() => setLayout('cards')} className={`min-h-11 sm:min-h-9 rounded-lg px-3.5 text-xs font-bold transition-colors ${layout === 'cards' ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-700 hover:bg-white'}`}>البطاقات</button>
        </div>
      </div>

      {isClassic && <p className="text-sm text-slate-700" role="status">{filteredPrograms.length} من {programs.length} برنامجًا</p>}
      {!filteredPrograms.length && <ListEmptyState
        message={programs.length ? 'لا توجد برامج مطابقة للبحث.' : 'لا توجد برامج في الدليل بعد.'}
        action={missingCrew || searchQuery || selectedType !== 'ALL' || statusFilter !== 'ALL' ? { label: 'مسح الفلاتر', run: () => {
          setMissingCrew(false);
          setSearchQuery('');
          setSelectedType('ALL');
          setStatusFilter('ALL');
          document.getElementById('programs-search-input')?.focus();
        } } : undefined}
      />}
      {layout === 'list' && filteredPrograms.length > 0 && <ul aria-label="قائمة البرامج" className={isClassic
        ? 'divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white px-3'
        : 'midone-record-list divide-y divide-slate-100 rounded-2xl border border-slate-200/90 bg-white shadow-2xs overflow-hidden'}>
        {filteredPrograms.map(program => {
          const episode = upcoming.get(program.id);
          if (isClassic) {
            return <li key={program.id} className="grid gap-x-4 gap-y-1 py-3 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1.5fr)_minmax(0,1fr)]">
              <div className="min-w-0">
                <h2><button type="button" onClick={() => (onSelectProgram ?? onSelectProgramEpisodes)(program.id)} aria-label={`فتح ملف البرنامج: ${program.name}`} className="min-h-11 text-start text-base font-bold text-blue-700 hover:underline break-words">{program.name}</button></h2>
                <p className="text-xs text-slate-700">{program.typeName}{program.studioName ? ` · ${program.studioName}` : ''}</p>
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-700">الحلقة القادمة</p>
                {episode ? <>
                  <button type="button" onClick={() => navigateTo.emit(`/episodes/${encodeURIComponent(episode.id)}`)} className="min-h-11 text-start text-sm font-semibold text-blue-700 hover:underline break-words">{episode.title}</button>
                  <p className="text-xs text-slate-700 tabular-nums">{arabicDate(episode.broadcastDate)} · {episode.startTime}</p>
                </> : <p className="text-sm text-slate-700 mt-1">لا توجد حلقة قادمة مجدولة</p>}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-700">المنتج</p>
                <p className="text-sm text-slate-900 mt-1 break-words">{programAssignmentLabel(program.producerName, program.producerAssignment, 'بلا منتج')}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {canManage && <button type="button" onClick={() => handleOpenEditModal(program)} className="min-h-11 text-xs font-semibold text-blue-700 hover:underline" aria-label={`تعديل بيانات البرنامج: ${program.name}`}>تعديل</button>}
                  {canManage && onDeleteProgram && <button type="button" onClick={async () => { if (await confirmDialog(`هل أنت متأكد من حذف البرنامج: "${program.name}"؟`)) onDeleteProgram(program.id); }} className="min-h-11 text-xs font-semibold text-rose-700 hover:underline" aria-label={`حذف البرنامج: ${program.name}`}>حذف</button>}
                </div>
              </div>
            </li>;
          }
          return <li key={program.id} className="grid gap-x-4 gap-y-2.5 px-4 py-3 wrap-anywhere md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.4fr)_minmax(0,0.8fr)_auto] sm:items-center hover:bg-slate-50/60 transition-colors">
            <div className="flex items-start gap-3 min-w-0">
              <div className="size-10 rounded-xl bg-blue-50 text-blue-700 border border-blue-100 grid place-items-center shrink-0" aria-hidden="true">
                <Tv className="w-5 h-5" />
              </div>
              <div className="min-w-0 space-y-1">
                <h2><button type="button" onClick={() => (onSelectProgram ?? onSelectProgramEpisodes)(program.id)} aria-label={`فتح ملف البرنامج: ${program.name}`} className="min-h-11 lg:pointer-fine:min-h-9 max-w-full text-start text-base font-bold text-slate-900 hover:text-blue-700 hover:underline transition-colors wrap-anywhere">{program.name}</button></h2>
                <div className="flex flex-wrap items-center gap-1.5 text-2xs">
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full font-semibold bg-slate-100 text-slate-700 border border-slate-200/80">{program.typeName}</span>
                  {program.studioName && <span className="inline-flex items-center px-2 py-0.5 rounded-full font-semibold bg-blue-50/70 text-blue-700 border border-blue-200/70">{program.studioName}</span>}
                </div>
              </div>
            </div>
            <div className="min-w-0">
              <p className="text-2xs font-semibold text-slate-500 mb-0.5">الحلقة القادمة</p>
              {episode ? <>
                <button type="button" onClick={() => navigateTo.emit(`/episodes/${encodeURIComponent(episode.id)}`)} className="min-h-11 lg:pointer-fine:min-h-9 max-w-full text-start text-sm font-semibold text-blue-700 hover:underline wrap-anywhere">{episode.title}</button>
                <p className="text-2xs text-slate-600 tabular-nums mt-0.5">
                  {arabicDate(episode.broadcastDate)} · <span dir="ltr" className="font-mono">{episode.startTime}</span>
                </p>
              </> : <p className="text-xs text-slate-500">لا توجد حلقة قادمة مجدولة</p>}
            </div>
            <div className="min-w-0">
              <p className="text-2xs font-semibold text-slate-500 mb-0.5">المنتج</p>
              <p className="text-xs font-bold text-slate-800 break-words">{programAssignmentLabel(program.producerName, program.producerAssignment, 'بلا منتج')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
              {canManage && <button type="button" onClick={() => handleOpenEditModal(program)} className="inline-flex min-h-11 min-w-11 lg:pointer-fine:min-h-9 lg:pointer-fine:min-w-9 items-center justify-center rounded-lg text-slate-600 hover:text-blue-700 hover:bg-blue-50 transition-colors" title="تعديل بيانات البرنامج" aria-label={`تعديل بيانات البرنامج: ${program.name}`}><Edit2 size={16} aria-hidden /></button>}
              {canManage && onDeleteProgram && <button type="button" onClick={async () => { if (await confirmDialog(`هل أنت متأكد من حذف البرنامج: "${program.name}"؟`)) onDeleteProgram(program.id); }} className="inline-flex min-h-11 min-w-11 lg:pointer-fine:min-h-9 lg:pointer-fine:min-w-9 items-center justify-center rounded-lg text-red-600 hover:text-red-700 hover:bg-red-50 transition-colors" title="حذف البرنامج" aria-label={`حذف البرنامج: ${program.name}`}><Trash2 size={16} aria-hidden /></button>}
            </div>
          </li>;
        })}
      </ul>}

      {layout === 'cards' && filteredPrograms.length > 0 && <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {filteredPrograms.map((prog) => {
          return (
            <div
              key={prog.id}
              className="midone-work-surface bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden flex flex-col hover:shadow-md transition-all group"
            >
              {/* Cover image & badges */}
              <div className="theme-fixed relative h-44 overflow-hidden bg-slate-900">
                {prog.coverImageUrl && <img
                  src={prog.coverImageUrl}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover"
                />}
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/40 to-transparent" />
                <div className="absolute top-3 start-3 flex items-center gap-2">
                  {prog.status === 'ARCHIVED' && <Badge size="sm">مؤرشف</Badge>}
                  <Badge variant="primary" size="sm">
                    {prog.typeName}{prog.broadcastCadence ? ' · ' + PROGRAM_CADENCES[prog.broadcastCadence] : ''}{prog.isExclusive ? ' · حصري' : ''}
                  </Badge>
                </div>
                <div className="absolute bottom-3 start-3 end-3 text-white">
                  <h3 className="text-lg font-bold leading-tight">
                    {prog.name}
                  </h3>
                  <span className="text-xs text-slate-300 font-mono">
                    {prog.broadcastTime} | {minutesLabel((prog.durationMinutes || 0) * 60)}
                  </span>
                </div>
                {onSelectProgram && <button
                  type="button"
                  aria-label={`فتح ملف البرنامج: ${prog.name}`}
                  onClick={() => onSelectProgram(prog.id)}
                  className="absolute inset-0 h-full w-full focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white"
                />}
              </div>

              {/* Content Details */}
              <div className="p-5 flex-1 flex flex-col justify-between space-y-4">
                <p className="text-xs text-slate-600 leading-relaxed line-clamp-2">
                  {prog.description}
                </p>

                <div className="space-y-2 pt-3 border-t border-slate-100 text-xs text-slate-600">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">المقدم:</span>
                    <strong className="text-slate-800">{programAssignmentLabel(prog.presenterName, prog.presenterAssignment, 'بلا مذيع')}</strong>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">المنتج المنفذ:</span>
                    <strong className="text-slate-800">{programAssignmentLabel(prog.producerName, prog.producerAssignment, 'بلا منتج')}</strong>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">الاستوديو:</span>
                    <span className="text-slate-700">{programAssignmentLabel(prog.studioName, prog.studioAssignment, 'بلا استديو')}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">أيام البث:</span>
                    <span className="font-semibold text-blue-700">{prog.broadcastDays.join('، ')}</span>
                  </div>
                </div>

                {/* Action Buttons */}
                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <button
                    type="button"
                    onClick={() => onSelectProgram ? onSelectProgram(prog.id) : onSelectProgramEpisodes(prog.id)}
                    className="w-full min-h-10 px-3 bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 font-bold rounded-xl text-xs transition-colors flex items-center justify-center gap-2"
                  >
                    <Eye className="w-4 h-4" />
                    <span>ملف البرنامج</span>
                  </button>

                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectProgramEpisodes(prog.id)}
                      className="flex-1 py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs transition-colors flex items-center justify-center gap-1.5"
                    >
                      <Video className="w-3.5 h-3.5 text-slate-500" />
                      <span>الحلقات ({episodeSummaryState.status === 'ready' && episodeSummaryState.summaries.available
                        ? episodeSummaryState.summaries.programCounts[prog.id] || 0
                        : episodeSummaryState.status === 'loading' ? '…' : '—'})</span>
                    </button>

                    {canManage && (
                    <button
                      type="button"
                      onClick={() => handleOpenEditModal(prog)}
                      className="min-h-10 min-w-10 inline-flex items-center justify-center text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-xl transition-colors"
                      aria-label={`تعديل بيانات البرنامج: ${prog.name}`}
                      title="تعديل بيانات البرنامج"
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    )}

                    {onDeleteProgram && canManage && (
                      <button
                        type="button"
                        onClick={async () => {
                          if ((await confirmDialog(`هل أنت متأكد من حذف البرنامج: "${prog.name}"؟`))) {
                            onDeleteProgram(prog.id);
                          }
                        }}
                        className="min-h-10 min-w-10 inline-flex items-center justify-center text-red-600 hover:text-red-700 hover:bg-red-50 rounded-xl transition-colors"
                        aria-label={`حذف البرنامج: ${prog.name}`}
                        title="حذف البرنامج"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>}

      {/* Program Add / Edit Modal */}
      <FormPage
        isOpen={isModalOpen}
        draft={draft}
        onClose={() => { if (saving) return false; setIsModalOpen(false); }}
        title={editingProgram ? 'تعديل بيانات البرنامج' : 'إضافة برنامج تلفزيوني جديد'}
        subtitle="تحديد معلومات البرنامج والمسؤولين ومواعيد البث"
        maxWidth="2xl"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="program-name-input" className="block text-xs font-bold text-slate-700">اسم البرنامج *</label>
                {name && (
                  <button
                    type="button"
                    onClick={() => setName('')}
                    className="text-2xs text-slate-500 hover:text-rose-500"
                  >
                    مسح
                  </button>
                )}
              </div>
              <input
                id="program-name-input"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="مثال: المشهد السياسي، نبض الاقتصاد"
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              />
            </div>
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="program-type-select" className="block text-xs font-bold text-slate-700 mb-1">نوع وتصنيف البرنامج</label>
                {RbacService.hasPermission(currentUser, 'system.settings') && RbacService.canUseModule(currentUser, 'programmes') &&
                  <a href="/settings/programme-types" target="_blank" rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center text-xs font-semibold text-blue-700 hover:underline">
                    إدارة أنواع البرامج (تبويب جديد)
                  </a>}
              </div>
              <select
                id="program-type-select"
                value={typeId}
                onChange={(e) => setTypeId(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs bg-white font-semibold text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              >
                {programTypes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.nameAr || t.name || 'نوع بلا اسم'}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <label className="grid min-w-0 flex-1 gap-1 text-xs font-bold text-slate-700">دورية العرض
              <select value={broadcastCadence} onChange={event => setBroadcastCadence(event.target.value as ProgramCadence | '')}
                className="min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm">
                <option value="">غير محددة</option>
                {Object.entries(PROGRAM_CADENCES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={isExclusive}
              onChange={event => setIsExclusive(event.target.checked)} /> برنامج حصري</label>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="program-desc-textarea" className="block text-xs font-bold text-slate-700">وصف ورؤية البرنامج</label>
              {description && (
                <button
                  type="button"
                  onClick={() => setDescription('')}
                  className="text-2xs text-slate-500 hover:text-rose-500"
                >
                  مسح
                </button>
              )}
            </div>
            <textarea
              id="program-desc-textarea"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="وصف موجز لطبيعة البرنامج وأهدافه التحريرية والجمهور المستهدف..."
              className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-2">
              <label htmlFor="program-presenter-assignment" className="block text-xs font-bold text-slate-700">مقدم البرنامج الرئيسي</label>
              <select id="program-presenter-assignment" className={choiceClass} value={presenterAssignment}
                onChange={e => {
                  const state = e.target.value as ProgramAssignment;
                  setPresenterAssignment(state);
                  if (state !== 'ASSIGNED') { setPresenterId(''); setPresenterName(''); }
                }}>
                <option value="LATER">يُحدّد لاحقًا</option>
                <option value="NONE">بلا مذيع</option>
                <option value="ASSIGNED">تعيين مذيع</option>
              </select>
              {presenterAssignment === 'ASSIGNED' && <>
                <label htmlFor="program-presenter-input" className="block text-xs font-bold text-slate-700">اسم مقدم البرنامج</label>
                <SearchableSelect id="program-presenter-input" label="اسم مقدم البرنامج" className={choiceClass} required
                  value={selectedPresenter ? 'user:' + presenterId : historicalPresenter ? 'legacy' : ''}
                  options={[
                    { value: '', label: 'اختر من الموظفين', fixed: true },
                    ...(historicalPresenter && !selectedPresenter ? [{ value: 'legacy', label: presenterName + ' (الاسم المحفوظ)', fixed: true }] : []),
                    ...presenters.map(user => ({ value: 'user:' + user.id, label: employeeLabel(user) })),
                  ]}
                  onChange={value => {
                    const selected = presenters.find(user => 'user:' + user.id === value);
                    if (selected) { setPresenterId(selected.id); setPresenterName(selected.fullName); }
                    else if (!value) { setPresenterId(''); setPresenterName(''); }
                  }} />
              </>}
            </div>
            <div>
              <label htmlFor="program-producer-input" className="block text-xs font-bold text-slate-700 mb-2">المنتج المنفذ</label>
              <SearchableSelect id="program-producer-input" label="المنتج المنفذ" className={choiceClass}
                value={producerAssignment === 'ASSIGNED' ? (selectedProducer ? 'user:' + producerId : 'legacy') : producerAssignment}
                options={[
                  { value: 'LATER', label: 'يُحدّد لاحقًا', fixed: true },
                  { value: 'NONE', label: 'بلا منتج', fixed: true },
                  ...(producerAssignment === 'ASSIGNED' && producerName && !selectedProducer
                    ? [{ value: 'legacy', label: producerName + ' (الاسم المحفوظ)', fixed: true }] : []),
                  ...producers.map(user => ({ value: 'user:' + user.id, label: employeeLabel(user) })),
                ]}
                onChange={value => {
                  if (value === 'LATER' || value === 'NONE') { setProducerAssignment(value); setProducerName(''); setProducerId(''); return; }
                  const selected = producers.find(user => 'user:' + user.id === value);
                  if (selected) { setProducerAssignment('ASSIGNED'); setProducerName(selected.fullName); setProducerId(selected.id); }
                }} />
            </div>
          </div>

          {/* Broadcast Days & Schedule Presets */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-bold text-slate-700">أيام البث الأسبوعي</label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setBroadcastDays([...daysOfWeek])}
                  className="text-2xs px-2 py-0.5 rounded bg-slate-100 hover:bg-blue-50 text-slate-600 hover:text-blue-700 transition-colors"
                >
                  يومياً
                </button>
                <button
                  type="button"
                  onClick={() => setBroadcastDays(['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس'])}
                  className="text-2xs px-2 py-0.5 rounded bg-slate-100 hover:bg-blue-50 text-slate-600 hover:text-blue-700 transition-colors"
                >
                  أيام العمل
                </button>
                <button
                  type="button"
                  onClick={() => setBroadcastDays(['الجمعة', 'السبت'])}
                  className="text-2xs px-2 py-0.5 rounded bg-slate-100 hover:bg-blue-50 text-slate-600 hover:text-blue-700 transition-colors"
                >
                  عطلة الأسبوع
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {daysOfWeek.map((day) => {
                const isSelected = broadcastDays.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => handleToggleDay(day)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                      isSelected
                        ? 'bg-blue-600 text-white shadow-xs'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="program-time-input" className="block text-xs font-bold text-slate-700 mb-1">وقت البث</label>
              <input
                id="program-time-input"
                type="time"
                value={broadcastTime}
                onChange={(e) => setBroadcastTime(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-mono text-center text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              />
            </div>
            <div>
              <label htmlFor="program-duration-input" className="block text-xs font-bold text-slate-700 mb-1">المدة (بالدقائق)</label>
              <input
                id="program-duration-input"
                type="number"
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                min="10"
                max="360"
                inputMode="numeric"
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-center font-mono text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              />
              <div className="mt-1 flex items-center justify-center gap-1">
                {DURATION_PRESETS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDurationMinutes(d)}
                    className={`text-2xs px-1.5 py-0.5 rounded font-mono ${
                      durationMinutes === d
                        ? 'bg-blue-600 text-white font-bold'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {d}د
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label htmlFor="program-studio-input" className="block text-xs font-bold text-slate-700 mb-1">الاستوديو</label>
              <SearchableSelect id="program-studio-input" label="الاستوديو" className={choiceClass}
                value={studioAssignment === 'ASSIGNED' ? 'studio:' + studioName : studioAssignment}
                options={[
                  { value: 'LATER', label: 'يُحدّد لاحقًا', fixed: true },
                  { value: 'NONE', label: 'بلا استديو', fixed: true },
                  ...(studioAssignment === 'ASSIGNED' && studioName && !studios.includes(studioName)
                    ? [{ value: 'studio:' + studioName, label: studioName + ' (الاستديو المحفوظ)', fixed: true }] : []),
                  ...studios.map(name => ({ value: 'studio:' + name, label: name })),
                ]}
                onChange={value => {
                  if (value === 'LATER' || value === 'NONE') { setStudioAssignment(value); setStudioName(''); }
                  else if (studios.some(name => 'studio:' + name === value)) {
                    setStudioAssignment('ASSIGNED'); setStudioName(value.slice('studio:'.length));
                  }
                }} />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="program-shortname-input" className="block text-xs font-bold text-slate-700 mb-1">الاسم المختصر</label>
              <input
                id="program-shortname-input"
                type="text"
                value={shortName}
                onChange={(e) => setShortName(e.target.value)}
                placeholder="مثل: المسائية"
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400"
              />
            </div>
            <div>
              <label htmlFor="program-channel-input" className="block text-xs font-bold text-slate-700 mb-1">اسم القناة</label>
              <input
                id="program-channel-input"
                type="text"
                value={channelName}
                onChange={(e) => setChannelName(e.target.value)}
                placeholder="القناة الإخبارية"
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400"
              />
            </div>
            <div>
              <label htmlFor="program-status-input" className="block text-xs font-bold text-slate-700 mb-1">حالة البرنامج</label>
              <select
                id="program-status-input"
                value={status}
                onChange={(e) => setStatus(e.target.value as Program['status'])}
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 font-semibold"
              >
                <option value="ACTIVE">نشط</option>
                <option value="HIATUS">متوقف مؤقتاً</option>
                <option value="ARCHIVED">مؤرشف</option>
              </select>
            </div>
          </div>

          <ProgramTeamField value={teamMembers} onChange={setTeamMembers} />

          <div>
            <label htmlFor="program-notes-input" className="block text-xs font-bold text-slate-700 mb-1">ملاحظات إنتاجية</label>
            <textarea
              id="program-notes-input"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="ملاحظات لفريق البرنامج أو الاستوديو..."
              className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="program-cover-input" className="block text-xs font-bold text-slate-700">رابط صورة الغلاف أو الشارة (URL)</label>
              {coverImageUrl && (
                <button
                  type="button"
                  onClick={() => setCoverImageUrl('')}
                  className="text-2xs text-slate-500 hover:text-rose-500"
                >
                  مسح
                </button>
              )}
            </div>
            <input
              id="program-cover-input"
              type="url"
              inputMode="url"
              autoCapitalize="none"
              spellCheck="false"
              value={coverImageUrl}
              onChange={(e) => setCoverImageUrl(e.target.value)}
              placeholder="https://...jpg"
              className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-left text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 font-mono transition-all"
              dir="ltr"
            />
          </div>

          <div className="flex justify-end gap-2 pt-4 border-t border-slate-100">
            <button
              type="button"
              disabled={saving}
              onClick={() => void draft.close(() => setIsModalOpen(false))}
              className="min-h-11 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl disabled:opacity-50"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-11 px-5 py-2 text-xs font-bold bg-blue-600 text-white rounded-xl hover:bg-blue-700 shadow-xs disabled:opacity-50"
            >
              {saving ? 'بانتظار تأكيد الخادم…' : editingProgram ? 'حفظ التعديلات' : 'إنشاء البرنامج'}
            </button>
          </div>
        </form>
      </FormPage>
    </div>
  );
};
