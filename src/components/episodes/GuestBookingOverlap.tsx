import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { navigateTo } from '../../services/uiEvents';
import { overlappingGuestBookings } from '../../shared/coverageOverlap';
import { guestClashes } from '../../shared/episodePlan';
import { stationName, stationsOf } from '../../shared/stations';

export function GuestBookingOverlap({ guestId, showId, producerId }: { guestId: string; showId: string; producerId?: string }) {
  useLiveData(['episodes', 'bulletins', 'bulletinStories', 'users'], 30_000);
  const directory = apiService.getUsers();
  const stationId = directory.find(user => user.id === producerId)?.stationId || apiService.getCurrentUser().stationId;
  const stations = stationsOf(apiService.getSettings());
  const shows = apiService.getAirShows();
  const show = shows.find(item => item.id === showId);
  const conflicts = guestClashes(show, guestId, shows);
  const overlapping = overlappingGuestBookings(guestId, showId, shows, directory, stationId);
  if (!overlapping.length && !conflicts.length) return null;
  return <>
    {conflicts.length > 0 && <aside role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
      تعارض في موعد الضيف
      <ul>{conflicts.map(other => <li key={other.id}>{other.programName || other.title} · <bdi dir="ltr">{other.broadcastDate} · {other.startTime}</bdi></li>)}</ul>
    </aside>}
    {overlapping.length > 0 && (
    <aside aria-label="حجز الضيف في محطة أخرى" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
      <p>أكّدت محطات أخرى حجز الضيف خلال آخر 24 ساعة.</p>
      <ul>{overlapping.map(({ episode: other, stationId: otherStation }) => (
        <li key={other.id}><button type="button" className="min-h-11 text-start font-semibold underline" onClick={() => navigateTo.emit(`/${other.kind === 'bulletin' ? 'bulletins' : 'episodes'}/${encodeURIComponent(other.id)}`)}>{other.title} · {stationName(stations, otherStation)}</button></li>
      ))}</ul>
    </aside>
    )}
  </>;
}
