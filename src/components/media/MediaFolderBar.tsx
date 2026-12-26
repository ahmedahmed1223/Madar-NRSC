import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CalendarDays, Folder, FolderInput, FolderPlus, ListChecks, Move, Pencil, Star, Trash2 } from 'lucide-react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { confirmSaved } from '../../services/confirmSave';
import { dataStore } from '../../services/dataStore';
import { confirmDialog, promptDialog } from '../../services/dialogs';
import { notify } from '../../services/notify';
import { RbacService } from '../../services/rbacService';
import { COLLECTIONS } from '../../shared/collections';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { newId } from '../../shared/ids';
import { mayChangeMediaFolder, mediaFolderNameError, mediaFolderNameKey, type MediaFolder } from '../../shared/mediaFolders';
import { matchesQuery } from '../../shared/search';
import { stationGroupsOf, stationName, stationScope, stationsOf } from '../../shared/stations';
import type { MediaAsset, User } from '../../types';
import { Modal } from '../common/Modal';

import { resolveMediaDrop } from './mediaFolderDrop';
import { folderHistoryTarget, folderPreferencesKey, navigateFolders, readFolderPreferences, treeWidth, type FolderTrail } from './mediaFolderNavigation';
import { folderDropHandlers, MediaFolderPath } from './MediaFolderTree';
import { MediaThumbnail } from './MediaThumbnail';
import { mediaUploadId } from './MediaStorageControls';
export { MediaFolderSidebar } from './MediaFolderTree';

const button = 'inline-flex min-h-11 lg:pointer-fine:min-h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const iconButton = 'inline-flex size-11 lg:pointer-fine:size-9 shrink-0 items-center justify-center rounded-md text-slate-700 hover:bg-slate-100 disabled:opacity-50';

function loadNavigation(key: string | null) {
  let raw = null;
  try { if (key) raw = localStorage.getItem(key); } catch { /* Session only. */ }
  const { current, ...preferences } = readFolderPreferences(raw);
  const trail: FolderTrail = { entries: [current], index: 0 };
  return { ...preferences, key, trail };
}

const subscribeWorkspace = (notify: () => void) => dataStore.subscribe(() => notify());

export function useMediaFolders(user: User, media: MediaAsset[], canUpload: boolean, query: string,
  allFolders: boolean, matchesFilters: (item: MediaAsset) => boolean) {
  useLiveData(['mediaFolders']);
  const records = dataStore.get<MediaFolder[]>(COLLECTIONS.mediaFolders.storageKey, []);
  const folders = records.filter(folder => !folder.deletedAt).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const db = useSyncExternalStore(subscribeWorkspace, () => dataStore.workspaceDatabase(user.id), () => null);
  const key = folderPreferencesKey(db, user.id, user.stationId);
  const [saved, setSaved] = useState(() => loadNavigation(key));
  const navigation = saved.key === key ? saved : loadNavigation(key);
  const { trail, pins, width, hidden } = navigation;
  const folderId = trail.entries[trail.index];
  const [searchEverywhere, setSearchEverywhere] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState(false);
  const [movingFolder, setMovingFolder] = useState(false);
  if (saved !== navigation) {
    setSaved(navigation);
    setSelecting(false);
    setSelected(new Set());
    setSearchEverywhere(false);
  }
  useEffect(() => {
    if (!key || dataStore.workspaceDatabase(user.id) !== db) return;
    // Store only opaque folder IDs. Resolve labels and visibility from the active collection.
    try { localStorage.setItem(key, JSON.stringify({ current: folderId, pins, width, hidden })); }
    catch { /* Storage may be disabled. Navigation still works in memory. */ }
  }, [key, user.id, db, folderId, pins, width, hidden]);
  const pendingDrop = useRef(false);
  const ownStations = new Map(apiService.getUsers().map(person => [person.id, person.stationId]));
  const isManager = RbacService.hasPermission(user, 'media.delete');
  const assignedOnly = assignedWorkOnly((permission) => RbacService.hasPermission(user, permission));
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const scope = stationScope(stations, user, stationGroupsOf(settings));
  const mayChangeFolder = (target: MediaFolder) =>
    !assignedOnly && mayChangeMediaFolder(target, user.id, scope, canUpload, isManager);
  const mayMove = (asset: MediaAsset) => canUpload && !assignedOnly && !asset.privateMessageMedia &&
    (isManager || asset.ownerId === user.id || asset.uploadedById === user.id);
  const folder = folderId ? byId.get(folderId) : undefined;
  const path = (id: string | null | undefined) => {
    const chain: MediaFolder[] = [];
    const visited = new Set<string>();
    for (let current = id && byId.get(id); current && !visited.has(current.id); current = current.parentId && byId.get(current.parentId)) {
      chain.unshift(current);
      visited.add(current.id);
    }
    return chain;
  };
  // Several stations may have a "2026" folder at the same level. Keep the
  // distinction visible through navigation and move confirmation.
  const labels = new Map<string, number>();
  const labelKey = (item: MediaFolder) => (item.parentId ?? '') + '/' + mediaFolderNameKey(item.name);
  for (const item of folders) {
    const key = labelKey(item);
    labels.set(key, (labels.get(key) ?? 0) + 1);
  }
  const label = (item: MediaFolder) => (labels.get(labelKey(item)) ?? 0) > 1
    ? item.name + ' · ' + stationName(stations, item.stationId) : item.name;
  const destinationName = (id: string | null) => path(id).map(label).join(' / ') || 'جذر المكتبة';
  const visit = (next: FolderTrail) => {
    setSaved(current => current.key === key ? { ...current, trail: next } : current);
    setSearchEverywhere(false);
    setSelected(new Set());
  };
  const open = (id: string | null) => visit(navigateFolders(trail, id));
  const history = (step: -1 | 1) => {
    const index = folderHistoryTarget(trail, byId, step);
    return index === undefined ? undefined : () => visit({ ...trail, index });
  };
  const togglePin = (id: string) => {
    if (!byId.has(id)) return;
    setSaved(current => current.key !== key ? current : {
      ...current, pins: current.pins.includes(id) ? current.pins.filter(pin => pin !== id) : [id, ...current.pins],
    });
  };
  useEffect(() => {
    if (folderId && !folder && records.length) {
      setSaved(current => ({ ...current, trail: navigateFolders(current.trail, null) }));
      setSelected(new Set());
    }
  }, [folderId, folder, records.length]);

  const create = async () => {
    const name = (await promptDialog({ title: 'مجلد وسائط جديد', label: 'اسم المجلد', required: true }))?.trim();
    if (!name) return;
    const error = mediaFolderNameError(name);
    if (error) {
      notify({ type: 'error', message: error });
      return;
    }
    const id = newId('media-folder');
    const record: MediaFolder = { id, name, ownerId: user.id, parentId: folder?.id ?? null, stationId: folder?.stationId ?? user.stationId ?? null };
    dataStore.set(COLLECTIONS.mediaFolders.storageKey, [...dataStore.get<MediaFolder[]>(COLLECTIONS.mediaFolders.storageKey, []), record]);
    await confirmSaved('mediaFolders', id, 'أُنشئ المجلد');
  };

  const rename = async (target: MediaFolder) => {
    if (!mayChangeFolder(target)) return false;
    const nextName = (await promptDialog({
      title: 'إعادة تسمية المجلد',
      label: 'اسم المجلد الجديد لـ «' + target.name + '»',
      confirmLabel: 'تأكيد إعادة التسمية',
      defaultValue: target.name,
      required: true,
    }))?.trim();
    if (!nextName || nextName === target.name) return false;
    const error = mediaFolderNameError(nextName);
    if (error) {
      notify({ type: 'error', message: error });
      return false;
    }
    const latest = dataStore.get<MediaFolder[]>(COLLECTIONS.mediaFolders.storageKey, []);
    dataStore.set(
      COLLECTIONS.mediaFolders.storageKey,
      latest.map(row => (row.id === target.id ? { ...row, name: nextName } : row)),
    );
    return confirmSaved('mediaFolders', target.id, 'تغيّر اسم المجلد إلى «' + nextName + '»');
  };

  const isDescendant = (candidateId: string, ancestorId: string): boolean => {
    const visited = new Set<string>();
    let current = byId.get(candidateId);
    while (current && !visited.has(current.id)) {
      if (current.id === ancestorId) return true;
      visited.add(current.id);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return false;
  };

  const validFolderDestinations = (target: MediaFolder): MediaFolder[] => {
    const targetStation = target.stationId ?? null;
    return folders.filter(dest => {
      if (dest.id === target.id) return false;
      if (isDescendant(dest.id, target.id)) return false;
      if (dest.stationId && dest.stationId !== targetStation) return false;
      return true;
    });
  };

  const moveFolder = async (target: MediaFolder, parentId: string | null) => {
    if (movingFolder || !mayChangeFolder(target)) return false;
    const normalizedParent = parentId || null;
    if ((target.parentId ?? null) === normalizedParent) return true;
    if (normalizedParent && !validFolderDestinations(target).some(folder => folder.id === normalizedParent)) return false;
    setMovingFolder(true);
    try {
      const latest = dataStore.get<MediaFolder[]>(COLLECTIONS.mediaFolders.storageKey, []);
      dataStore.set(
        COLLECTIONS.mediaFolders.storageKey,
        latest.map(row => (row.id === target.id ? { ...row, parentId: normalizedParent } : row)),
      );
      return await confirmSaved('mediaFolders', target.id, 'نُقل «' + target.name + '» إلى «' + destinationName(normalizedParent) + '»');
    } finally {
      setMovingFolder(false);
    }
  };

  const removeFolder = async (target: MediaFolder) => {
    if (!mayChangeFolder(target)) return false;
    const hasSubfolders = folders.some(row => row.parentId === target.id);
    const hasMedia = media.some(asset => !asset.deletedAt && asset.folderId === target.id);
    if (hasSubfolders || hasMedia) {
      notify({ type: 'error', message: 'انقل وسائط المجلد ومجلداته الفرعية قبل حذفه' });
      return false;
    }
    const confirmed = await confirmDialog({
      title: 'حذف المجلد',
      message: `نقل المجلد الفارغ «${target.name}» إلى سلة المحذوفات؟ يمكنك استعادته لاحقًا من محذوفات مكتبة الوسائط.`,
      confirmLabel: 'نقل إلى السلة',
      danger: true,
    });
    if (!confirmed) return false;
    const latest = dataStore.get<MediaFolder[]>(COLLECTIONS.mediaFolders.storageKey, []);
    dataStore.set(
      COLLECTIONS.mediaFolders.storageKey,
      latest.filter(row => row.id !== target.id),
    );
    const ok = await confirmSaved('mediaFolders', target.id, 'نُقل المجلد إلى سلة المحذوفات');
    if (ok && folderId === target.id) {
      open(target.parentId ?? null);
    }
    return ok;
  };

  // Keep selections across filter changes, but never move items outside the current results.
  const recursive = searchEverywhere && !!query.trim();
  const results = media.filter(asset => (allFolders || recursive ||
    (asset.folderId && byId.has(asset.folderId) ? asset.folderId : null) === (folder?.id ?? null)) && matchesFilters(asset));
  const inResults = results.filter(asset => selected.has(asset.id));
  const pickable = inResults.filter(mayMove);
  const targets = folders.filter(target => pickable.every(asset => {
    const ownerStation = ownStations.get(asset.ownerId || asset.uploadedById || '');
    return !target.stationId || !ownerStation || target.stationId === ownerStation;
  }));
  const toggle = (id: string) => setSelected(previous => {
    const result = new Set(previous);
    if (result.has(id)) result.delete(id);
    else result.add(id);
    return result;
  });
  const toggleSelectionMode = () => {
    setSelecting(!selecting);
    setSelected(new Set());
  };

  const acceptsDestination = (asset: MediaAsset, targetId: string | null) => {
    const target = targetId ? byId.get(targetId) : undefined;
    if (targetId && !target) return false;
    const ownerStation = ownStations.get(asset.ownerId || asset.uploadedById || '');
    return !target?.stationId || !ownerStation || target.stationId === ownerStation;
  };
  const movingAssets = (assets: MediaAsset[], targetId: string | null) => assets.filter(asset => (asset.folderId || null) !== targetId);
  const describeMove = (assets: MediaAsset[], targetId: string | null) => {
    const files = movingAssets(assets, targetId);
    const subject = files.length === 1 ? '«' + (files[0].title || files[0].fileName) + '»' : 'الملفات المحددة (' + files.length + ')';
    return 'نقل ' + subject + ' إلى «' + destinationName(targetId) + '»؟';
  };

  const move = async (targetId: string | null, assets = pickable) => {
    if (moving || !assets.length || assets.some(asset => !mayMove(asset) || !acceptsDestination(asset, targetId))) return false;
    const files = movingAssets(assets, targetId);
    if (!files.length) return false;
    setMoving(true);
    try {
      const results = await Promise.all(files.map(async asset => {
        if (dataStore.hasPendingWrite('media', asset.id)) return { id: asset.id, ok: false };
        try {
          apiService.updateMedia(asset.id, { folderId: targetId });
          const reply = await dataStore.awaitWrite('media', asset.id);
          return { id: asset.id, ok: reply.ok };
        } catch {
          return { id: asset.id, ok: false };
        }
      }));
      const moved = new Set(results.filter(result => result.ok).map(result => result.id));
      setSelected(current => new Set([...current].filter(id => !moved.has(id))));
      const count = results.filter(result => result.ok).length;
      if (count === results.length) {
        notify({ type: 'success', message: 'نُقلت الملفات إلى «' + destinationName(targetId) + '»' });
        return true;
      }
      notify({ type: 'warning', message: `تأكد نقل ${count} من ${results.length}. راجع الملفات الباقية قبل إعادة المحاولة.` });
      return false;
    } finally {
      setMoving(false);
    }
  };

  const drop = async (payload: string, targetId: string | null) => {
    if (moving || pendingDrop.current) return false;
    const assets = resolveMediaDrop(payload, results, mayMove, asset => acceptsDestination(asset, targetId));
    if (!movingAssets(assets, targetId).length) return false;
    pendingDrop.current = true;
    try {
      if (!await confirmDialog({
        title: 'نقل ملفات الوسائط',
        message: describeMove(assets, targetId),
        confirmLabel: 'تأكيد النقل',
      })) return false;
      return await move(targetId, assets);
    } finally {
      pendingDrop.current = false;
    }
  };

  const visible = folders.filter(row => (recursive || (row.parentId || null) === (folder?.id ?? null)) &&
    (!query.trim() || matchesQuery(query, row.name)));
  const directMedia = new Map<string, { count: number; sample?: MediaAsset }>();
  for (const asset of media) {
    if (!asset.folderId) continue;
    const group = directMedia.get(asset.folderId) ?? { count: 0 };
    group.count++;
    if (!group.sample && (asset.mediaType === 'IMAGE' || asset.mediaType === 'VIDEO') && mediaUploadId(asset)) group.sample = asset;
    directMedia.set(asset.folderId, group);
  }
  const children = new Map<string | null, MediaFolder[]>();
  for (const row of folders) {
    const parent = row.parentId && byId.has(row.parentId) ? row.parentId : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(row);
  }
  return {
    children, directMedia, label, back: history(-1), forward: history(1), togglePin, pins, width, hidden, key,
    setWidth: (value: number) => setSaved(current => ({ ...current, width: treeWidth(value) })),
    toggleTree: () => setSaved(current => ({ ...current, hidden: !current.hidden })),
    drop, destinationName, describeSelectionMove: (targetId: string | null) => describeMove(pickable, targetId),
    selectionMoveCount: (targetId: string | null) => movingAssets(pickable, targetId).length,
    folder, path, visible, targets, open, create, rename, removeFolder, mayChangeFolder, validFolderDestinations, moveFolder, movingFolder,
    canUpload, canFileByDate: canUpload && !assignedOnly, folders, searchEverywhere, setSearchEverywhere,
    selecting, toggleSelectionMode, selected, setSelected, toggle, mayMove, moving, move, selectionCount: pickable.length,
    results, pickable, excluded: selected.size - inResults.length,
  };
}

export function MediaFolderBar({ model, clearSearch, selectionBusy, today }: {
  model: ReturnType<typeof useMediaFolders>; clearSearch: () => void; selectionBusy?: boolean;
  today?: { path: string; id: string | null; activate: () => void };
}) {
  const [dialog, setDialog] = useState(false);
  const [destination, setDestination] = useState('');
  const [folderToMove, setFolderToMove] = useState<MediaFolder | null>(null);
  const [folderDestination, setFolderDestination] = useState('');
  const open = (id: string | null) => { model.open(id); clearSearch(); };
  const openMoveFolder = (target: MediaFolder) => {
    setFolderToMove(target);
    setFolderDestination(target.parentId || '');
  };
  const folderDestinations = folderToMove ? model.validFolderDestinations(folderToMove) : [];

  return (
    <section aria-label="مجلدات الوسائط" className="space-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-slate-200 pb-2">
        <MediaFolderPath model={model} clearSearch={clearSearch} />
        <div className="flex flex-wrap items-center gap-1.5">
          {today && (today.id || model.canFileByDate) && (
            <button type="button" className={button} onClick={today.activate}
              title={today.path} disabled={selectionBusy || model.moving || model.movingFolder}>
              <CalendarDays className="size-4" aria-hidden="true" />
              {today.id ? 'مجلد اليوم' : 'رفع إلى مجلد اليوم'}
            </button>
          )}
          {model.folder && model.mayChangeFolder(model.folder) && (
            <>
              <button type="button" className={iconButton} title="إعادة تسمية" aria-label="إعادة تسمية" onClick={() => void model.rename(model.folder!)}>
                <Pencil className="size-4" aria-hidden="true" />
              </button>
              <button type="button" className={iconButton} title="نقل المجلد" aria-label="نقل المجلد" onClick={() => openMoveFolder(model.folder!)}>
                <FolderInput className="size-4" aria-hidden="true" />
              </button>
              <button type="button" className={iconButton + ' text-rose-700'} title="حذف المجلد" aria-label="حذف المجلد" onClick={() => void model.removeFolder(model.folder!)}>
                <Trash2 className="size-4" aria-hidden="true" />
              </button>
            </>
          )}
          {model.canFileByDate && <button type="button" className={button} onClick={() => void model.create()}><FolderPlus className="size-4" aria-hidden="true" />مجلد جديد</button>}
          <button type="button" aria-pressed={model.selecting} className={button} disabled={selectionBusy} onClick={model.toggleSelectionMode}><ListChecks className="size-4" aria-hidden="true" />{model.selecting ? 'إنهاء التحديد' : 'تحديد الملفات'}</button>
        </div>
      </div>
      {!!model.visible.length && <ul className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,21rem),1fr))]" aria-label="المجلدات">
        {model.visible.map(folder => {
          const canEdit = model.mayChangeFolder(folder);
          const media = model.directMedia.get(folder.id);
          const pinned = model.pins.includes(folder.id);
          return (
            <li key={folder.id} className="flex min-w-0 flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-white p-1">
              <button type="button" aria-label={model.label(folder)} {...folderDropHandlers(model, folder.id)} onClick={() => open(folder.id)} className="flex min-h-11 min-w-0 flex-[1_1_10rem] items-center gap-2 rounded-md px-2 py-1 text-start text-sm font-semibold text-slate-800 hover:bg-slate-50">
                {media?.sample ? <span className="relative flex h-8 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100" aria-hidden="true">
                  <MediaThumbnail asset={media.sample} className="size-full object-cover" icon={<Folder className="size-4 text-amber-700" />} />
                  <Folder className="absolute bottom-0 end-0 size-4 fill-amber-300 text-amber-900" />
                </span> : <Folder className="size-5 shrink-0 text-amber-700" aria-hidden="true" />}
                <span className="min-w-0 [overflow-wrap:anywhere]">{model.label(folder)}<span className="block text-xs font-normal text-slate-600">{media?.count ?? 0} ملف · {model.children.get(folder.id)?.length ?? 0} مجلد فرعي</span></span>
              </button>
              <div role="group" aria-label={`إجراءات المجلد ${folder.name}`} className="ms-auto flex shrink-0 items-center gap-0.5">
                <button type="button" aria-label={'تفضيل المجلد ' + folder.name} aria-pressed={pinned} title={pinned ? 'إزالة من المفضلة' : 'إضافة إلى المفضلة'}
                  className={iconButton} onClick={() => model.togglePin(folder.id)}>
                  <Star className={'size-4 ' + (pinned ? 'fill-amber-300 text-amber-800' : '')} aria-hidden="true" />
                </button>
                {canEdit && <>
                  <button
                    type="button"
                    aria-label={`إعادة تسمية ${folder.name}`}
                    title="إعادة تسمية"
                    onClick={() => void model.rename(folder)}
                    className={iconButton}
                  >
                    <Pencil className="size-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={`نقل ${folder.name}`}
                    title="نقل المجلد"
                    onClick={() => openMoveFolder(folder)}
                    className={iconButton}
                  >
                    <FolderInput className="size-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={`حذف ${folder.name}`}
                    title="حذف المجلد"
                    onClick={() => void model.removeFolder(folder)}
                    className={iconButton + ' text-rose-700'}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </button>
                </>}
              </div>
            </li>
          );
        })}
      </ul>}
      {model.selecting && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2">
        <span role="status" className="text-sm font-semibold text-slate-800">{model.selected.size} محدد</span>
        {model.excluded > 0 && <span className="text-xs text-slate-700">خارج النتائج الحالية ({model.excluded})، لن تشملها الإجراءات.</span>}
        {model.selectionCount > 0 && <button type="button" className={button} disabled={selectionBusy} onClick={() => { setDestination(''); setDialog(true); }}><Move className="size-4" aria-hidden="true" />نقل المحدد{model.selected.size !== model.selectionCount && ' (' + model.selectionCount + ')'}</button>}
      </div>}
      <Modal isOpen={dialog} onClose={() => { if (!model.moving) setDialog(false); }} title="نقل ملفات الوسائط">
        <label className="block space-y-1 text-sm font-semibold text-slate-800">
          المجلد الوجهة
          <select value={destination} onChange={event => setDestination(event.target.value)} disabled={model.moving} className="block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3">
            <option value="">جذر المكتبة</option>
            {model.targets.map(folder => <option key={folder.id} value={folder.id}>{model.destinationName(folder.id)}</option>)}
          </select>
        </label>
        <p className="mt-3 break-words text-sm text-slate-700" aria-live="polite">{model.selectionMoveCount(destination || null)
          ? model.describeSelectionMove(destination || null)
          : 'الملفات المحددة موجودة في هذه الوجهة.'}</p>
        <button type="button" disabled={model.moving || !model.selectionMoveCount(destination || null)} className={button + ' mt-3'}
          onClick={async () => { if (await model.move(destination || null)) setDialog(false); }}>{model.moving ? 'جارٍ النقل…' : 'تأكيد النقل'}</button>
      </Modal>
      <Modal isOpen={!!folderToMove} onClose={() => { if (!model.movingFolder) setFolderToMove(null); }} title="نقل مجلد الوسائط">
        <label className="block space-y-1 text-sm font-semibold text-slate-800">
          المجلد الوجهة
          <select
            value={folderDestination}
            onChange={event => setFolderDestination(event.target.value)}
            disabled={model.movingFolder}
            className="block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3"
          >
            <option value="">جذر المكتبة</option>
            {folderDestinations.map(dest => (
              <option key={dest.id} value={dest.id}>
                {model.destinationName(dest.id)}
              </option>
            ))}
          </select>
        </label>
        {folderToMove && <p className="mt-3 break-words text-sm text-slate-700" aria-live="polite">
          نقل «{folderToMove.name}» إلى «{model.destinationName(folderDestination || null)}»؟
        </p>}
        <button
          type="button"
          disabled={model.movingFolder || !folderToMove || (folderToMove.parentId || '') === folderDestination}
          className={button + ' mt-3'}
          onClick={async () => {
            if (!folderToMove) return;
            if (await model.moveFolder(folderToMove, folderDestination || null)) {
              setFolderToMove(null);
            }
          }}
        >
          {model.movingFolder ? 'جارٍ النقل…' : 'تأكيد النقل'}
        </button>
      </Modal>
    </section>
  );
}
