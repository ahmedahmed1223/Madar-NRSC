import { appLocale, displayZoneName } from '../../shared/dateFormat';
import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, CalendarPlus, CheckCircle2 } from 'lucide-react';
import type { User } from '../../types';
import { apiFetch } from '../../services/http';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { notify } from '../../services/notify';
import { FormPage } from '../common/FormPage';
import { fromLocalInputValue, toLocalInputValue } from '../../shared/dates';
import { newId } from '../../shared/ids';
import { Booking, BookingLink, BOOKING_CONFLICT_MESSAGE, type BookingSuggestion, bookingConflicts, BOOKING_STATUSES, RESOURCE_KINDS, resourceKindName, type ResourceKind } from '../../shared/planning';
import { stationName, stationsArchiveOf, stationsOf } from '../../shared/stations';

interface BookingFormProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: User;
  users: User[];
  /** Existing booking to edit, or defaults for a new one. */
  booking?: Partial<Booking> | null;
  onSaved?: (b: Booking) => void;
  confirmOnSave?: boolean;
  reconfirmOnReschedule?: boolean;
  resourceKind?: ResourceKind;
}

/** Book a studio, camera, live unit, edit suite or crew; clashes are shown before saving. */
export const BookingForm: React.FC<BookingFormProps> = ({ isOpen, onClose, currentUser, users, booking, onSaved, confirmOnSave, reconfirmOnReschedule, resourceKind }) => {
  const resources = apiService.getResources(false).filter(resource => !resourceKind || resource.kind === resourceKind);
  const initialStart = booking?.start ? new Date(booking.start) : (() => {
    const d = new Date();
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() + 1);
    return d;
  })();
  const initialEnd = booking?.end ? new Date(booking.end) : new Date(initialStart.getTime() + 2 * 3600_000);
  const [resourceId, setResourceId] = useState(booking?.resourceId || resources[0]?.id || '');
  const [title, setTitle] = useState(booking?.title || booking?.link?.title || '');
  const [start, setStart] = useState(toLocalInputValue(initialStart));
  const [end, setEnd] = useState(toLocalInputValue(initialEnd));
  const [status, setStatus] = useState<Booking['status']>(booking?.status || 'CONFIRMED');
  const [assigneeId, setAssigneeId] = useState(booking?.assigneeId || currentUser.id);
  const [notes, setNotes] = useState(booking?.notes || '');
  const [bookingId] = useState(() => booking?.id || newId('bkg'));
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [chosen, setChosen] = useState<Extract<BookingSuggestion, { kind: 'suggested' }> | null>(null);
  const [suggestion, setSuggestion] = useState<{ key: string; data?: BookingSuggestion; error?: boolean }>({ key: '' });
  const savingRef = useRef(false);
  const link: BookingLink | undefined = booking?.link;
  const changeSlot = (setValue: (value: string) => void, value: string) => {
    setValue(value);
    if (setValue === setResourceId) setChosen(null);
    setSuggestion({ key: '' });
    setSaveMessage('');
    if (reconfirmOnReschedule && booking?.id && status === 'CONFIRMED') setStatus('TENTATIVE');
  };

  // An unchanged local field may refer to either occurrence of a repeated DST hour.
  // Keep the exact instant selected in the ruler or saved on an existing booking.
  const toInstant = (value: string, original?: string) =>
    original && value === toLocalInputValue(original) ? original : fromLocalInputValue(value);
  const draft = useMemo(
    () => ({ id: bookingId, resourceId, start: toInstant(start, chosen?.start ?? booking?.start), end: toInstant(end, chosen?.end ?? booking?.end), status }),
    [bookingId, resourceId, start, end, status, chosen, booking?.start, booking?.end]
  );
  const validTimes = !!draft.start && !!draft.end && Date.parse(draft.end) > Date.parse(draft.start);
  const clashes = validTimes ? bookingConflicts(draft as Booking, apiService.getBookings()) : [];
  // Free alternatives of the same kind for the requested slot.
  const kind = resources.find((r) => r.id === resourceId)?.kind;
  const alternatives = clashes.length
    ? resources.filter((r) => r.id !== resourceId && r.kind === kind && !bookingConflicts({ ...draft, resourceId: r.id } as Booking, apiService.getBookings()).length)
    : [];

  const suggestionKey = JSON.stringify([draft.resourceId, draft.start, draft.end, status]);
  const showSuggestion = !booking?.id && !!resources.find(r => r.id === resourceId)?.stationId && validTimes &&
    (clashes.length > 0 || saveMessage === BOOKING_CONFLICT_MESSAGE);
  const currentSuggestion = suggestion.key === suggestionKey && showSuggestion ? suggestion : null;
  const requestSuggestion = async () => {
    setSuggestion({ key: suggestionKey });
    try {
      const query = new URLSearchParams({ resourceId, start: draft.start, end: draft.end });
      const { data } = await apiFetch<{ data: BookingSuggestion }>(`/api/v1/planning/booking-suggestion?${query}`);
      setSuggestion(current => current.key === suggestionKey ? { key: suggestionKey, data } : current);
    } catch {
      setSuggestion(current => current.key === suggestionKey ? { key: suggestionKey, error: true } : current);
    }
  };
  const applySuggestion = (data: Extract<BookingSuggestion, { kind: 'suggested' }>) => {
    setChosen(data);
    setStart(toLocalInputValue(data.start));
    setEnd(toLocalInputValue(data.end));
    setSuggestion({ key: '' });
    setSaveMessage('');
  };
  const displaySuggestedTime = (instant: string, timeZone: string) => new Date(instant).toLocaleString(appLocale(), {
    timeZone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset',
  });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveMessage('');
    try {
      const saved = apiService.saveBooking({
        id: bookingId,
        resourceId,
        title: title.trim(),
        start: draft.start,
        end: draft.end,
        status,
        assigneeId,
        notes: notes.trim() || undefined,
        link,
      });
      if (confirmOnSave) {
        const result = await dataStore.awaitWrite('bookings', saved.id);
        if (!result.ok) {
          if (!result.pending) await dataStore.pull();
          setSaveMessage(result.message || 'لم يؤكد الخادم الحجز بعد.');
          return;
        }
      }
      notify({ type: 'success', message: booking?.id ? 'حُدّث الحجز' : 'تم الحجز' });
      onSaved?.(saved);
      onClose();
    } catch (err: any) {
      if (confirmOnSave) setSaveMessage(err?.message || 'تعذر الحجز');
      else notify({ type: 'error', title: 'تعذر الحجز', message: err?.message });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const grouped = RESOURCE_KINDS.map((k) => ({ ...k, items: resources.filter((r) => r.kind === k.id) })).filter((g) => g.items.length);
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const stationArchive = stationsArchiveOf(settings);

  return (
    <FormPage isOpen={isOpen} onClose={() => { if (savingRef.current) return false; onClose(); }} title={booking?.id ? 'تعديل حجز' : resourceKind === 'STUDIO' ? 'حجز استوديو' : 'حجز مورد'} subtitle={link ? `مرتبط بـ: ${link.title}` : 'استوديو، كاميرا، وحدة بث، غرفة مونتاج أو طاقم'}>
      {resources.length === 0 ? (
        <p className="text-sm text-slate-600 p-6 text-center">{resourceKind === 'STUDIO' ? 'لا توجد استوديوهات قابلة للحجز.' : 'لا توجد موارد قابلة للحجز بعد.'} يضيفها مسؤول الحجوزات من شاشة «حجز الموارد».</p>
      ) : (
        <form onSubmit={save}>
          <fieldset disabled={saving} className="space-y-4 min-w-0">
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="block text-xs font-bold text-slate-700">
              المورد
              <select value={resourceId} onChange={(e) => changeSlot(setResourceId, e.target.value)} className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm">
                {grouped.map((g) => (
                  <optgroup key={g.id} label={g.name}>
                    {g.items.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                        {r.location ? ` — ${r.location}` : ''}
                        {r.stationId && ` — ${stationName(stations, r.stationId, stationArchive)}`}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <label className="block text-xs font-bold text-slate-700">
              الغرض
              <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} placeholder="مثال: تسجيل حلقة، تغطية مؤتمر" className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
            </label>
            <label className="block text-xs font-bold text-slate-700">
              من
              <input type="datetime-local" value={start} onChange={(e) => changeSlot(setStart, e.target.value)} required className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
            </label>
            <label className="block text-xs font-bold text-slate-700">
              إلى
              <input type="datetime-local" value={end} onChange={(e) => changeSlot(setEnd, e.target.value)} required className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
            </label>
            <label className="block text-xs font-bold text-slate-700">
              المستخدم / المسؤول
              <select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm">
                {users
                  .filter((u) => u.isActive !== false)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.fullName} — {u.department}
                    </option>
                  ))}
              </select>
            </label>
            <label className="block text-xs font-bold text-slate-700">
              الحالة
              <select aria-label="الحالة" value={status} onChange={(e) => setStatus(e.target.value as Booking['status'])} className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm">
                {BOOKING_STATUSES.filter((s) => s.id !== 'CANCELLED' || booking?.id).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block text-xs font-bold text-slate-700">
            ملاحظات
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={3} className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
          </label>

          {!validTimes ? (
            <p className="text-xs text-rose-600 font-bold">ينتهي الحجز بعد بدايته.</p>
          ) : clashes.length ? (
            <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-1.5">
              <p className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" /> تعارض: المورد محجوز في هذا الوقت
              </p>
              {alternatives.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span>متاح بدلاً منه:</span>
                  {alternatives.map((r) => (
                    <button key={r.id} type="button" onClick={() => changeSlot(setResourceId, r.id)} className="px-2 py-0.5 rounded-lg bg-white border border-rose-200 font-bold hover:bg-rose-100">
                      {r.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-emerald-700 font-bold flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" /> {resourceKindName(kind)} متاح في هذا الوقت
            </p>
          )}

          {showSuggestion && (
            <div className="space-y-1.5 text-xs">
              <button type="button" disabled={!!currentSuggestion && !currentSuggestion.data && !currentSuggestion.error} onClick={requestSuggestion} className="rounded-lg border px-3 py-1.5 font-bold">
                اقترح موعدًا آخر للمورد نفسه
              </button>
              {currentSuggestion?.data?.kind === 'suggested' ? (
                <div role="status">
                  <p>وقت مقترح حسب توقيت النظام ({displayZoneName(currentSuggestion.data.timeZone)})، غير محجوز:</p>
                  <p><bdi>{displaySuggestedTime(currentSuggestion.data.start, currentSuggestion.data.timeZone)}</bdi> إلى <bdi>{displaySuggestedTime(currentSuggestion.data.end, currentSuggestion.data.timeZone)}</bdi></p>
                  <button type="button" onClick={() => {
                    const data = currentSuggestion.data;
                    if (data?.kind === 'suggested') applySuggestion(data);
                  }} className="mt-1 rounded-lg border px-3 py-1.5 font-bold">استخدم الوقت في النموذج</button>
                </div>
              ) : currentSuggestion && (
                <p role="status">{currentSuggestion.error || currentSuggestion.data?.kind === 'unknown'
                  ? 'تعذّر التحقق من موعد بديل.'
                  : currentSuggestion.data?.kind === 'noWindow'
                    ? 'لا يوجد وقت بديل ضمن ٤٨ ساعة.'
                    : currentSuggestion.data?.kind === 'noConflict'
                      ? 'لم يعد هناك تعارض في الوقت المحدد.'
                      : 'جارٍ التحقق من الوقت…'}</p>
              )}
            </div>
          )}
          {chosen && <p role="status" className="text-xs">تم ملء الوقت المقترح فقط. لن يُحجز إلا بالحفظ وموافقة الخادم.</p>}

          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold">
              إلغاء
            </button>
            <button type="submit" disabled={!validTimes || clashes.length > 0} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-xs font-bold">
              <CalendarPlus className="w-4 h-4" />
              {saving ? 'بانتظار تأكيد الخادم…' : booking?.id ? 'حفظ الحجز' : 'احجز'}
            </button>
          </div>
          </fieldset>
          {saveMessage && <p role="status" className="mt-3 text-sm text-amber-800">{saveMessage}</p>}
        </form>
      )}
    </FormPage>
  );
};
