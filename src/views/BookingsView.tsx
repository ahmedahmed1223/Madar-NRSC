import { ArabicDateInput } from '../components/common/ArabicDateInput';
import { appLocale, basisZone, displayZoneName, zoneOptions } from '../shared/dateFormat';
import { confirmDialog } from '../services/dialogs';
import React, { useEffect, useMemo, useState } from 'react';
import { CollectionPager } from '../components/common/CollectionPager';
import { CalendarRange, ChevronLeft, ChevronRight, Pencil, Plus, Power, Settings2, Trash2 } from 'lucide-react';
import type { User } from '../types';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { RbacService } from '../services/rbacService';
import { tryAction } from '../services/notify';
import { useLiveData } from '../hooks/useLiveData';
import { useUiStyle } from '../hooks/useUiStyle';
import { BookingForm } from '../components/planning/BookingForm';
import { FormPage } from '../components/common/FormPage';
import { Modal } from '../components/common/Modal';
import { arabicDate, fromLocalInputValue, localDateString } from '../shared/dates';
import { bookingDaySlots, bookingDayWindow, bookingOffset, compareBookingStarts } from '../shared/bookingDay';
import { Booking, bookingsOnDay, bookingStatusOf, Resource, RESOURCE_KINDS, resourceKindName, shiftDay } from '../shared/planning';
import { stationGroupsOf, stationName, stationsArchiveOf, stationsOf, stationScope } from '../shared/stations';

const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString(appLocale(), { ...zoneOptions(), hour: '2-digit', minute: '2-digit' });
const dayOf = (iso: string) => localDateString(new Date(iso));
function timeRange(booking: Booking, zone?: string) {
  const start = fmtTime(booking.start);
  const end = fmtTime(booking.end);
  const startOffset = bookingOffset(Date.parse(booking.start), zone);
  const endOffset = bookingOffset(Date.parse(booking.end), zone);
  return !startOffset || !endOffset || startOffset === endOffset ? [start, end] : [start + ' (' + startOffset + ')', end + ' (' + endOffset + ')'];
}

interface BookingsViewProps {
  currentUser: User;
  users: User[];
  /** Booking opened from a notification. */
  focusId?: string | null;
  trashLink?: React.ReactNode;
}

/** Studios, cameras, live units, edit suites and crews on one day timeline; overlapping bookings are refused. */
export const BookingsView: React.FC<BookingsViewProps> = ({ currentUser, users, focusId, trashLink }) => {
  const { isClassic } = useUiStyle();
  useLiveData(['resources', 'bookings', 'settings'], 60_000);
  const timezone = basisZone();
  const canBook = RbacService.hasPermission(currentUser, 'resources.book') || RbacService.hasPermission(currentUser, 'resources.manage');
  const canManage = RbacService.hasPermission(currentUser, 'resources.manage');
  const resources = apiService.getResources();
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const stationArchive = stationsArchiveOf(settings);
  const allowedStations = stationScope(stations, currentUser, stationGroupsOf(settings));
  const stationChoices = RbacService.hasPermission(currentUser, 'system.settings') ? stations : stations.filter(station => allowedStations.has(station.id));
  const stationLabel = (id: string) => stationName(stations, id, stationArchive);
  const bookings = apiService.getBookings();
  const focused = focusId ? bookings.find((b) => b.id === focusId) : undefined;
  const [day, setDay] = useState(() => (focused ? localDateString(new Date(focused.start)) : localDateString()));
  const [kind, setKind] = useState<string>('ALL');
  const [editing, setEditing] = useState<Partial<Booking> | null>(null);
  const [viewing, setViewing] = useState<Booking | null>(null);
  const [managing, setManaging] = useState(false);
  const [now, setNow] = useState(Date.now());

  const [focusRetry, setFocusRetry] = useState(0);
  const [focusState, setFocusState] = useState<'loading' | 'failed' | null>(null);
  useEffect(() => {
    setViewing(null);
    setFocusState(null);
    if (!focusId) return;
    let cancelled = false;
    setFocusState('loading');
    void dataStore.loadReferences('bookings', [focusId]).then(rows => {
      if (cancelled) return;
      if (!rows.some(row => row.id === focusId && !row.d.deletedAt)) return setFocusState('failed');
      const booking = apiService.getBookings().find(item => item.id === focusId && !item.deletedAt);
      if (!booking) return setFocusState('failed');
      setDay(dayOf(booking.start));
      setViewing(booking);
      setFocusState(null);
    }).catch(() => { if (!cancelled) setFocusState('failed'); });
    return () => { cancelled = true; };
  }, [focusId, focusRetry]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const window = useMemo(() => bookingDayWindow(day, timezone), [day, timezone]);
  const { start: dayStart, end: dayEnd } = window;
  const slots = useMemo(() => bookingDaySlots(window, timezone), [window, timezone]);
  const columns = slots.map(slot => `minmax(0, ${slot.hours}fr)`).join(' ') || '1fr';
  const repeated = new Set(slots.filter((slot, index) => slots.findIndex(other => other.clock === slot.clock) < index).map(slot => slot.clock));
  const pct = (ms: number) => ((Math.min(Math.max(ms, dayStart), dayEnd) - dayStart) / (dayEnd - dayStart)) * 100;
  const todays = useMemo(
    () => bookingsOnDay(bookings, day, timezone).filter((booking) => booking.status !== 'CANCELLED').sort(compareBookingStarts),
    [bookings, day, timezone],
  );
  const visible = resources.filter((r) => r.isActive !== false && (kind === 'ALL' || r.kind === kind));
  const nowPct = now >= dayStart && now < dayEnd ? pct(now) : null;

  const mine = bookings
    .filter((b) => b.status !== 'CANCELLED' && Date.parse(b.end) > now && (b.assigneeId === currentUser.id || b.bookedById === currentUser.id))
    .sort(compareBookingStarts)
    .slice(0, 8);
  const resName = (id: string) => {
    const resource = resources.find(item => item.id === id);
    if (!resource) return 'مورد محذوف';
    return resource.stationId ? `${resource.name} — ${stationLabel(resource.stationId)}` : resource.name;
  };
  const userName = (id?: string) => users.find((u) => u.id === id)?.fullName || '';
  const canEdit = (b: Booking) => canManage || b.bookedById === currentUser.id;

  const newAt = (resourceId: string | undefined, instant: number) => {
    if (!canBook || !Number.isFinite(instant)) return;
    setEditing({ resourceId, start: new Date(instant).toISOString(), end: new Date(instant + 2 * 3600_000).toISOString() });
  };
  const openNewBooking = (resourceId?: string) => {
    if (day === localDateString()) setEditing({ resourceId });
    else newAt(resourceId, Date.parse(fromLocalInputValue(day + 'T09:00', timezone)));
  };

  return (
    <div data-midone-communication="bookings" className="space-y-5">
      {focusState === 'loading' && <p role="status">جارٍ تحميل الحجز…</p>}
      {focusState === 'failed' && <p role="alert">تعذّر فتح الحجز المطلوب. <button type="button" className="min-h-11 font-bold text-blue-700" onClick={() => setFocusRetry(value => value + 1)}>إعادة المحاولة</button></p>}
      <div className="workspace-heading">
        <div>
          {isClassic ? (
            <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
              <CalendarRange className="w-5 h-5 text-blue-600" />
              حجز الموارد
            </h1>
          ) : (
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2.5">
              <span className="size-9 rounded-xl bg-blue-50 text-blue-700 border border-blue-100 inline-flex items-center justify-center shrink-0" aria-hidden="true">
                <CalendarRange className="w-5 h-5" />
              </span>
              حجز الموارد
            </h1>
          )}
          <p className={isClassic ? 'text-xs text-slate-500 mt-1' : 'text-xs text-slate-600 mt-1'}>احجز الاستوديوهات والمعدات والطواقم. تُراجع التداخلات لكل مورد. {timezone ? <>توقيت المحطة · <bdi className="font-semibold">{displayZoneName(timezone)}</bdi> <bdi dir="ltr" className="text-xs [overflow-wrap:anywhere]">{timezone}</bdi></> : 'المواعيد بتوقيت الجهاز.'}</p>
        </div>
        {isClassic ? (
          <div role="group" aria-label="تاريخ الحجوزات وإجراءاتها" className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 xl:flex xl:flex-wrap">
            <button type="button" onClick={() => setDay(shiftDay(day, -1))} className="w-11 h-11 sm:w-9 sm:h-9 inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white hover:bg-slate-50" aria-label="اليوم السابق">
              <ChevronRight className="w-4 h-4" />
            </button>
            <ArabicDateInput value={day} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="اليوم" className="min-w-0 w-full sm:w-auto min-h-11 sm:min-h-9 px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-sm sm:text-xs" />
            <button type="button" onClick={() => setDay(shiftDay(day, 1))} className="w-11 h-11 sm:w-9 sm:h-9 inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white hover:bg-slate-50" aria-label="اليوم التالي">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div className="col-span-full flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => setDay(localDateString())} className="min-h-11 sm:min-h-9 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold">
                اليوم
              </button>
              {canManage && (
                <button type="button" onClick={() => setManaging(true)} className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-9 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold">
                  <Settings2 className="w-3.5 h-3.5" /> الموارد
                </button>
              )}
              {canBook && (
                <button type="button" onClick={() => openNewBooking()} className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-9 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold">
                  <Plus className="w-3.5 h-3.5" /> حجز جديد
                </button>
              )}
            </div>
          </div>
        ) : (
          <div role="group" aria-label="تاريخ الحجوزات وإجراءاتها" className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <div className="inline-flex max-w-full items-center gap-1 rounded-xl border border-slate-200/90 bg-white p-1 shadow-2xs">
              <button type="button" onClick={() => setDay(shiftDay(day, -1))} className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 transition-colors" aria-label="اليوم السابق">
                <ChevronRight className="w-4 h-4" />
              </button>
              <button type="button" onClick={() => setDay(localDateString())} className={`min-h-11 sm:min-h-8 px-2.5 rounded-lg text-xs font-bold transition-colors ${day === localDateString() ? 'bg-blue-50 text-blue-700' : 'text-slate-700 hover:bg-slate-100'}`}>
                اليوم
              </button>
              <ArabicDateInput value={day} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="اليوم" className="min-w-0 min-h-11 sm:min-h-8 px-2 rounded-lg border border-transparent hover:border-slate-200 bg-transparent text-xs font-mono font-semibold text-slate-800" />
              <button type="button" onClick={() => setDay(shiftDay(day, 1))} className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 transition-colors" aria-label="اليوم التالي">
                <ChevronLeft className="w-4 h-4" />
              </button>
            </div>
            {trashLink}
            {canManage && (
              <button type="button" onClick={() => setManaging(true)} className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-10 px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 shadow-2xs transition-colors">
                <Settings2 className="w-3.5 h-3.5 text-slate-500" /> الموارد
              </button>
            )}
            {canBook && (
              <button type="button" onClick={() => openNewBooking()} className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-10 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-2xs transition-colors">
                <Plus className="w-3.5 h-3.5" /> حجز جديد
              </button>
            )}
          </div>
        )}
      </div>

      {mine.length > 0 && (
        <section className={isClassic ? 'bg-white border border-slate-200 rounded-2xl p-4' : 'midone-panel bg-white border border-slate-200/90 rounded-2xl p-4 shadow-2xs'} aria-label="حجوزاتي القادمة">
          <h2 className="text-sm font-bold text-slate-800 mb-2">حجوزاتي القادمة</h2>
          <ul className="grid sm:grid-cols-2 gap-2">
            {mine.map((b) => (
              <li key={b.id}>
                <button type="button" onClick={() => setViewing(b)} className="w-full text-start p-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs">
                  <span className="font-bold text-slate-800">{resName(b.resourceId)}</span> — {b.title}
                  <span className="block text-2xs text-slate-500 mt-0.5">
                    {arabicDate(dayOf(b.start))} · من <bdi>{timeRange(b, timezone)[0]}</bdi> إلى {dayOf(b.end) !== dayOf(b.start) && arabicDate(dayOf(b.end))} <bdi>{timeRange(b, timezone)[1]}</bdi>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className={isClassic ? 'flex flex-wrap gap-1.5' : 'midone-communication-tabs midone-toolbar rounded-2xl border border-slate-200/90 bg-white p-2.5 shadow-2xs flex flex-wrap items-center gap-1.5'} role="group" aria-label="نوع المورد">
        {[{ id: 'ALL', name: 'الكل' }, ...RESOURCE_KINDS.filter((k) => resources.some((r) => r.kind === k.id))].map((k) => (
          <button
            key={k.id}
            type="button"
            aria-pressed={kind === k.id}
            onClick={() => setKind(k.id)}
            className={isClassic
              ? `min-h-11 sm:min-h-9 px-3 py-1.5 rounded-xl text-xs font-bold border ${kind === k.id ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'}`
              : `min-h-11 sm:min-h-9 px-3.5 rounded-full text-xs font-bold border transition-colors ${kind === k.id ? 'bg-blue-600 text-white border-blue-600 shadow-2xs' : 'bg-slate-50/70 text-slate-700 border-slate-200 hover:bg-slate-100'}`}
          >
            {k.name}
          </button>
        ))}
      </div>

      <section className={isClassic ? 'bg-white border border-slate-200 rounded-2xl overflow-hidden' : 'midone-booking-schedule midone-panel bg-white border border-slate-200/90 rounded-2xl shadow-2xs overflow-hidden'} aria-label={`جدول ${arabicDate(day)}`}>
        {isClassic ? (
          <div className="p-3 border-b border-slate-100 text-sm font-bold text-slate-800">{arabicDate(day)}</div>
        ) : (
          <div className="midone-booking-schedule-heading px-4 py-3 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-slate-900">{arabicDate(day)}</span>
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-2xs font-bold bg-slate-100 text-slate-700 border border-slate-200/80 tabular-nums">{visible.length} موارد</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-2xs font-semibold text-slate-600">
              <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-emerald-500" aria-hidden="true" />مؤكد</span>
              <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-amber-500" aria-hidden="true" />مبدئي</span>
            </div>
          </div>
        )}
        {visible.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-500">{resources.length ? 'لا موارد من هذا النوع.' : canManage ? 'أضف الموارد القابلة للحجز من زر «الموارد».' : 'لم يضف مسؤول الحجوزات أي موارد بعد.'}</p>
        ) : (
          <div role="region" aria-label="جدول الموارد" tabIndex={0} className="lg:isolate lg:overflow-x-auto focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600">
            <div className="lg:min-w-[900px]">
              <div className={isClassic ? 'hidden lg:flex border-b border-slate-200 text-2xs text-slate-600' : 'midone-booking-hours hidden lg:flex border-b border-slate-200 bg-slate-50/70 text-2xs text-slate-600'}>
                <div className="midone-booking-resource-title sticky start-0 z-30 w-44 xl:w-48 shrink-0 px-2 py-1 border-e border-slate-200 bg-slate-50 font-semibold">المورد</div>
                <div className="flex-1 grid" style={{ gridTemplateColumns: columns }}>
                  {slots.map(slot => (
                    <span key={slot.start} title={slot.clock + ' ' + slot.offset} className="py-1 text-center border-s border-slate-100 font-mono">
                      {slot.clock.endsWith(':00') ? slot.clock.slice(0, 2) : slot.clock}
                      {repeated.has(slot.clock) && <small dir="ltr" className="block text-2xs">{slot.offset.slice(3)}</small>}
                    </span>
                  ))}
                </div>
              </div>
              {visible.map((r) => {
                const rows = todays.filter((b) => b.resourceId === r.id);
                return (
                  <div key={r.id} className="lg:flex border-b border-slate-200 last:border-0">
                    <div className="midone-booking-resource flex items-center justify-between gap-2 p-3 lg:sticky lg:start-0 lg:z-30 lg:w-44 lg:shrink-0 lg:border-e lg:border-slate-200 lg:bg-white lg:p-2 xl:w-48 text-xs">
                      <div className="min-w-0">
                        <p className="font-bold text-slate-800 max-lg:text-sm [overflow-wrap:anywhere] lg:truncate" title={r.name}>{r.name}</p>
                        <p className="text-2xs text-slate-600">
                          {resourceKindName(r.kind)}{r.stationId && ` · ${stationLabel(r.stationId)}`}
                        </p>
                      </div>
                      {canBook && (
                        <button type="button" aria-label={`حجز ${r.name}`} title={`حجز ${r.name}`} onClick={() => openNewBooking(r.id)} className={isClassic
                          ? 'min-h-11 shrink-0 inline-flex items-center justify-center gap-1 px-2.5 lg:min-h-9 lg:min-w-9 lg:px-0 rounded-lg border border-slate-300 text-blue-700 font-bold hover:bg-blue-50'
                          : 'min-h-11 shrink-0 inline-flex items-center justify-center gap-1 px-2.5 lg:min-h-9 lg:min-w-9 lg:px-0 rounded-xl border border-slate-200 text-blue-700 font-bold hover:border-blue-300 hover:bg-blue-50 transition-colors'}>
                          <Plus className="w-4 h-4" aria-hidden="true" />
                          <span className="lg:sr-only">حجز</span>
                        </button>
                      )}
                    </div>
                    <div className="midone-booking-mobile-list lg:hidden px-3 pb-3">
                      {rows.length === 0 ? <p className="text-xs text-slate-600">لا حجوزات في هذا اليوم.</p> : (
                        <ul className="space-y-1">
                          {rows.map((b) => (
                            <li key={b.id}>
                              <button type="button" onClick={() => setViewing(b)} className="w-full min-h-11 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-start hover:border-blue-400">
                                <span className="block text-sm font-semibold text-slate-900 [overflow-wrap:anywhere]">{b.title}</span>
                                <span className="flex flex-wrap items-center gap-x-2 text-xs text-slate-600">
                                  <span dir="ltr" className="tabular-nums">{timeRange(b, timezone).join(' – ')}</span>
                                  {dayOf(b.start) !== dayOf(b.end) && <span>ينتهي {arabicDate(dayOf(b.end))}</span>}
                                  <span>{bookingStatusOf(b.status).name}</span>
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div className="hidden lg:block flex-1 relative h-14">
                      <div className="absolute inset-0 grid" style={{ gridTemplateColumns: columns }}>
                        {slots.map(slot => (
                          <button
                            key={slot.start}
                            type="button"
                            tabIndex={-1}
                            disabled={!canBook}
                            onClick={() => newAt(r.id, slot.start)}
                            aria-label={`حجز ${r.name} الساعة ${slot.clock} (${slot.offset})`}
                            className="border-s border-slate-100 hover:bg-blue-50/60 disabled:hover:bg-transparent"
                          />
                        ))}
                      </div>
                      {nowPct !== null && <div className="absolute top-0 bottom-0 w-0.5 bg-red-500 z-10 pointer-events-none" style={{ insetInlineStart: `${nowPct}%` }} />}
                      {rows.map((b) => {
                        const s = pct(Date.parse(b.start));
                        const e = pct(Date.parse(b.end));
                        const [startTime, endTime] = timeRange(b, timezone);
                        return (
                          <button
                            key={b.id}
                            type="button"
                            onClick={() => setViewing(b)}
                            title={`${b.title} — من ${fmtTime(b.start)} إلى ${fmtTime(b.end)}${b.bookedByName ? ` — ${b.bookedByName}` : ''}`}
                            className={`@container absolute top-1.5 bottom-1.5 rounded-lg border px-1 text-2xs font-bold text-start overflow-hidden whitespace-nowrap z-20 ${bookingStatusOf(b.status).tone} ${
                              focusId === b.id ? 'ring-2 ring-blue-500' : ''
                            }`}
                            style={{ insetInlineStart: `${s}%`, width: `${Math.min(100 - s, Math.max(e - s, 1.5))}%` }}
                          >
                            <span className="block truncate">{b.title}</span>
                            <span dir="ltr" className="block font-normal tabular-nums text-start">
                              <span className="@max-[2.25rem]:sr-only">{startTime}</span><span className="@max-[5rem]:sr-only">–{endTime}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      <CollectionPager collection="bookings" noun="الحجوزات" />

      {/* Booking details */}
      {viewing && (
        <Modal isOpen onClose={() => setViewing(null)} title={viewing.title} subtitle={resName(viewing.resourceId)} maxWidth="md">
          <div className="midone-booking-detail space-y-3 text-sm">
            <dl className="text-xs space-y-1.5 text-slate-700">
              <div>
                <dt className="inline font-bold">الموعد: </dt>
                <dd className="inline">
                  {arabicDate(dayOf(viewing.start))} من <bdi>{timeRange(viewing, timezone)[0]}</bdi> إلى {dayOf(viewing.end) !== dayOf(viewing.start) && arabicDate(dayOf(viewing.end))} <bdi>{timeRange(viewing, timezone)[1]}</bdi>
                </dd>
              </div>
              <div>
                <dt className="inline font-bold">الحالة: </dt>
                <dd className="inline">{bookingStatusOf(viewing.status).name}</dd>
              </div>
              <div>
                <dt className="inline font-bold">حجزه: </dt>
                <dd className="inline">{viewing.bookedByName}</dd>
                {viewing.assigneeId && viewing.assigneeId !== viewing.bookedById && <dd className="inline"> — لـ {userName(viewing.assigneeId)}</dd>}
              </div>
              {viewing.link && (
                <div>
                  <dt className="inline font-bold">مرتبط بـ: </dt>
                  <dd className="inline">
                    <a
                      href={viewing.link.kind === 'episode' ? `/episodes/${encodeURIComponent(viewing.link.id)}`
                        : viewing.link.kind === 'bulletin' ? `/bulletins/${encodeURIComponent(viewing.link.id)}` : '/diary'}
                      className="text-blue-700 hover:underline font-semibold"
                    >
                      {viewing.link.title}
                    </a>
                  </dd>
                </div>
              )}
              {viewing.notes && <p className="whitespace-pre-line bg-slate-50 rounded-lg p-2">{viewing.notes}</p>}
            </dl>
            {canEdit(viewing) && viewing.status !== 'CANCELLED' && (
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={async () => {
                    if (!(await confirmDialog('إلغاء هذا الحجز؟'))) return;
                    if (tryAction('إلغاء الحجز', () => apiService.cancelBooking(viewing.id), 'أُلغي الحجز')) setViewing(null);
                  }}
                  className="min-h-11 px-3 py-2 rounded-xl border border-rose-200 text-rose-700 text-xs font-bold hover:bg-rose-50"
                >
                  إلغاء الحجز
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditing(viewing);
                    setViewing(null);
                  }}
                  className="min-h-11 inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
                >
                  <Pencil className="w-3.5 h-3.5" /> تعديل
                </button>
              </div>
            )}
          </div>
        </Modal>
      )}

      {editing && <BookingForm isOpen onClose={() => setEditing(null)} currentUser={currentUser} users={users} booking={editing} confirmOnSave reconfirmOnReschedule />}
      {managing && <ResourcesManager onClose={() => setManaging(false)} resources={resources} stations={stationChoices} stationLabel={stationLabel} />}
    </div>
  );
};

const ResourcesManager: React.FC<{
  onClose: () => void;
  resources: Resource[];
  stations: ReturnType<typeof stationsOf>;
  stationLabel: (id: string) => string;
}> = ({ onClose, resources, stations, stationLabel }) => {
  const [draft, setDraft] = useState<Partial<Resource>>({ kind: 'STUDIO' });
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (tryAction('حفظ المورد', () => apiService.saveResource({ ...draft, name: (draft.name || '').trim(), location: draft.location?.trim() || undefined }), draft.id ? 'حُدّث المورد' : 'أُضيف المورد')) {
      setDraft({ kind: draft.kind });
    }
  };
  return (
    <FormPage isOpen onClose={onClose} title="الموارد القابلة للحجز" subtitle="استوديوهات، كاميرات، وحدات بث، غرف مونتاج، طواقم">
      <form onSubmit={save} className="grid sm:grid-cols-2 xl:grid-cols-5 gap-2 items-end mb-4">
        <label className="text-xs font-bold text-slate-700 sm:col-span-1">
          النوع
          <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as Resource['kind'] })} className="mt-1 w-full px-2 py-2 rounded-xl border border-slate-300 bg-white text-sm">
            {RESOURCE_KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs font-bold text-slate-700">
          الاسم
          <input value={draft.name || ''} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={120} placeholder="استوديو 2" className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
        </label>
        <label className="text-xs font-bold text-slate-700">
          المكان (اختياري)
          <input value={draft.location || ''} onChange={(e) => setDraft({ ...draft, location: e.target.value })} maxLength={120} className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
        </label>
        <label className="text-xs font-bold text-slate-700">
          المحطة أو النقطة الميدانية
          <select value={draft.stationId ?? ''} onChange={event => setDraft({ ...draft, stationId: event.target.value || undefined })} className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-2 text-sm">
            <option value="">مشترك بين المحطات</option>
            {draft.stationId && !stations.some(station => station.id === draft.stationId) && <option value={draft.stationId}>{stationLabel(draft.stationId)}</option>}
            {stations.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
          </select>
        </label>
        <div className="flex gap-2">
          <button type="submit" className="flex-1 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold">
            {draft.id ? 'حفظ' : 'إضافة'}
          </button>
          {draft.id && (
            <button type="button" onClick={() => setDraft({ kind: 'STUDIO' })} className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold">
              جديد
            </button>
          )}
        </div>
      </form>
      <ul className="divide-y divide-slate-100 border border-slate-200 rounded-2xl">
        {resources.length === 0 && <li className="p-4 text-xs text-slate-500 text-center">لا موارد بعد</li>}
        {resources.map((r) => (
          <li key={r.id} className="p-3 flex items-center justify-between gap-2 text-xs">
            <span className={r.isActive === false ? 'text-slate-500 line-through' : ''}>
              <span className="font-bold text-slate-800">{r.name}</span> — {resourceKindName(r.kind)}
              {r.location ? ` — ${r.location}` : ''}
              {r.stationId && ` — ${stationLabel(r.stationId)}`}
            </span>
            <span className="flex gap-1">
              <button type="button" onClick={() => setDraft(r)} aria-label={`تعديل ${r.name}`} className="p-1.5 rounded hover:bg-slate-100">
                <Pencil className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => tryAction('تحديث المورد', () => apiService.saveResource({ ...r, isActive: r.isActive === false }), r.isActive === false ? 'أُعيد المورد للخدمة' : 'أُخرج المورد من الخدمة')}
                aria-label={r.isActive === false ? `إعادة ${r.name} للخدمة` : `إخراج ${r.name} من الخدمة`}
                title={r.isActive === false ? 'إعادة للخدمة' : 'خارج الخدمة'}
                className="p-1.5 rounded hover:bg-slate-100"
              >
                <Power className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={async () => {
                  if ((await confirmDialog(`حذف ${r.name}؟`))) tryAction('حذف المورد', () => apiService.deleteResource(r.id), 'حُذف المورد');
                }}
                aria-label={`حذف ${r.name}`}
                className="p-1.5 rounded hover:bg-rose-50 text-rose-600"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </span>
          </li>
        ))}
      </ul>
    </FormPage>
  );
};

export default BookingsView;
