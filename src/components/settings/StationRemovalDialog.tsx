import { useEffect, useRef, useState } from 'react';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { apiService } from '../../services/api';
import { notify } from '../../services/notify';
import { stationPlacementLabel, stationsOf, type Station } from '../../shared/stations';
import { Modal } from '../common/Modal';

type Usage = Awaited<ReturnType<typeof apiService.getStationUsage>>;
export const STATION_REMOVAL_CHILDREN = 'انقل الفروع والنقاط الميدانية التابعة إلى محطة أخرى ثم أعد محاولة الحذف.';

export function StationRemovalDialog({ station, stations, onClose, onRemoved }: {
  station: Station;
  stations: readonly Station[];
  onClose: () => void;
  onRemoved: () => void;
}) {
  const [usage, setUsage] = useState<Usage>();
  const [replacement, setReplacement] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const cancelRef = useRef<HTMLButtonElement>(null);
  const hasChildren = stations.some(item => item.parentStationId === station.id);
  const needsReplacement = !!usage && Boolean(usage.members.length || usage.openSteps.length || usage.openCardsOwned || usage.localDepartments?.length);
  useSettingsFormGuard(false, saving);

  useEffect(() => {
    if (hasChildren) return;
    let active = true;
    void apiService.getStationUsage(station.id).then(
      result => { if (active) setUsage(result); },
      cause => { if (active) setError(cause instanceof Error ? cause.message : 'تعذّر التحقق من ارتباطات المحطة.'); },
    );
    return () => { active = false; };
  }, [hasChildren, station.id]);

  const remove = async () => {
    if (!usage || saving || hasChildren || (needsReplacement && !replacement)) return;
    if (stationsOf(apiService.getSettings()).some(item => item.parentStationId === station.id)) {
      setError(STATION_REMOVAL_CHILDREN);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const result = await apiService.removeStation(station.id, replacement || undefined);
      const target = stations.find(item => item.id === replacement);
      onRemoved();
      notify({
        type: 'success',
        title: 'حُذفت محطة ' + station.name,
        message: target
          ? 'نُقل ' + result.movedUsers + ' من الزملاء و' + result.movedSteps + ' مهمة مفتوحة إلى ' + target.name + '.'
          : 'يبقى اسمها في سجل الأعمال المنجزة.',
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذّر حذف المحطة.');
      setSaving(false);
    }
  };

  return <Modal isOpen onClose={() => { if (!saving) onClose(); }} initialFocusRef={cancelRef}
    title={'حذف محطة ' + station.name} maxWidth="lg">
    <div className="space-y-4 text-sm text-slate-700">
      {hasChildren ? <p role="alert">{STATION_REMOVAL_CHILDREN}</p>
        : !usage && !error && <p role="status">جارٍ جمع ما يتبع المحطة…</p>}
      {usage && <>
        <p>{needsReplacement ? 'اختر موقعًا بديلًا للعمل المفتوح والزملاء والأقسام المحلية.' : 'لا زملاء ولا مهام مفتوحة في هذه المحطة.'} يبقى اسمها في سجل الأعمال المنجزة.</p>
        {needsReplacement && <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <h4 className="font-bold">الزملاء ({usage.members.length})</h4>
            {!!usage.members.length && <ul className="max-h-36 list-disc overflow-auto ps-5">
              {usage.members.map(person => <li key={person.id}>{person.fullName}</li>)}
            </ul>}
          </div>
          <div>
            <h4 className="font-bold">المهام المفتوحة ({usage.openSteps.length})</h4>
            {!!usage.openSteps.length && <ul className="max-h-36 list-disc overflow-auto ps-5">
              {usage.openSteps.map(step => <li key={step.cardId + ':' + step.stepId}>{step.cardTitle}{step.assigneeName ? ' · ' + step.assigneeName : ''}</li>)}
            </ul>}
            {!!usage.openCardsOwned && <p>{usage.openCardsOwned} تكليف جارٍ تملكه المحطة.</p>}
          </div>
        </div>}
        {!!usage.localDepartments?.length && <p>الأقسام المنتقلة: {usage.localDepartments.map(department => department.name).join('، ')}.</p>}
        {!!usage.managers.length && <p>تُزال المحطة من نطاق متابعة {usage.managers.map(person => person.fullName).join('، ')}.</p>}
        {needsReplacement && <label className="block space-y-1 font-bold">
          <span>المحطة البديلة</span>
          <select value={replacement} disabled={saving} onChange={event => { setReplacement(event.target.value); setError(''); }}
            className="w-full min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm">
            <option value="">اختر المحطة البديلة</option>
            {stations.filter(item => item.id !== station.id).map(item =>
              <option value={item.id} key={item.id}>{stationPlacementLabel(item.id, stations)}</option>)}
          </select>
        </label>}
      </>}
      {error && <p role="alert" className="font-semibold text-rose-700">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button ref={cancelRef} type="button" disabled={saving} onClick={onClose}
          className="min-h-11 rounded-lg border border-slate-300 px-4 font-bold disabled:opacity-50">تراجع</button>
        <button type="button" disabled={saving || !usage || hasChildren || (needsReplacement && !replacement)}
          onClick={() => void remove()} className="min-h-11 rounded-lg bg-rose-700 px-4 font-bold text-white disabled:opacity-50">
          {saving ? 'جارٍ الحذف…' : needsReplacement ? 'نقلهم وحذف المحطة' : 'حذف المحطة'}
        </button>
      </div>
    </div>
  </Modal>;
}
