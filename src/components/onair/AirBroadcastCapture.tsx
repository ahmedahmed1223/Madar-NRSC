import { useState } from 'react';
import { CgBroadcastCaptureLink } from '../cg/CgScreenCapture';
import { type CgIndex, useCgQuery } from '../cg/cgApi';

export function AirBroadcastCapture({ stationId }: { stationId?: string | null }) {
  const bridge = useCgQuery<CgIndex>('/api/v1/cg');
  const stations = bridge.data?.stations.filter(row => row.configured && row.bridgeLiveUrl) ?? [];
  const [stationChoice, setStationChoice] = useState('');
  const binding = stations.find(station => station.id === stationId);
  const active = binding ?? (stations.length === 1 ? stations[0] : stations.find(station => station.id === stationChoice));
  if (!bridge.data?.canAir || !stations.length || bridge.error) return null;
  return <div className="flex flex-wrap items-center gap-2">
    {!binding && stations.length > 1 && <label className="flex flex-wrap items-center gap-2 text-xs text-slate-200">
      محطة الالتقاط
      <select className="min-h-11 rounded-lg border border-slate-500 bg-slate-800 px-2 text-white" value={active?.id ?? ''} onChange={event => setStationChoice(event.target.value)}>
        <option value="">اختر المحطة</option>
        {stations.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
      </select>
    </label>}
    {active?.bridgeLiveUrl && <CgBroadcastCaptureLink bridgeLiveUrl={active.bridgeLiveUrl} stationName={active.name}
      className="rounded-lg border border-slate-500 px-3 text-xs font-semibold text-white hover:bg-slate-800" />}
  </div>;
}
