import { useEffect, useState } from 'react';
import { GitBranch, List, Map as MapIcon, Move, Pencil, Trash2 } from 'lucide-react';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { confirmNamedChanges } from '../../services/dialogs';
import { notify } from '../../services/notify';
import { SINGLETON_ID } from '../../shared/collections';
import { stationsOf } from '../../shared/stations';
import type { StationNetwork } from '../../shared/stationNetwork';
import type { Station } from '../../shared/stations';
import { FlowchartCanvas } from '../flowchart/FlowchartCanvas';
import { HierarchyOrderButtons, hierarchyNeighbour, swapHierarchyItems } from '../common/HierarchyOrderButtons';
import { StationNetworkEditor, stationHierarchyRows, stationSiteLabel } from './StationNetworkEditor';
import { StationRemovalDialog } from './StationRemovalDialog';
import { FormSaveBar } from '../common/FormSaveBar';

const ACTION = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
const ORDER_CONFLICT = 'تغيّرت المحطات منذ بدء الترتيب. ألغِ المسودة ثم أعد الترتيب من النسخة الحالية.';

interface Props {
  network: StationNetwork;
  stations: readonly Station[];
  initialStationId?: string;
  onEditStations: () => void;
  canEdit?: boolean;
  onDraftChange: (dirty: boolean, busy: boolean) => void;
}

export function StationNetworkChart({ network, stations, initialStationId, onEditStations, canEdit, onDraftChange }: Props) {
  const [mode, setMode] = useState<'map' | 'list'>(() => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 639px)').matches ? 'list' : 'map');
  const [editor, setEditor] = useState<{ id: string; move: boolean }>();
  const [editorState, setEditorState] = useState({ dirty: false, busy: false });
  const [removal, setRemoval] = useState<Station>();
  const [order, setOrder] = useState<{ baseline: string; items: Station[] }>();
  const [orderBusy, setOrderBusy] = useState(false);
  const [orderError, setOrderError] = useState('');
  const orderDirty = !!order;
  const discardOrder = () => {
    setOrder(undefined);
    setOrderError('');
  };
  useSettingsFormGuard(orderDirty, orderBusy, discardOrder);
  useEffect(() => onDraftChange(orderDirty || editorState.dirty, orderBusy || editorState.busy),
    [editorState, onDraftChange, orderBusy, orderDirty]);
  const closeEditor = () => {
    setEditor(undefined);
    setEditorState({ dirty: false, busy: false });
  };
  const [selectedId, setSelectedId] = useState(initialStationId ?? network.nodes[0]?.id);
  const selected = network.nodes.find(node => node.id === selectedId) ?? network.nodes[0];
  const editing = canEdit && editor ? stations.find(station => station.id === editor.id) : undefined;
  const selectNode = (id: string) => { if (!editing && !orderBusy) setSelectedId(id); };
  const stationById = new Map(stations.map(station => [station.id, station]));
  const hierarchy = stationHierarchyRows([...(order?.items ?? stations)].sort((a, b) => Number(!!b.isMain) - Number(!!a.isMain)));
  const positions = new Map(hierarchy.map(({ station, depth, row }, index) => [station.id, { column: depth, row, index }]));
  const ordered = [...network.nodes].sort((a, b) => (positions.get(a.id)?.index ?? 0) - (positions.get(b.id)?.index ?? 0));
  const selectedStation = selected && stationById.get(selected.id);
  const selectedParent = selectedStation?.parentStationId ? stationById.get(selectedStation.parentStationId) : undefined;
  const peers = (order?.items ?? stations)
    .filter(station => station.parentStationId === selectedStation?.parentStationId && !station.isMain);
  const reorder = (direction: -1 | 1) => {
    if (!canEdit || !selectedStation || selectedStation.isMain || editing || orderBusy) return;
    const neighbour = hierarchyNeighbour(peers, selectedStation.id, direction);
    if (!neighbour) return;
    const latest = stationsOf(apiService.getSettings());
    const baseline = order?.baseline ?? JSON.stringify(latest);
    const items = swapHierarchyItems(order?.items ?? latest, selectedStation.id, neighbour.id);
    if (JSON.stringify(items) === baseline) discardOrder();
    else setOrder({ baseline, items });
  };
  const saveOrder = async () => {
    if (!order || !canEdit || orderBusy) return;
    setOrderBusy(true);
    setOrderError('');
    try {
      if (JSON.stringify(stationsOf(apiService.getSettings())) !== order.baseline) throw new Error(ORDER_CONFLICT);
      if (!await confirmNamedChanges(['حفظ الترتيب الجديد للمحطات والفروع في المخطط.'])) return;
      if (JSON.stringify(stationsOf(apiService.getSettings())) !== order.baseline) throw new Error(ORDER_CONFLICT);
      apiService.saveSettings({ stations: order.items });
      const result = await dataStore.awaitWrite('settings', SINGLETON_ID);
      if (!result.ok) throw new Error(result.message || 'لم يؤكد الخادم حفظ الترتيب.');
      discardOrder();
      notify({ type: 'success', message: 'حُفظ ترتيب المحطات.' });
    } catch (cause) {
      setOrderError(cause instanceof Error ? cause.message : 'تعذّر حفظ ترتيب المحطات.');
    } finally {
      setOrderBusy(false);
    }
  };
  const hasHierarchy = network.edges.some(edge => edge.kind === 'parent');
  const scopeNames = selected ? stations.filter(station => selected.scopeIds.includes(station.id)).map(station => station.name) : [];
  const nodeSummary = (id: string) => {
    const node = network.nodes.find(item => item.id === id);
    const station = stationById.get(id);
    if (!node || !station) return '';
    const parent = station.parentStationId ? stationById.get(station.parentStationId) : undefined;
    if (parent) return stationSiteLabel(station) + ' · تتبع ' + parent.name;
    return node.isMain ? 'المحطة الرئيسية؛ تتابع كل المحطات' : node.open ? 'محطة مفتوحة للمحطات غير المقيدة' : 'محطة بنطاق تعاون محدد';
  };

  return (
    <section aria-label="خريطة تعاون المحطات" className="@container min-w-0 overflow-hidden rounded-xl border border-slate-300 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-3 py-2 sm:px-4">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900"><GitBranch size={17} aria-hidden="true" />المحطات وروابط التعاون</h3>
          <p className="mt-0.5 text-xs text-slate-600">الخطوط المتصلة تبيّن التبعية للمحطة الأم، والمتقطعة روابط تعاون مصرّح بها.</p>
        </div>
        <div data-madar-tabs role="group" aria-label="طريقة عرض المحطات" className="grid w-full min-w-0 grid-cols-2 gap-1 rounded-lg border border-slate-200 bg-white p-1 @sm:w-fit">
          <button type="button" aria-pressed={mode === 'map'} onClick={() => setMode('map')} className={`inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-bold focus-visible:outline-2 focus-visible:outline-blue-600 @sm:px-3 ${mode === 'map' ? 'bg-blue-600 text-white' : 'text-slate-700 hover:bg-slate-50'}`}><MapIcon size={15} aria-hidden="true" />عرض الخريطة</button>
          <button type="button" aria-pressed={mode === 'list'} onClick={() => setMode('list')} className={`inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-bold focus-visible:outline-2 focus-visible:outline-blue-600 @sm:px-3 ${mode === 'list' ? 'bg-blue-600 text-white' : 'text-slate-700 hover:bg-slate-50'}`}><List size={15} aria-hidden="true" />عرض قائمة المحطات</button>
        </div>
      </div>

      {!network.nodes.length ? <p className="p-6 text-sm text-slate-600">لا توجد محطات بعد. أضف أول محطة من محرر المحطات.</p> : mode === 'map' ? <FlowchartCanvas
        nodes={ordered.map(node => ({
          id: node.id,
          label: node.name,
          description: nodeSummary(node.id),
          meta: [`${node.memberCount} زملاء`, ...node.groupNames],
          tone: node.isMain ? 'current' : 'neutral',
          testId: `station-node-${node.id}`,
          shape: node.isMain ? 'main-station' : 'station',
          column: positions.get(node.id)?.column,
          row: positions.get(node.id)?.row,
        }))}
        edges={network.edges.map(edge => (edge.kind === 'parent' ? {
          id: edge.id, source: edge.target, target: edge.source, kind: 'forward', testId: 'station-parent-' + edge.source + '-' + edge.target,
        } : { ...edge, kind: 'return', testId: `station-link-${edge.source}-${edge.target}` }))}
        selectedId={selected?.id}
        onSelect={selectNode}
        label="خريطة تعاون المحطات"
        directed={false}
        autoLayout={!hasHierarchy}
        height={460}
      /> : <ul aria-label="قائمة المحطات وروابطها" className="grid gap-3 bg-slate-50 p-3 sm:grid-cols-2 sm:p-4 xl:grid-cols-3">
        {ordered.map(node => <li key={node.id} className="min-w-0">
          <button type="button" aria-pressed={selected?.id === node.id} disabled={!!editing || orderBusy}
            onClick={() => selectNode(node.id)} className={`min-h-11 w-full rounded-xl border p-3 text-start focus-visible:outline-2 focus-visible:outline-blue-600 motion-safe:transition-colors motion-safe:duration-150 ${selected?.id === node.id ? 'border-blue-600 bg-blue-50' : 'border-slate-300 bg-white hover:border-blue-500'}`}>
            <span className="flex items-center justify-between gap-2"><strong className="min-w-0 wrap-anywhere text-sm text-slate-900">{node.name}</strong><span className="shrink-0 text-xs text-slate-700">{node.memberCount} زملاء</span></span>
            <span className="mt-1 block text-xs leading-5 text-slate-600">{nodeSummary(node.id)}</span>
            {!!node.groupNames.length && <span className="mt-1 block text-2xs text-slate-600">{node.groupNames.join('، ')}</span>}
          </button>
        </li>)}
      </ul>}

      {selected && <section aria-label={`تفاصيل محطة ${selected.name}`} className="grid gap-4 border-t border-slate-200 p-4 @2xl:grid-cols-[minmax(0,1fr)_auto] @2xl:items-start">
        <div className="min-w-0 space-y-2 break-words text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="min-w-0 wrap-anywhere text-base font-bold text-slate-900">{selected.name}</h4>
            {selectedStation && !selected.isMain && <span className="rounded-md bg-slate-100 px-2 py-0.5 text-2xs font-bold text-slate-700">{stationSiteLabel(selectedStation)}</span>}
            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-2xs font-bold text-slate-700">{selected.isMain ? 'المحطة الرئيسية' : selected.open ? 'تعاون مفتوح' : 'تعاون محدد'}</span>
            <span className="text-xs text-slate-600">{selected.memberCount} زملاء نشطين</span>
          </div>
          {selectedParent && <p className="text-xs leading-5 text-slate-600"><strong>المحطة الأم:</strong> {selectedParent.name}</p>}
          <p className="leading-6 text-slate-700"><strong>تتابع وتكلّف:</strong> {scopeNames.join('، ') || 'نفسها فقط'}.</p>
          {selected.isMain && <p className="text-xs text-slate-600">المحطة الرئيسية تتابع جميع المحطات والفروع والنقاط الميدانية.</p>}
          {selected.open && !selected.isMain && <p className="text-xs text-slate-600">التعاون المفتوح يسري بين المحطات المستقلة غير المقيّدة.</p>}
          <p className="text-xs leading-5 text-slate-600"><strong>المجموعات:</strong> {selected.groupNames.join('، ') || 'ليست ضمن مجموعة محطات'}.</p>
          <p className="text-xs leading-5 text-slate-600"><strong>المديرون العامون:</strong> {selected.managerNames.join('، ') || 'لا مدير عام محدد لهذه المحطة'}.</p>
        </div>
        {canEdit && selectedStation && !editing && <div className="flex flex-wrap items-center gap-2" role="group" aria-label="إجراءات المحطة المحددة">
          <button type="button" disabled={orderDirty} onClick={() => setEditor({ id: selected.id, move: false })} className={ACTION}>
            <Pencil size={15} aria-hidden="true" />تعديل المحطة في الخريطة
          </button>
          <button type="button" disabled={orderDirty || selected.isMain} onClick={() => setEditor({ id: selected.id, move: true })} className={ACTION}>
            <Move size={15} aria-hidden="true" />نقل المحطة
          </button>
          <HierarchyOrderButtons label="المحطة" up={!orderBusy && !!hierarchyNeighbour(peers, selected.id, -1)}
            down={!orderBusy && !!hierarchyNeighbour(peers, selected.id, 1)} onMove={reorder} />
          <button type="button" disabled={orderDirty} onClick={() => setRemoval(selectedStation)} className={ACTION + ' text-rose-700'}>
            <Trash2 size={15} aria-hidden="true" />حذف المحطة
          </button>
        </div>}
      </section>}
      {editing && <StationNetworkEditor key={editing.id} station={editing} stations={stations} moveOnly={editor?.move}
        onClose={closeEditor} onDraftChange={setEditorState} />}
      {orderDirty && <div className="px-4">
        <FormSaveBar docked={false} status="ترتيب جديد بانتظار التأكيد" error={orderError} saving={orderBusy}>
          <button type="button" className={ACTION} disabled={orderBusy} onClick={discardOrder}>إلغاء ترتيب المحطات</button>
          <button type="button" disabled={orderBusy} onClick={() => void saveOrder()}
            className="min-h-11 rounded-lg bg-blue-700 px-3 text-xs font-bold text-white disabled:opacity-50">حفظ ترتيب المحطات</button>
        </FormSaveBar>
      </div>}
      {removal && <StationRemovalDialog key={removal.id} station={removal} stations={stations}
        onClose={() => setRemoval(undefined)} onRemoved={() => { setRemoval(undefined); setSelectedId(undefined); }} />}
      {!selected && canEdit && <button type="button" onClick={onEditStations} className="m-3 min-h-11 rounded-lg border border-slate-300 px-3 text-xs font-bold text-blue-700">فتح إعدادات المحطات</button>}
    </section>
  );
}
