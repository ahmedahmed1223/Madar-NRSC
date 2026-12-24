import { countLabel } from '../shared/arabicPlural';
import { EP_NOUNS } from '../shared/episodeNouns';
import { matchesQuery } from '../shared/search';
import { bulletinSlot, episodeSlot, findStudioClashes, scheduledBulletinSlot, suggestedStudioStart, type AirSlot, type StudioClash } from '../shared/schedule';
import { BULLETIN_STATUSES, bulletinKindName } from '../shared/bulletins';
import { addDaysIso, arabicDate, localDateString, stationTimeZone } from '../shared/dates';
import { workCalendarDays } from '../shared/workCalendar';
import { stationName, stationsOf } from '../shared/stations';
import { episodeStatusInfo } from '../components/episodes/episodeDetails';
import { apiService } from '../services/api';
import { ScheduleConflicts } from '../components/planning/ScheduleConflicts';
import { exportDocument } from '../services/documents/exportDoc';
import { useLiveData } from '../hooks/useLiveData';
import { useUiStyle } from '../hooks/useUiStyle';
import React, { useState, useMemo } from 'react';
import { ChevronRight, ChevronLeft, Tv, AlertTriangle, Search, X, Newspaper, Printer } from 'lucide-react';
import { Episode, Program } from '../types';
import { Badge } from '../components/common/Badge';

interface CalendarViewProps {
  episodes: Episode[];
  programs: Program[];
  onSelectEpisode: (episodeId: string) => void;
  /** Opens a bulletin's rundown. Without it, bulletin links navigate to /bulletins/<id>. */
  onOpenBulletin?: (bulletinId: string) => void;
  /** Opens the bulletins list (where a scheduled bulletin is created). Without it, links go to /bulletins. */
  onOpenBulletins?: () => void;
}

const ARABIC_DAYS = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];

const isLiveSlot = (s: AirSlot) => s.status === 'ON_AIR' || s.status === 'LIVE';
const byTime = (a: AirSlot, b: AirSlot) => `${a.broadcastDate} ${a.startTime}`.localeCompare(`${b.broadcastDate} ${b.startTime}`);

function slotStatus(slot: AirSlot): { label: string; variant: 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'info' | 'purple' } {
  if (slot.kind === 'scheduled-bulletin') return { label: 'مجدولة — لم تُنشأ بعد', variant: 'default' };
  if (isLiveSlot(slot)) return { label: 'على الهواء الآن', variant: 'danger' };
  if (slot.kind === 'bulletin') {
    const name = BULLETIN_STATUSES.find((s) => s.id === slot.status)?.name || 'نشرة';
    return { label: name, variant: slot.status === 'DONE' ? 'success' : 'info' };
  }
  return episodeStatusInfo(slot.status);
}

/** Opens an episode, a bulletin or the bulletins list, as a real link where it navigates. */
const SlotLink: React.FC<{
  slot: AirSlot;
  onSelectEpisode: (id: string) => void;
  onOpenBulletin?: (id: string) => void;
  onOpenBulletins?: () => void;
  className?: string;
  title?: string;
  children: React.ReactNode;
}> = ({ slot, onSelectEpisode, onOpenBulletin, onOpenBulletins, className = '', title, children }) => {
  if (slot.kind === 'episode') {
    return (
      <button type="button" onClick={() => onSelectEpisode(slot.refId)} className={className} title={title}>
        {children}
      </button>
    );
  }
  const href = slot.kind === 'bulletin' ? `/bulletins/${encodeURIComponent(slot.refId)}` : '/bulletins';
  const handler = slot.kind === 'bulletin' ? (onOpenBulletin ? () => onOpenBulletin(slot.refId) : null) : onOpenBulletins || null;
  return (
    <a
      href={href}
      title={title}
      className={className}
      onClick={(e) => {
        if (!handler || e.ctrlKey || e.metaKey || e.shiftKey) return;
        e.preventDefault();
        handler();
      }}
    >
      {children}
    </a>
  );
};

const kindLabel = (slot: AirSlot) => (slot.kind === 'episode' ? 'حلقة' : slot.kind === 'bulletin' ? 'نشرة' : 'نشرة مجدولة');

export const CalendarView: React.FC<CalendarViewProps> = ({
  episodes = [],
  programs = [],
  onSelectEpisode,
  onOpenBulletin,
  onOpenBulletins,
}) => {
  const { isClassic } = useUiStyle();
  const renderTimeRange = (start?: string, end?: string) => (
    <span dir="ltr" style={{ direction: 'ltr' }} className="inline-flex items-center gap-0.5 font-mono tabular-nums whitespace-nowrap">
      <span>{start || '—'}</span>
      {end && <><span>–</span><span>{end}</span></>}
    </span>
  );
  useLiveData(['bulletins', 'bulletinFormats', 'settings', 'users'], 60_000);
  const [selectedProgram, setSelectedProgram] = useState('ALL');
  const [selectedStudio, setSelectedStudio] = useState('ALL');
  const [selectedStation, setSelectedStation] = useState('');
  const [viewMode, setViewMode] = useState<'DAY' | 'WEEK' | 'MONTH' | 'STUDIO'>('WEEK');
  const [searchQuery, setSearchQuery] = useState('');
  const todayStr = localDateString();
  const [anchor, setAnchor] = useState(todayStr);
  const viewDays = workCalendarDays(anchor, viewMode === 'MONTH' ? 'month' : viewMode === 'DAY' ? 'day' : 'week');
  const visibleDates = viewMode === 'MONTH' ? viewDays.filter(day => day.startsWith(anchor.slice(0, 7))) : viewDays;
  const currentWeekDays = viewDays.map(date => ({
    name: ARABIC_DAYS[(new Date(date + 'T12:00:00Z').getUTCDay() + 1) % 7],
    date, displayDate: arabicDate(date), isToday: date === todayStr,
  }));
  const periodLabel = viewMode === 'DAY' ? 'اليوم' : viewMode === 'MONTH' ? 'الشهر' : 'الأسبوع';
  const movePeriod = (direction: number) => {
    if (viewMode !== 'MONTH') {
      setAnchor(day => addDaysIso(day, direction * (viewMode === 'DAY' ? 1 : 7)));
      return;
    }
    setAnchor(day => {
      const [year, month] = day.split('-').map(Number);
      return new Date(Date.UTC(year, month - 1 + direction, 1)).toISOString().slice(0, 10);
    });
  };

  const bulletins = apiService.getBulletins();
  const settings = apiService.getSettings();
  const stationTime = stationTimeZone(settings.defaultTimezone);
  const stations = stationsOf(settings);
  const stationByUser = new Map(apiService.getUsers().map(user => [user.id, user.stationId]));
  const episodeStations = new Map(episodes.map(episode => [episode.id, stationByUser.get(episode.producerId || '')]));
  const bulletinStations = new Map(bulletins.map(bulletin => [bulletin.id, stationByUser.get(bulletin.editorId || '')]));
  const stationOfSlot = (slot: AirSlot) => slot.kind === 'episode' ? episodeStations.get(slot.refId) : slot.kind === 'bulletin' ? bulletinStations.get(slot.refId) : undefined;
  const missingKey = visibleDates.filter((d) => d >= todayStr).map((d) => `${d}:${apiService.missingScheduledBulletins(d).map((f) => f.id).join(',')}`).join('|');
  const slots: AirSlot[] = useMemo(() => {
    const scheduled = visibleDates
      .filter((d) => d >= todayStr)
      .flatMap((d) => apiService.missingScheduledBulletins(d).map((f) => scheduledBulletinSlot(f, d)));
    return [
      ...episodes.filter((e) => !e.deletedAt).map((e) => episodeSlot(e as any)),
      ...bulletins.map((b) => bulletinSlot(b, bulletinKindName(b.kind, settings))),
      ...scheduled,
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episodes, bulletins.map((b) => `${b.id}@${b.updatedAt}`).join(','), missingKey]);

  // Bookings of the same studio with overlapping on-air windows (incl. past midnight).
  const [setupMinutes, setSetupMinutes] = useState(0);
  const clashes = useMemo(() => findStudioClashes(slots, setupMinutes), [slots, setupMinutes]);
  const conflictIds = useMemo(() => new Set(clashes.flatMap((c) => [c.a.id, c.b.id])), [clashes]);
  const clashesOf = (slot: AirSlot) => clashes.filter((c) => c.a.id === slot.id || c.b.id === slot.id).map((c) => (c.a.id === slot.id ? c.b : c.a));
  const inPeriod = (c: StudioClash) => visibleDates.includes(c.a.broadcastDate || '') || visibleDates.includes(c.b.broadcastDate || '');
  const periodClashes = clashes.filter(inPeriod);
  const otherClashes = clashes.length - periodClashes.length;
  const alternatives = new Map(periodClashes.map(clash => [clash.b.id, suggestedStudioStart(clash.b, slots, setupMinutes)]));

  // Studios list
  const studios = useMemo(() => {
    const s = new Set<string>();
    slots.forEach((slot) => slot.studioName && s.add(slot.studioName));
    return Array.from(s);
  }, [slots]);

  const visible = (slot: AirSlot) => {
    if (selectedProgram === 'BULLETINS' && slot.kind === 'episode') return false;
    if (selectedProgram !== 'ALL' && selectedProgram !== 'BULLETINS' && (slot.kind !== 'episode' || slot.programId !== selectedProgram)) return false;
    if (selectedStudio !== 'ALL' && slot.studioName !== selectedStudio) return false;
    const station = stationOfSlot(slot);
    if (selectedStation && (selectedStation === 'unassigned:' ? !!station : station !== selectedStation)) return false;
    if (searchQuery.trim() && !matchesQuery(searchQuery, slot.title, slot.programName, slot.presenterName, slot.studioName)) return false;
    return true;
  };
  const filteredSlots = slots.filter(visible).sort(byTime);
  const printSchedule = () => {
    const dates = viewMode === 'STUDIO' ? [anchor] : visibleDates;
    const shown = filteredSlots.filter(slot => dates.includes(slot.broadcastDate || '') && (viewMode !== 'STUDIO' || slot.studioName));
    const period = dates.length === 1 ? arabicDate(anchor) : arabicDate(dates[0]) + ' – ' + arabicDate(dates[dates.length - 1]);
    void exportDocument({
      title: viewMode === 'STUDIO' ? 'تشغيل الاستوديوهات' : 'جدول البث', fileName: 'جدول البث', orientation: 'landscape',
      subtitle: [period, stationTime ? 'توقيت المحطة ' + stationTime : 'توقيت الجهاز', searchQuery.trim() && 'بحث «' + searchQuery.trim() + '»',
        selectedProgram === 'BULLETINS' ? 'النشرات فقط' : programs.find(program => program.id === selectedProgram)?.name,
        selectedStation === 'unassigned:' ? 'محطة غير محددة' : stations.find(station => station.id === selectedStation)?.name,
        selectedStudio !== 'ALL' && selectedStudio].filter(Boolean).join(' · '),
      blocks: shown.length ? [{
        t: 'table', head: ['التاريخ', 'الوقت', 'المادة', 'محطة الإنتاج', 'الاستوديو', 'التقديم', 'الحالة'],
        widths: [13, 14, 25, 12, 12, 11, 13], mono: [1],
        rows: shown.map(slot => {
          const station = stationOfSlot(slot);
          return { cells: [
            arabicDate(slot.broadcastDate), [slot.startTime, slot.endTime].filter(Boolean).join('–') || '—',
            [kindLabel(slot), slot.programName, slot.title].filter(Boolean).join(' · '),
            station ? stationName(stations, station) : 'غير محددة', slot.studioName || '—', slot.presenterName || '—',
            [slotStatus(slot).label, conflictIds.has(slot.id) && 'تعارض الاستوديو'].filter(Boolean).join(' · '),
          ] };
        }),
      }] : [{ t: 'paragraph', text: 'لا توجد مواد في الفترة والتصفية المحددتين.' }],
    }, 'print');
  };

  const hasActiveFilters = selectedProgram !== 'ALL' || selectedStudio !== 'ALL' || selectedStation !== '' || searchQuery.trim() !== '' || anchor !== todayStr;

  const handleResetFilters = () => {
    setSelectedProgram('ALL');
    setSelectedStudio('ALL');
    setSelectedStation('');
    setSearchQuery('');
    setAnchor(todayStr);
  };

  const linkProps = { onSelectEpisode, onOpenBulletin, onOpenBulletins };

  const slotCard = (slot: AirSlot, compact: boolean) => {
    const isConflict = conflictIds.has(slot.id);
    const isLive = isLiveSlot(slot);
    const isBulletin = slot.kind !== 'episode';
    const status = slotStatus(slot);
    const station = stationOfSlot(slot);
    const provisional = slot.kind === 'scheduled-bulletin' || ['PLANNING', 'IN_PREPARATION', 'PREPARING'].includes(slot.status || '');
    const others = isConflict ? clashesOf(slot) : [];
    return (
      <div key={slot.id} className="space-y-1">
        <SlotLink
          slot={slot}
          {...linkProps}
          title={[kindLabel(slot), slot.title, slot.programName, slot.studioName, slot.presenterName].filter(Boolean).join(' · ')}
          className={`block w-full text-start ${isClassic ? 'p-2 rounded-xl' : 'p-2.5 rounded-xl'} border transition-all space-y-1.5 group ${
            isConflict
              ? 'bg-rose-50/80 border-rose-400 border-2 hover:border-rose-600'
              : isLive
              ? 'bg-red-50 border-red-300 ring-2 ring-red-500/30'
              : slot.kind === 'scheduled-bulletin'
              ? 'bg-white border-dashed border-indigo-300 hover:border-indigo-500'
              : isBulletin
              ? 'bg-sky-50/60 border-sky-200 hover:border-sky-500'
              : isClassic
              ? 'bg-white border-slate-200 hover:border-blue-500 hover:shadow-md'
              : 'bg-white border-slate-200/90 shadow-2xs hover:border-blue-400 hover:shadow-sm'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-1 text-2xs">
            <span className={`font-bold px-1.5 py-0.5 rounded-md tabular-nums ${isLive ? 'bg-red-600 text-white' : isBulletin ? 'bg-indigo-100 text-indigo-800' : 'bg-blue-50 text-blue-700'}`}>
              {isClassic ? (
                <>
                  {slot.startTime || '—'}
                  {slot.endTime ? `–${slot.endTime}` : ''}
                </>
              ) : renderTimeRange(slot.startTime, slot.endTime)}
            </span>
            <span className="text-2xs text-slate-600 font-bold whitespace-nowrap">{slot.durationMinutes || 0} د</span>
          </div>
          {isBulletin && (
            <span className="inline-flex items-center gap-1 text-2xs font-bold text-indigo-800">
              <Newspaper className="w-3 h-3" aria-hidden="true" />
              {slot.kind === 'bulletin' ? 'نشرة' : 'نشرة مجدولة — لم تُنشأ بعد'}
            </span>
          )}
          <h4 className={`${compact ? 'text-2xs' : 'text-xs'} font-bold text-slate-800 leading-snug line-clamp-3 group-hover:text-blue-700 transition-colors`}>{slot.title}</h4>
          <div className={`text-2xs text-slate-600 space-y-0.5 pt-1 border-t ${isClassic ? 'border-slate-100' : 'border-slate-100/90'}`}>
            {slot.kind === 'episode' && <div className="font-semibold text-blue-700 truncate">{slot.programName}</div>}
            <div className="truncate">{slot.studioName || 'بلا استوديو'}</div>
            <p className="break-words">{station ? stationName(stations, station) : 'محطة الإنتاج غير محددة'}{provisional && ' · موعد مبدئي'}</p>
            {!compact && <Badge variant={status.variant} size="sm">{status.label}</Badge>}
          </div>
        </SlotLink>
        {isConflict && (
          <p className="text-2xs font-bold text-rose-800 px-1" role="note">
            <AlertTriangle className="w-3 h-3 inline-block me-1 -mt-0.5" aria-hidden="true" />
            تعارض في الاستوديو مع{' '}
            {others.map((o, i) => (
              <React.Fragment key={o.id}>
                {i > 0 && '، '}
                <SlotLink slot={o} {...linkProps} className="underline hover:text-rose-950">
                  {kindLabel(o)} «{o.title}»
                </SlotLink>
              </React.Fragment>
            ))}
          </p>
        )}
      </div>
    );
  };

  return (
    <div data-midone-daily="broadcast-schedule" className="space-y-6">
      {/* Top Header */}
      {isClassic ? (
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">جدول البث</h1>
          <p className="text-xs sm:text-sm text-slate-700 mt-1">{stationTime ? `المواعيد بتوقيت المحطة (${stationTime})` : 'المواعيد بتوقيت الجهاز'} · محطة الإنتاج هي محطة المنتج أو محرر النشرة.</p>
        </div>

        {/* View Switchers & Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Period navigation */}
          <div className="flex items-center bg-white border border-slate-200 rounded-xl p-1 shadow-2xs">
            <button type="button" onClick={() => movePeriod(-1)} className="grid size-11 place-items-center rounded-lg text-slate-700 transition-colors hover:bg-slate-100" title={periodLabel + " السابق"} aria-label={periodLabel + " السابق"}>
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setAnchor(todayStr)}
              className={`min-h-11 px-2.5 py-1 text-xs font-bold rounded-lg transition-colors ${anchor === todayStr ? 'text-blue-600 bg-blue-50' : 'text-slate-600 hover:bg-slate-50'}`}
            >
              {periodLabel} الحالي
            </button>
            <button type="button" onClick={() => movePeriod(1)} className="grid size-11 place-items-center rounded-lg text-slate-700 transition-colors hover:bg-slate-100" title={periodLabel + " القادم"} aria-label={periodLabel + " القادم"}>
              <ChevronLeft className="w-4 h-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={printSchedule}
            className="no-print min-h-10 px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700"
          >
            طباعة الجدول
          </button>

          <div role="group" aria-label="عرض جدول البث" className="flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-white p-1 text-xs">
            {([
              ['DAY', 'يومي'], ['WEEK', 'أسبوعي'], ['MONTH', 'شهري'], ['STUDIO', 'الاستوديوهات'],
            ] as const).map(([mode, label]) => <button key={mode} type="button" aria-pressed={viewMode === mode}
              onClick={() => setViewMode(mode)}
              className={'min-h-11 rounded-lg px-2.5 font-bold ' + (viewMode === mode ? 'bg-blue-600 text-white' : 'text-slate-700 hover:bg-slate-100')}>
              {label}
            </button>)}
          </div>

          {/* Filters & Search */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <label htmlFor="calendar-search-input" className="sr-only">بحث في جدول البث</label>
              <Search className="w-4 h-4 text-slate-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="calendar-search-input"
                type="text"
                inputMode="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث عن حلقة، نشرة، برنامج، مذيع..."
                autoComplete="off"
                spellCheck="false"
                className="w-48 sm:w-56 ps-10 pe-8 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              />
              {searchQuery && (
                <button type="button" onClick={() => setSearchQuery('')} className="absolute end-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-600 p-0.5" title="مسح البحث" aria-label="مسح البحث">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <label htmlFor="calendar-program-filter" className="sr-only">تصفية حسب البرنامج</label>
            <select
              id="calendar-program-filter"
              value={selectedProgram}
              onChange={(e) => setSelectedProgram(e.target.value)}
              className="px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all font-medium"
            >
              <option value="ALL">جميع البرامج والنشرات</option>
              <option value="BULLETINS">النشرات الإخبارية فقط</option>
              {programs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <label htmlFor="calendar-station-filter" className="sr-only">تصفية حسب محطة الإنتاج</label>
            <select id="calendar-station-filter" value={selectedStation} onChange={event => setSelectedStation(event.target.value)} className="min-h-11 max-w-full px-3 border border-slate-300 rounded-xl bg-white text-xs text-slate-800">
              <option value="">جميع محطات الإنتاج</option>
              {stations.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
              <option value="unassigned:">محطة غير محددة</option>
            </select>

            <label htmlFor="calendar-studio-filter" className="sr-only">تصفية حسب الاستوديو</label>
            <select
              id="calendar-studio-filter"
              value={selectedStudio}
              onChange={(e) => setSelectedStudio(e.target.value)}
              className="px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all font-medium"
            >
              <option value="ALL">جميع الاستوديوهات</option>
              {studios.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-3 py-2 text-xs font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl transition-colors"
                title="إعادة تعيين جميع الفلاتر والبحث"
              >
                إعادة تعيين
              </button>
            )}
          </div>
        </div>
      </div>
      ) : (
        <div className="space-y-4">
          <div className="workspace-heading">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">جدول البث</h1>
              <div className="flex flex-wrap items-center gap-2 mt-1.5 text-xs text-slate-600">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100/90 border border-slate-200/80 px-2.5 py-0.5 text-2xs font-semibold text-slate-700">
                  {stationTime ? <>بتوقيت المحطة <bdi dir="ltr" className="font-mono">{stationTime}</bdi></> : 'بتوقيت الجهاز'}
                </span>
                <span>محطة الإنتاج هي محطة المنتج أو محرر النشرة.</span>
              </div>
            </div>

            <div className="workspace-actions flex flex-wrap items-center gap-2 self-start sm:self-auto max-sm:w-full">
              <div className="inline-flex items-center justify-between max-sm:w-full bg-white border border-slate-200/90 rounded-xl p-1 shadow-2xs">
                <button type="button" onClick={() => movePeriod(-1)} className="grid min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 place-items-center rounded-lg text-slate-700 transition-colors hover:bg-slate-100" title={periodLabel + ' السابق'} aria-label={periodLabel + ' السابق'}>
                  <ChevronRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setAnchor(todayStr)}
                  className={`min-h-11 sm:min-h-9 px-3 text-xs font-bold rounded-lg transition-colors ${anchor === todayStr ? 'text-blue-700 bg-blue-50' : 'text-slate-700 hover:bg-slate-50'}`}
                >
                  {periodLabel} الحالي
                </button>
                <button type="button" onClick={() => movePeriod(1)} className="grid min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 place-items-center rounded-lg text-slate-700 transition-colors hover:bg-slate-100" title={periodLabel + ' القادم'} aria-label={periodLabel + ' القادم'}>
                  <ChevronLeft className="w-4 h-4" />
                </button>
              </div>

              <div role="group" aria-label="عرض جدول البث" className="midone-work-tabs inline-flex flex-wrap gap-1 max-sm:w-full max-sm:[&>button]:grow rounded-xl border border-slate-200/80 bg-slate-100/90 p-1 text-xs">
                {([
                  ['DAY', 'يومي'], ['WEEK', 'أسبوعي'], ['MONTH', 'شهري'], ['STUDIO', 'الاستوديوهات'],
                ] as const).map(([mode, label]) => <button key={mode} type="button" aria-pressed={viewMode === mode}
                  onClick={() => setViewMode(mode)}
                  className={'min-h-11 sm:min-h-9 rounded-lg px-3 font-bold transition-colors ' + (viewMode === mode ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-700 hover:bg-white')}>
                  {label}
                </button>)}
              </div>

              <button
                type="button"
                onClick={printSchedule}
                className="no-print inline-flex items-center gap-1.5 min-h-11 sm:min-h-10 px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 shadow-2xs transition-colors"
              >
                <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                طباعة الجدول
              </button>
            </div>
          </div>

          <div className="midone-toolbar bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-2xs grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2.5">
            <div className="relative min-w-0">
              <label htmlFor="calendar-search-input" className="sr-only">بحث في جدول البث</label>
              <Search className="w-4 h-4 text-slate-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="calendar-search-input"
                type="text"
                inputMode="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث عن حلقة، نشرة، برنامج، مذيع..."
                autoComplete="off"
                spellCheck="false"
                className="w-full min-h-11 sm:min-h-10 ps-10 pe-8 bg-slate-50/70 focus:bg-white border border-slate-200 rounded-xl text-xs text-slate-800 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              />
              {searchQuery && (
                <button type="button" onClick={() => setSearchQuery('')} className="absolute end-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-700 p-0.5" title="مسح البحث" aria-label="مسح البحث">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="min-w-0">
              <label htmlFor="calendar-program-filter" className="sr-only">تصفية حسب البرنامج</label>
              <select
                id="calendar-program-filter"
                value={selectedProgram}
                onChange={(e) => setSelectedProgram(e.target.value)}
                className="w-full min-w-0 min-h-11 sm:min-h-10 ps-3 pe-8 bg-slate-50/60 hover:bg-white focus:bg-white border border-slate-200 rounded-xl text-xs text-slate-800 font-semibold focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              >
                <option value="ALL">جميع البرامج والنشرات</option>
                <option value="BULLETINS">النشرات الإخبارية فقط</option>
                {programs.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label htmlFor="calendar-station-filter" className="sr-only">تصفية حسب محطة الإنتاج</label>
              <select id="calendar-station-filter" value={selectedStation} onChange={event => setSelectedStation(event.target.value)} className="w-full min-w-0 min-h-11 sm:min-h-10 ps-3 pe-8 bg-slate-50/60 hover:bg-white focus:bg-white border border-slate-200 rounded-xl text-xs text-slate-800 font-semibold focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all">
                <option value="">جميع محطات الإنتاج</option>
                {stations.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
                <option value="unassigned:">محطة غير محددة</option>
              </select>
            </div>

            <div className="min-w-0">
              <label htmlFor="calendar-studio-filter" className="sr-only">تصفية حسب الاستوديو</label>
              <select
                id="calendar-studio-filter"
                value={selectedStudio}
                onChange={(e) => setSelectedStudio(e.target.value)}
                className="w-full min-w-0 min-h-11 sm:min-h-10 ps-3 pe-8 bg-slate-50/60 hover:bg-white focus:bg-white border border-slate-200 rounded-xl text-xs text-slate-800 font-semibold focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
              >
                <option value="ALL">جميع الاستوديوهات</option>
                {studios.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="min-h-11 sm:min-h-10 px-3 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl transition-colors whitespace-nowrap"
                title="إعادة تعيين جميع الفلاتر والبحث"
              >
                إعادة تعيين
              </button>
            )}
          </div>
        </div>
      )}

      <ScheduleConflicts dates={viewMode === 'STUDIO' ? [anchor] : visibleDates}
        station={selectedStation} studio={selectedStudio}
        slots={filteredSlots.map(slot => ({ ...slot, stationId: stationOfSlot(slot) }))} />
      {/* Studio clashes this week, each with links to both bookings */}
      <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700">
        هامش تجهيز الاستوديو بالدقائق
        <input type="number" min={0} max={240} value={setupMinutes} className="min-h-11 w-20 rounded-lg border border-slate-300 px-2"
          onChange={event => setSetupMinutes(Math.min(240, Math.max(0, Math.trunc(Number(event.target.value)))))} />
      </label>
      {(periodClashes.length > 0 || otherClashes > 0) && (
        <section role="alert" aria-label="تعارض الاستوديوهات" className="p-3.5 bg-rose-50 border-2 border-rose-300 rounded-xl text-rose-900 text-xs space-y-2">
          <h2 className="flex items-center gap-2 text-sm font-bold">
            <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" aria-hidden="true" />
            تعارض في الاستوديوهات: {countLabel(periodClashes.length, EP_NOUNS.clash)} في الفترة المعروضة
            {otherClashes > 0 && <span className="font-semibold text-rose-800">(و{countLabel(otherClashes, EP_NOUNS.clash)} في فترات أخرى)</span>}
          </h2>
          {periodClashes.length > 0 && (
            <ul className="space-y-1.5">
              {periodClashes.map((c) => (
                <li key={`${c.a.id}|${c.b.id}`} className="flex flex-wrap items-center gap-x-1.5 gap-y-1 bg-white/70 border border-rose-200 rounded-lg px-2.5 py-1.5">
                  <strong>{c.studioName}</strong>
                  <span>·</span>
                  <span>{arabicDate(c.b.broadcastDate || '')}</span>
                  <span>·</span>
                  <SlotLink slot={c.a} {...linkProps} className="font-bold text-blue-800 underline hover:text-blue-950">
                    {kindLabel(c.a)} «{c.a.title}» {isClassic ? <span className="tabular-nums">{c.a.startTime}–{c.a.endTime}</span> : renderTimeRange(c.a.startTime, c.a.endTime)}
                  </SlotLink>
                  <span>مع</span>
                  <SlotLink slot={c.b} {...linkProps} className="font-bold text-blue-800 underline hover:text-blue-950">
                    {kindLabel(c.b)} «{c.b.title}» {isClassic ? <span className="tabular-nums">{c.b.startTime}–{c.b.endTime}</span> : renderTimeRange(c.b.startTime, c.b.endTime)}
                  </SlotLink>
                  <span className="text-rose-800">{c.setupShortfall ? `(ينقص التجهيز ${c.setupShortfall} د)` : `(تداخل ${c.overlapMinutes} د)`}</span>
                  {!isLiveSlot(c.b) && alternatives.get(c.b.id) && <span className="w-full text-xs text-slate-700">موعد بديل مقترح للقيد الثاني · {arabicDate(alternatives.get(c.b.id)!.date)} {alternatives.get(c.b.id)!.startTime}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {(viewMode === 'DAY' || viewMode === 'MONTH') && (
        <section aria-label="مواعيد الفترة المعروضة" className="space-y-3">
          <h2 className="text-base font-bold text-slate-900">
            {viewMode === 'DAY' ? arabicDate(anchor) : `${arabicDate(visibleDates[0])} – ${arabicDate(visibleDates[visibleDates.length - 1])}`}
          </h2>
          {viewMode === 'MONTH' && <div className="grid grid-cols-7 gap-1 rounded-xl border border-slate-200 bg-white p-2">
            {ARABIC_DAYS.map(name => <span key={name} className="truncate text-center text-xs font-semibold text-slate-600" title={name}>{name}</span>)}
            {viewDays.map(date => date.startsWith(anchor.slice(0, 7)) ? <button key={date} type="button"
              aria-label={`عرض يوم ${arabicDate(date)}`} aria-current={date === todayStr ? 'date' : undefined}
              onClick={() => { setAnchor(date); setViewMode('DAY'); }}
              className={'min-h-11 rounded-lg border border-slate-200 px-1 text-xs tabular-nums hover:border-blue-500 ' + (date === todayStr ? 'bg-blue-50 font-bold text-blue-800' : 'text-slate-700')}>
              <span>{Number(date.slice(-2))}</span>
              {filteredSlots.some(slot => slot.broadcastDate === date) && <span className="ms-1 inline-block size-1.5 rounded-full bg-blue-600" aria-hidden="true" />}
            </button> : <span key={date} aria-hidden="true" />)}
          </div>}
          {filteredSlots.filter(slot => visibleDates.includes(slot.broadcastDate || '')).length === 0 ? (
            <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">لا توجد مواعيد مطابقة في هذه الفترة.</p>
          ) : visibleDates.map(date => {
            const entries = filteredSlots.filter(slot => slot.broadcastDate === date);
            return entries.length > 0 && <div key={date} className="space-y-2">
              {viewMode === 'MONTH' && <h3 className="text-sm font-bold text-slate-700">{arabicDate(date)}</h3>}
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{entries.map(slot => slotCard(slot, false))}</div>
            </div>;
          })}
        </section>
      )}

      {/* WEEK VIEW */}
      {viewMode === 'WEEK' && (
        <div className="midone-calendar-week grid grid-cols-1 md:grid-cols-7 gap-3">
          {currentWeekDays.map((day) => {
            const daySlots = filteredSlots.filter((s) => s.broadcastDate === day.date);
            return (
              <div
                key={day.date}
                className={`rounded-2xl border flex flex-col md:min-h-[520px] transition-all ${
                  day.isToday
                    ? 'bg-blue-50/40 border-blue-300 ring-2 ring-blue-500/20 shadow-xs'
                    : isClassic
                    ? 'bg-white border-slate-200 shadow-2xs'
                    : 'bg-white border-slate-200/90 shadow-2xs'
                }`}
              >
                <div className={`p-3 text-center border-b rounded-t-2xl ${day.isToday ? 'bg-blue-600 text-white border-blue-600' : isClassic ? 'bg-slate-50 border-slate-200 text-slate-700' : 'bg-slate-50/70 border-slate-200/80 text-slate-700'}`}>
                  <div className="text-xs font-bold">{day.name}</div>
                  <div className="text-2xs tabular-nums mt-0.5 opacity-90">{day.displayDate}</div>
                </div>
                <div className="p-2 space-y-2.5 flex-1 overflow-y-auto">
                  {daySlots.length === 0 ? (
                    <div className="py-3 md:py-16 text-center text-slate-500 text-xs">لا حلقات ولا نشرات</div>
                  ) : (
                    daySlots.map((slot) => slotCard(slot, true))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* STUDIO GRID VIEW */}
      {viewMode === 'STUDIO' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <Tv className="w-4 h-4 text-blue-600" />
              تشغيل الاستوديوهات يوم {arabicDate(anchor)}
            </h3>
            <div className="flex flex-wrap gap-1" role="group" aria-label="اليوم">
              {currentWeekDays.map((d) => (
                <button
                  key={d.date}
                  type="button"
                  aria-pressed={d.date === anchor}
                  onClick={() => setAnchor(d.date)}
                  className={`px-2.5 py-1 rounded-lg text-2xs font-bold border ${d.date === anchor ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}
                >
                  {d.isToday ? 'اليوم' : d.name}
                </button>
              ))}
            </div>
          </div>

          {studios.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">لم يُحدَّد استوديو لأي حلقة أو نشرة بعد.</p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {studios
                .filter((st) => selectedStudio === 'ALL' || st === selectedStudio)
                .map((studioName) => {
                  const studioSlots = filteredSlots.filter((s) => s.studioName === studioName && s.broadcastDate === anchor);
                  const busy = studioSlots.some((s) => conflictIds.has(s.id));
                  const byStation = new Map<string, AirSlot[]>();
                  for (const slot of studioSlots) {
                    const station = stationOfSlot(slot) || '';
                    const group = byStation.get(station);
                    if (group) group.push(slot);
                    else byStation.set(station, [slot]);
                  }
                  return (
                    <div key={studioName} className={`border rounded-2xl p-4 space-y-3 ${busy ? 'border-rose-300 bg-rose-50/40' : 'border-slate-200 bg-slate-50/50'}`}>
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold text-slate-800 flex items-center gap-2">
                          <span className={`w-2.5 h-2.5 rounded-full ${busy ? 'bg-rose-500' : 'bg-emerald-500'}`} aria-hidden="true" />
                          {studioName}
                        </h4>
                        <Badge variant={busy ? 'danger' : 'default'} size="sm">
                          {busy ? 'تعارض' : countLabel(studioSlots.length, EP_NOUNS.show)}
                        </Badge>
                      </div>
                      <div className="space-y-2">
                        {studioSlots.length === 0 ? (
                          <div className="py-8 text-center text-xs text-slate-600 bg-white rounded-xl border border-dashed border-slate-200">لا مواعيد مطابقة في الجدول</div>
                        ) : (
                          [...byStation].map(([station, group]) => <section key={station} aria-label={station ? stationName(stations, station) : 'محطة الإنتاج غير محددة'} className="space-y-2">
                            <p className="text-xs font-semibold text-slate-700">{station ? stationName(stations, station) : 'محطة الإنتاج غير محددة'}</p>
                            {group.map(slot => slotCard(slot, false))}
                          </section>)
                        )}
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
