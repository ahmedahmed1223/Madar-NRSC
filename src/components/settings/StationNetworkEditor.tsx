import { useEffect, useId, useState, type FormEvent } from 'react';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { confirmNamedChanges } from '../../services/dialogs';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { notify } from '../../services/notify';
import { SINGLETON_ID } from '../../shared/collections';
import { stationChildrenIds, stationsError, stationsOf, type Station } from '../../shared/stations';

const input = 'w-full min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
const action = 'min-h-11 rounded-lg border border-slate-300 px-3 text-xs font-bold text-slate-700 hover:bg-slate-50';

export function stationSiteLabel(station: Station): string {
  if (station.isMain) return 'محطة رئيسية';
  if (station.kind === 'field') return 'نقطة ميدانية';
  return station.parentStationId ? 'فرع' : 'محطة مستقلة';
}

/** Depth-first for the list, with each parent aligned to the middle of its children on the map. */
export function stationHierarchyRows(stations: readonly Station[]) {
  const known = new Set(stations.map(station => station.id));
  const visited = new Set<string>();
  const rows: { station: Station; depth: number; row: number }[] = [];
  let nextRow = 0;
  const visit = (station: Station, depth: number) => {
    if (visited.has(station.id)) return;
    visited.add(station.id);
    const location = { station, depth, row: 0 };
    rows.push(location);
    const firstRow = nextRow;
    for (const child of stations) {
      if (child.parentStationId === station.id) visit(child, depth + 1);
    }
    if (nextRow === firstRow) nextRow++;
    location.row = (firstRow + nextRow - 1) / 2;
  };
  for (const station of stations) {
    if (!station.parentStationId || !known.has(station.parentStationId)) visit(station, 0);
  }
  for (const station of stations) visit(station, 0);
  return rows;
}

export function StationHierarchyFields({ station, stations, onChange, moveOnly }: {
  station: Station;
  stations: readonly Station[];
  moveOnly?: boolean;
  onChange: (changes: Pick<Station, 'kind' | 'parentStationId'>) => void;
}) {
  const fieldId = useId();
  const typeId = fieldId + '-kind';
  const parentId = fieldId + '-parent';
  const descendants = stationChildrenIds(stations, station.id);
  const eligibleParents = stations.filter(peer => peer.id !== station.id && peer.kind !== 'field' && !descendants.has(peer.id));
  const isField = station.kind === 'field';
  return <div className="grid gap-3 sm:grid-cols-2">
    {!moveOnly && <label htmlFor={typeId} className="space-y-1 text-xs font-bold text-slate-800">
      <span>نوع الموقع</span>
      <select id={typeId} value={isField ? 'field' : 'station'} disabled={!!station.isMain} className={input}
        onChange={event => onChange({ kind: event.target.value === 'field' ? 'field' : undefined })}>
        <option value="station">محطة</option>
        <option value="field" disabled={descendants.size > 0 || eligibleParents.length === 0}>نقطة ميدانية</option>
      </select>
    </label>}
    <label htmlFor={parentId} className="space-y-1 text-xs font-bold text-slate-800">
      <span>المحطة الأم</span>
      <select id={parentId} value={station.parentStationId || ''} disabled={!!station.isMain} required={isField} className={input}
        onChange={event => onChange({ parentStationId: event.target.value || undefined })}>
        <option value="" disabled={isField}>{isField ? 'اختر المحطة الأم' : 'بلا محطة أم'}</option>
        {eligibleParents.map(peer => <option key={peer.id} value={peer.id}>{peer.name || 'محطة بلا اسم'}</option>)}
      </select>
    </label>
  </div>;
}

export function StationNetworkEditor({ station, stations, onClose, moveOnly, onDraftChange }: {
  station: Station;
  stations: readonly Station[];
  onClose: () => void;
  moveOnly?: boolean;
  onDraftChange: (state: { dirty: boolean; busy: boolean }) => void;
}) {
  const formId = useId();
  const [baseline] = useState(() => JSON.stringify(stationsOf(apiService.getSettings())));
  const [draft, setDraft] = useState(station);
  const [original] = useState(station);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = JSON.stringify(draft) !== JSON.stringify(original);
  useSettingsFormGuard(dirty, saving, onClose);
  useEffect(() => onDraftChange({ dirty, busy: saving }), [dirty, saving, onDraftChange]);
  const peers = stations.filter(peer => peer.id !== station.id && !peer.isMain);
  const canOpenLinks = !draft.parentStationId && draft.kind !== 'field';
  const openLinks = canOpenLinks && draft.linkedIds === undefined;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || saving) return;
    const latest = stationsOf(apiService.getSettings());
    if (JSON.stringify(latest) !== baseline) {
      setError('تغيّرت إعدادات المحطات منذ فتح المحرر. أغلقه وافتح المحطة مجددًا لمراجعة التغييرات.');
      return;
    }
    const next = latest.map(peer => peer.id === station.id
      ? { ...draft, name: draft.name.trim(), isMain: draft.isMain || undefined }
      : draft.isMain && peer.isMain ? { ...peer, isMain: undefined } : peer);
    const invalid = stationsError(next);
    if (invalid) {
      setError(invalid);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const changes: string[] = [];
      if (draft.name.trim() !== original.name) changes.push('إعادة تسمية «' + original.name + '» إلى «' + draft.name.trim() + '».');
      if (draft.parentStationId !== original.parentStationId) {
        const parent = latest.find(peer => peer.id === draft.parentStationId);
        changes.push('نقل «' + draft.name.trim() + '» إلى «' + (parent?.name ?? 'المستوى الرئيسي') + '».');
      }
      if (!await confirmNamedChanges(changes)) return;
      if (JSON.stringify(stationsOf(apiService.getSettings())) !== baseline) {
        setError('تغيّرت المحطات أثناء المراجعة. أغلق المحرر وافتحه مجددًا.');
        return;
      }
      apiService.saveSettings({ stations: next });
      const result = await dataStore.awaitWrite('settings', SINGLETON_ID);
      if (!result.ok) throw new Error(result.message || 'لم يؤكد الخادم حفظ المحطة');
      notify({ type: 'success', message: 'حُفظت المحطة في الخريطة' });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذّر حفظ المحطة');
    } finally {
      setSaving(false);
    }
  };

  return <form onSubmit={save} aria-label="تحرير المحطة في الخريطة" className="border-t border-slate-200 p-4">
    <fieldset disabled={saving} className="space-y-3">
      <h5 className="text-sm font-bold text-slate-900">{moveOnly ? 'نقل ' : 'تعديل '}{original.name}</h5>
      {!moveOnly && <div className="grid gap-3 sm:grid-cols-2">
        <label htmlFor={formId} className="space-y-1 text-xs font-bold text-slate-800">
          <span>اسم المحطة</span>
          <input id={formId} required maxLength={60} className={input} value={draft.name}
            onChange={event => setDraft({ ...draft, name: event.target.value })} />
        </label>
        <label className="flex min-h-11 items-center gap-2 self-end text-sm">
          <input type="checkbox" checked={!!draft.isMain} disabled={!!draft.parentStationId || draft.kind === 'field'}
            onChange={event => setDraft({ ...draft, isMain: event.target.checked })} />
          تعيينها محطة رئيسية
        </label>
      </div>}
      <StationHierarchyFields station={draft} stations={stations} moveOnly={moveOnly} onChange={changes => setDraft(current => ({ ...current, ...changes }))} />
      {!moveOnly && !draft.isMain && <fieldset className="space-y-2">
        <legend className="text-xs font-bold text-slate-800">روابط التعاون الصادرة من هذه المحطة</legend>
        {canOpenLinks && <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={openLinks} onChange={event => setDraft({ ...draft, linkedIds: event.target.checked ? undefined : [] })} />
          التعاون المفتوح مع المحطات غير المقيدة
        </label>}
        {!openLinks && <div className="flex flex-wrap gap-x-5">
          {peers.map(peer => <label key={peer.id} className="flex min-h-11 items-center gap-2 break-words text-sm">
            <input type="checkbox" checked={draft.linkedIds?.includes(peer.id) || false} onChange={event => {
              const selected = draft.linkedIds || [];
              setDraft({ ...draft, linkedIds: event.target.checked ? [...selected, peer.id] : selected.filter(id => id !== peer.id) });
            }} />
            {peer.name}
          </label>)}
        </div>}
      </fieldset>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!dirty || saving} className="min-h-11 rounded-lg bg-blue-600 px-4 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50">{saving ? 'جارٍ الحفظ…' : 'حفظ المحطة'}</button>
        <button type="button" onClick={onClose} className={action}>إلغاء تعديل المحطة</button>
      </div>
    </fieldset>
    {error && <p role="alert" className="mt-2 text-sm font-bold text-rose-700">{error}</p>}
  </form>;
}
