import { useState } from 'react';
import { CgBroadcastCapture } from '../cg/CgScreenCapture';
import { bridgePath, type CgIdentity, type CgIndex, type CgStation, useCgQuery } from '../cg/cgApi';

export function AirBroadcastCapture({ stationId, allowService }: { stationId?: string | null; allowService: boolean }) {
  const bridge = useCgQuery<CgIndex>('/api/v1/cg');
  const stations = bridge.data?.stations.filter(station => station.configured && (
    station.identityMode === 'linked'
      ? bridge.data?.canCapture && station.captureEnabled
      : allowService && bridge.data?.canAir && station.bridgeLiveUrl
  )) ?? [];
  const [stationChoice, setStationChoice] = useState('');
  const active = stationId
    ? stations.find(station => station.id === stationId)
    : stations.length === 1 ? stations[0] : stations.find(station => station.id === stationChoice);
  if (!stations.length || bridge.error || (stationId && !active)) return null;
  return <div className="flex flex-wrap items-end gap-2">
    {!stationId && stations.length > 1 && <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
      محطة الالتقاط
      <select className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-slate-900" value={active?.id ?? ''} onChange={event => setStationChoice(event.target.value)}>
        <option value="">اختر المحطة</option>
        {stations.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
      </select>
    </label>}
    {active && <AirStationCapture key={active.id} station={active} />}
  </div>;
}

function AirStationCapture({ station }: { station: CgStation }) {
  const linked = station.identityMode === 'linked';
  const identity = useCgQuery<CgIdentity>(linked ? bridgePath(station.id, '/identity') : null, 30_000);
  return <CgBroadcastCapture stationId={station.id} stationName={station.name} bridgeLiveUrl={station.bridgeLiveUrl}
    linked={linked} canCapture={!identity.error && identity.data?.permissions.capture === true} />;
}
