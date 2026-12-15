import { useEffect, useRef, useState, type DragEvent } from 'react';
import { ArrowUp, CalendarDays, ChevronLeft, Folder, FolderInput, FolderPlus, ListChecks, Move, Pencil, Trash2 } from 'lucide-react';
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
import { mayChangeMediaFolder, mediaFolderNameError, type MediaFolder } from '../../shared/mediaFolders';
import { matchesQuery } from '../../shared/search';
import { stationGroupsOf, stationScope, stationsOf } from '../../shared/stations';
import type { MediaAsset, User } from '../../types';
import { Modal } from '../common/Modal';

import { MEDIA_DRAG_TYPE, resolveMediaDrop } from './mediaFolderDrop';

const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const iconButton = 'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-slate-700 hover:bg-slate-100 disabled:opacity-50';

export function useMediaFolders(user: User, media: MediaAsset[], canUpload: boolean, query: string) {
  useLiveData(['mediaFolders']);
  const records = dataStore.get<MediaFolder[]>(COLLECTIONS.mediaFolders.storageKey, []);
  const folders = records.filter(folder => !folder.deletedAt).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const [folderId, setFolderId] = useState<string | null>(null);
  const [searchEverywhere, setSearchEverywhere] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState(false);
  const [movingFolder, setMovingFolder] = useState(false);
  const pendingDrop = useRef(false);
  const ownStations = new Map(apiService.getUsers().map(person => [person.id, person.stationId]));
  const isManager = RbacService.hasPermission(user, 'media.delete');
  const assignedOnly = assignedWorkOnly((permission) => RbacService.hasPermission(user, permission));
  const settings = apiService.getSettings();
  const scope = stationScope(stationsOf(settings), user, stationGroupsOf(settings));
  const mayChangeFolder = (target: MediaFolder) =>
    !assignedOnly && mayChangeMediaFolder(target, user.id, scope, canUpload, isManager);
  const mayMove = (asset: MediaAsset) => canUpload && !asset.privateMessageMedia &&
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
  const destinationName = (id: string | null) => path(id).map(row => row.name).join(' / ') || 'جذر المكتبة';
  const open = (id: string | null) => {
    setFolderId(id);
    setSearchEverywhere(false);
    setSelected(new Set());
  };
  useEffect(() => {
    if (folderId && !folder && records.length) {
      setFolderId(null);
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
    const hasMedia = media.some(asset => asset.folderId === target.id);
    if (hasSubfolders || hasMedia) {
      notify({ type: 'error', message: 'انقل وسائط المجلد ومجلداته الفرعية قبل حذفه' });
      return false;
    }
    const confirmed = await confirmDialog({
      title: 'حذف المجلد',
      message: `حذف المجلد الفارغ «${target.name}»؟`,
      confirmLabel: 'حذف',
      danger: true,
    });
    if (!confirmed) return false;
    const latest = dataStore.get<MediaFolder[]>(COLLECTIONS.mediaFolders.storageKey, []);
    dataStore.set(
      COLLECTIONS.mediaFolders.storageKey,
      latest.filter(row => row.id !== target.id),
    );
    const ok = await confirmSaved('mediaFolders', target.id, 'حُذف المجلد');
    if (ok && folderId === target.id) {
      open(target.parentId ?? null);
    }
    return ok;
  };

  const pickable = media.filter(asset => selected.has(asset.id) && mayMove(asset));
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
      setSelected(new Set(results.filter(result => !result.ok).map(result => result.id)));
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
    const assets = resolveMediaDrop(payload, media, mayMove, asset => acceptsDestination(asset, targetId));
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

  const recursive = searchEverywhere && !!query.trim();
  const visible = folders.filter(row => (recursive || (row.parentId || null) === (folder?.id ?? null)) &&
    (!query.trim() || matchesQuery(query, row.name)));
  return {
    counts: (id: string) => ({ media: media.filter(asset => asset.folderId === id).length, folders: folders.filter(row => row.parentId === id).length }),
    drop, destinationName, describeSelectionMove: (targetId: string | null) => describeMove(pickable, targetId),
    selectionMoveCount: (targetId: string | null) => movingAssets(pickable, targetId).length,
    folder, path, visible, targets, open, create, rename, removeFolder, mayChangeFolder, validFolderDestinations, moveFolder, movingFolder,
    canUpload, canFileByDate: canUpload && !assignedOnly, folders, searchEverywhere, setSearchEverywhere,
    selecting, toggleSelectionMode, selected, setSelected, toggle, mayMove, moving, move, selectionCount: pickable.length,
    accepts: (asset: MediaAsset) => recursive || ((asset.folderId && byId.has(asset.folderId) ? asset.folderId : null) === (folder?.id ?? null)),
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
  const breadcrumbs = model.path(model.folder?.id);
  const open = (id: string | null) => { model.open(id); clearSearch(); };
  const openMoveFolder = (target: MediaFolder) => {
    setFolderToMove(target);
    setFolderDestination(target.parentId || '');
  };
  const dropHandlers = (id: string | null) => ({
    onDragOver: (event: DragEvent) => { if (event.dataTransfer.types.includes(MEDIA_DRAG_TYPE)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } },
    onDrop: (event: DragEvent) => { if (!event.dataTransfer.types.includes(MEDIA_DRAG_TYPE)) return; event.preventDefault(); void model.drop(event.dataTransfer.getData(MEDIA_DRAG_TYPE), id); },
  });
  const folderDestinations = folderToMove ? model.validFolderDestinations(folderToMove) : [];

  return (
    <section aria-label="مجلدات الوسائط" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {model.folder && (
            <button
              type="button"
              onClick={() => open(model.folder?.parentId ?? null)}
              className={button}
            >
              <ArrowUp className="size-4" aria-hidden="true" />
              المجلد الأعلى
            </button>
          )}
          <nav aria-label="مسار المجلد" className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
            <button type="button" {...dropHandlers(null)} onClick={() => open(null)} aria-current={!breadcrumbs.length ? 'page' : undefined} className="min-h-11 rounded-lg px-2 font-bold text-blue-800 hover:bg-blue-50">المكتبة</button>
            {breadcrumbs.map((folder, index) => (
              <span key={folder.id} className="inline-flex min-w-0 items-center gap-1">
                <ChevronLeft className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
                <button type="button" {...dropHandlers(folder.id)} onClick={() => open(folder.id)} aria-current={index === breadcrumbs.length - 1 ? 'page' : undefined}
                  className="min-h-11 min-w-0 rounded-lg px-2 text-start font-semibold text-slate-800 [overflow-wrap:anywhere] hover:bg-slate-100">{folder.name}</button>
              </span>
            ))}
          </nav>
        </div>
        <div className="flex flex-wrap gap-2">
          {today && (today.id || model.canFileByDate) && (
            <button type="button" className={button} onClick={today.activate}
              title={today.path} disabled={selectionBusy || model.moving || model.movingFolder}>
              <CalendarDays className="size-4" aria-hidden="true" />
              {today.id ? 'مجلد اليوم' : 'رفع إلى مجلد اليوم'}
            </button>
          )}
          {model.folder && model.mayChangeFolder(model.folder) && (
            <>
              <button type="button" className={button} onClick={() => void model.rename(model.folder!)}>
                <Pencil className="size-4" aria-hidden="true" />
                إعادة تسمية
              </button>
              <button type="button" className={button} onClick={() => openMoveFolder(model.folder!)}>
                <FolderInput className="size-4" aria-hidden="true" />
                نقل المجلد
              </button>
              <button type="button" className={button + ' text-rose-700'} onClick={() => void model.removeFolder(model.folder!)}>
                <Trash2 className="size-4" aria-hidden="true" />
                حذف المجلد
              </button>
            </>
          )}
          {model.canUpload && (
            <>
              <button type="button" className={button} onClick={() => void model.create()}><FolderPlus className="size-4" aria-hidden="true" />مجلد جديد</button>
              <button type="button" aria-pressed={model.selecting} className={button} disabled={selectionBusy} onClick={model.toggleSelectionMode}><ListChecks className="size-4" aria-hidden="true" />{model.selecting ? 'إنهاء التحديد' : 'تحديد الملفات'}</button>
            </>
          )}
        </div>
      </div>
      {!!model.visible.length && <ul className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,19rem),1fr))]" aria-label="المجلدات">
        {model.visible.map(folder => {
          const canEdit = model.mayChangeFolder(folder);
          return (
            <li key={folder.id} className="flex min-w-0 flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-white p-1">
              <button type="button" aria-label={folder.name} {...dropHandlers(folder.id)} onClick={() => open(folder.id)} className="flex min-h-11 min-w-0 flex-[1_1_10rem] items-center gap-2 rounded-md px-2 py-1 text-start text-sm font-semibold text-slate-800 hover:bg-slate-50">
                <Folder className="size-4 shrink-0 text-amber-700" aria-hidden="true" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{folder.name}<span className="block text-xs font-normal text-slate-500">{model.counts(folder.id).media} ملف · {model.counts(folder.id).folders} مجلد فرعي</span></span>
              </button>
              {canEdit && (
                <div role="group" aria-label={`إجراءات المجلد ${folder.name}`} className="ms-auto flex shrink-0 items-center gap-0.5">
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
                </div>
              )}
            </li>
          );
        })}
      </ul>}
      {model.selecting && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2">
        <span role="status" className="text-sm font-semibold text-slate-800">{model.selectionCount} محدد</span>
        <button type="button" className={button} disabled={!model.selectionCount || selectionBusy} onClick={() => { setDestination(''); setDialog(true); }}><Move className="size-4" aria-hidden="true" />نقل المحدد</button>
      </div>}
      <Modal isOpen={dialog} onClose={() => { if (!model.moving) setDialog(false); }} title="نقل ملفات الوسائط">
        <label className="block space-y-1 text-sm font-semibold text-slate-800">
          المجلد الوجهة
          <select value={destination} onChange={event => setDestination(event.target.value)} disabled={model.moving} className="block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3">
            <option value="">جذر المكتبة</option>
            {model.targets.map(folder => <option key={folder.id} value={folder.id}>{model.path(folder.id).map(row => row.name).join(' / ')}</option>)}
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
                {model.path(dest.id).map(row => row.name).join(' / ')}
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
