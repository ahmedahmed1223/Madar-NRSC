import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import { scheduleWarnings, type BroadcastSlot } from '../../shared/bookingSchedule';
import { stationTimeZone } from '../../shared/dates';
import { stationWall } from '../../shared/stationTime';
import { visibleBroadcastSlots } from './visibleBroadcastSlots';

interface Props {
  scope?: ReadonlySet<string>;
  dates?: string[];
  slots?: BroadcastSlot[];
  station?: string;
  studio?: string;
}

export function ScheduleConflicts({ scope, dates, slots, station, studio }: Props) {
  useLiveData(['bookings', 'resources', 'episodes', 'bulletins', 'users', 'settings'], 60_000);
  if (!RbacService.canOpenScreen(apiService.getCurrentUser(), 'bookings')) return null;
  const visible = (id?: string) => {
    if (station) return station === 'unassigned:' ? !id : station === id;
    return !id || !scope || scope.has(id);
  };
  const resources = apiService.getResources().filter(r => visible(r.stationId) && (!studio || studio === 'ALL' || r.name === studio));
  const reporters = new Map(apiService.getUsers().filter(user => user.role === 'REPORTER').map(user => [user.id, user.fullName]));
  const zone = stationTimeZone(apiService.getSettings().defaultTimezone) ?? 'UTC';
  const warnings = scheduleWarnings(apiService.getBookings(), resources, (slots || visibleBroadcastSlots())
    .filter(slot => visible(slot.stationId)), reporters, zone, Date.now(), dates);
  if (!warnings.length) return null;
  return <section aria-label="تعارضات الموارد" className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
    <div className="flex flex-wrap items-center justify-between gap-x-3">
      <h3 className="font-bold">تعارضات الموارد {dates ? 'في الفترة المعروضة' : 'خلال 24 ساعة'} ({warnings.length})</h3>
      <button type="button" className="min-h-10 font-bold underline" onClick={() => navigateTo.emit('/bookings')}>مراجعة الحجوزات</button>
    </div>
    <ul className="divide-y divide-amber-200">{warnings.slice(0, 5).map(item => {
      const at = stationWall(item.start, zone);
      return <li key={item.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-1">
        <bdi dir="ltr" className="tabular-nums">{at.date} · {at.clock.slice(0, 5)}</bdi>
        <strong>{item.title}</strong><span className="wrap-anywhere">{item.detail}</span>
      </li>;
    })}</ul>
  </section>;
}
