import { apiService } from '../../services/api';
import { broadcastSlot } from '../../shared/bookingSchedule';

export function visibleBroadcastSlots() {
  const stations = new Map(apiService.getUsers().map(user => [user.id, user.stationId]));
  return [...apiService.getEpisodes(), ...apiService.getBulletins()]
    .map(show => broadcastSlot(show, id => stations.get(id)));
}
