import { useRef, useState, type DragEvent } from 'react';
import { Files, FolderOpen, UploadCloud } from 'lucide-react';
import type { User } from '../../types';
import { type MediaFolder } from '../../shared/mediaFolders';
import { COLLECTIONS } from '../../shared/collections';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { queueFieldFile, verifyFieldScope } from '../../services/fieldUploadQueue';
import { sharedTerminalEnabled } from '../../services/sharedTerminal';
import { listFieldUploads } from '../../services/fieldUploadStore';
import { ensureLibraryPath } from '../../services/mediaLibraryDay';
import { ACCEPTED_UPLOAD_TYPES, mediaUploadFolder } from '../../services/mediaUpload';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import { Modal } from '../common/Modal';
import { NamedMediaDestinationPicker, plannedDestinationPlace, preferredMediaDestination, useNamedMediaDestinations } from './MediaStoragePlace';
import { droppedMedia, isLibraryFileDrop, pickedMedia, type LibraryBatch } from './mediaFileDrop';

type Target = { user: User; folder?: MediaFolder; label: string; canUpload: boolean; canOrganize: boolean };
const button = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 disabled:opacity-50';
const action = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-blue-700 px-3 text-sm font-bold text-white disabled:opacity-50';

export function useLibraryDrop(target: Target) {
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ target: Target; batch: LibraryBatch; entry: string }>();
  const files = useRef<HTMLInputElement>(null);
  const directory = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const load = async (get: () => LibraryBatch | Promise<LibraryBatch>) => {
    if (busy.current || preview || !target.canUpload || sharedTerminalEnabled()) return;
    busy.current = true;
    setReading(true);
    setError('');
    try {
      const entry = dataStore.workspaceEntryScope(target.user.id);
      if (!entry) throw new Error('افتح المكتبة بحسابك عند توفر الاتصال.');
      const batch = await get();
      if (!batch.items.length && !batch.skipped.length) throw new Error('المجلد فارغ أو تعذرت قراءته. جرّب اختيار المجلد من جهازك.');
      if (entry === dataStore.workspaceEntryScope(target.user.id)) setPreview({ target, batch, entry });
    } catch (e) {
      setError(e instanceof Error && !(e instanceof DOMException) ? e.message : 'تعذرت قراءة الملفات. اخترها من جهازك مباشرة.');
    } finally { busy.current = false; setReading(false); }
  };
  const pick = (input: HTMLInputElement, folder: boolean) => {
    const selected = Array.from(input.files || []);
    input.value = '';
    if (selected.length) void load(() => pickedMedia(selected, folder));
  };
  const handlers = {
    onDragOver(event: DragEvent) {
      if (!isLibraryFileDrop(event.dataTransfer)) return;
      event.preventDefault();
      const allowed = target.canUpload && !sharedTerminalEnabled() && !busy.current && !preview;
      event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
      setDragging(allowed);
    },
    onDragLeave(event: DragEvent) {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
    },
    onDrop(event: DragEvent) {
      if (!isLibraryFileDrop(event.dataTransfer)) return;
      event.preventDefault();
      setDragging(false);
      const transfer = event.dataTransfer;
      void load(() => droppedMedia(transfer));
    },
  };
  const strip = target.canUpload && !sharedTerminalEnabled() && <>
    <div className={'flex flex-wrap items-center gap-2 rounded-xl border border-dashed p-2 ' +
      (dragging ? 'border-blue-600 bg-blue-50' : 'border-slate-300 bg-slate-50')}>
      <div className="flex min-w-0 flex-[1_1_16rem] items-center gap-2">
        <UploadCloud className="size-5 shrink-0 text-blue-700" aria-hidden="true" />
        <div className="min-w-0 text-sm font-medium text-slate-700 [overflow-wrap:anywhere]">
          <span role="status">{reading ? 'جارٍ فحص الملفات…' : 'اسحب ملفات أو مجلدات إلى ' + target.label}</span>
          <span id="library-batch-formats" className="block text-xs">صور وفيديو وصوت، ووثائق PDF فقط</span>
        </div>
      </div>
      <input hidden type="file" multiple ref={files} aria-label="ملفات المكتبة للرفع" accept={ACCEPTED_UPLOAD_TYPES.join(',')}
        onChange={event => pick(event.currentTarget, false)} />
      <button className={button} type="button" aria-describedby="library-batch-formats" disabled={reading} onClick={() => files.current?.click()}><Files size={16} aria-hidden />اختيار ملفات</button>
      {target.canOrganize && 'webkitdirectory' in HTMLInputElement.prototype && <>
        <input hidden type="file" multiple ref={el => { directory.current = el; if (el) el.webkitdirectory = true; }}
          aria-label="مجلد المكتبة للرفع" onChange={event => pick(event.currentTarget, true)} />
        <button className={button} type="button" aria-describedby="library-batch-formats" disabled={reading} onClick={() => directory.current?.click()}><FolderOpen size={16} aria-hidden />اختيار مجلد</button>
      </>}
    </div>
    {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
    {preview && preview.target.user.id === target.user.id && preview.target.user.stationId === target.user.stationId &&
      <BatchPreview {...preview} onClose={() => setPreview(undefined)} />}
  </>;
  return { handlers, strip };
}

function BatchPreview({ target, batch, entry, onClose }: { target: Target; batch: LibraryBatch; entry: string; onClose: () => void }) {
  const { user, folder, label } = target;
  const destinations = useNamedMediaDestinations();
  const choices = destinations?.choices ?? [];
  const [choice, setChoice] = useState<{ id?: string; folder: string }>({ folder: '' });
  const id = choice.id ?? preferredMediaDestination(choices)?.id ?? '';
  const selected = choices.find(option => option.id === id);
  const storagePath = mediaUploadFolder(choice.folder.trim());
  const [progress, setProgress] = useState<number>();
  const [failures, setFailures] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const sending = useRef(false);
  const saving = progress !== undefined && !done;
  const paths = new Set(batch.items.map(item => item.path.slice(0, item.path.lastIndexOf('/') + 1)).filter(Boolean));
  const blocked = folder?.stationId && folder.stationId !== user.stationId ? 'اختر مجلدًا في محطتك قبل الرفع.'
    : !target.canOrganize && (paths.size || folder) ? 'لا تملك صلاحية إنشاء مجلدات. اختر ملفات منفردة في جذر المكتبة.'
      : id && (!selected || storagePath === undefined) ? 'راجع وجهة الحفظ ومسارها.' : '';
  const enqueue = async () => {
    if (!destinations || blocked || sending.current || done) return;
    sending.current = true;
    setProgress(0);
    const errors: string[] = [];
    const current = () => {
      const actor = apiService.getCurrentUser();
      if (entry !== dataStore.workspaceEntryScope(user.id) || actor.id !== user.id ||
          (actor.stationId ?? null) !== (user.stationId ?? null) || !RbacService.hasPermission(actor, 'media.upload')) {
        throw new Error('تغير الحساب أو صلاحياته. افتح المكتبة من جديد.');
      }
      if (folder && !dataStore.get<MediaFolder[]>(COLLECTIONS.mediaFolders.storageKey, []).some(row =>
        row.id === folder.id && !row.deletedAt && row.stationId === folder.stationId)) throw new Error('لم يعد مجلد الحفظ متاحًا.');
      return actor;
    };
    const send = async () => {
      const scope = await verifyFieldScope(user.id);
      if (scope.dbId !== dataStore.workspaceDatabase(user.id) || scope.stationId !== (user.stationId ?? null)) {
        throw new Error('تغيرت محطة الرفع أو قاعدة البيانات. افتح المكتبة من جديد.');
      }
      const pending = await listFieldUploads(scope);
      const saved = new Map<string, string>();
      for (const [index, item] of batch.items.entries()) {
        current();
        const { file, path } = item;
        const directory = path.slice(0, Math.max(0, path.lastIndexOf('/')));
        let folderId = folder?.id ?? null;
        if (directory) {
          folderId = saved.get(directory) || await ensureLibraryPath(directory, folderId, user, current);
          saved.set(directory, folderId);
        }
        current();
        if (pending.some(row => row.state !== 'cancelled' && row.name === file.name && row.size === file.size &&
          (row.folderId ?? null) === folderId && row.destination?.id === selected?.id &&
          (row.destination?.folder || '') === (storagePath || ''))) {
          errors.push(path + ' · يوجد ملف بنفس الاسم والحجم في قائمة الرفع.');
        } else {
          try {
            await queueFieldFile(scope, file, { folderId,
              destination: selected ? { id: selected.id, binding: selected.binding, folder: storagePath ?? '' } : undefined,
              plannedStorage: selected ? plannedDestinationPlace(selected, storagePath ?? '') : destinations.primary });
          } catch (e) { errors.push(path + ' · ' + (e instanceof Error ? e.message : 'راجع قائمة الرفع.')); }
        }
        setProgress(index + 1);
      }
    };
    try {
      if (navigator.locks) await navigator.locks.request('madar-media-batch-' + user.id, send);
      else await send();
    } catch (e) {
      errors.push(e instanceof Error ? e.message : 'تعذر إكمال قائمة الرفع.');
    } finally {
      setDone(true);
      setFailures(errors);
      sending.current = false;
    }
  };
  return <Modal isOpen title="رفع ملفات ومجلدات" subtitle={'مجلد المكتبة · ' + label} onClose={() => { if (!sending.current) onClose(); }}>
    <div className="grid min-w-0 gap-3 text-sm text-slate-800">
      {!done && <NamedMediaDestinationPicker choices={choices} primary={destinations?.primary} id={id} folder={choice.folder}
        onChange={(id, folder) => setChoice({ id, folder })} disabled={saving} loading={!destinations} failed={destinations?.failed} />}
      {!!paths.size && <p>ستُحفظ بنية المجلدات داخل المكتبة. تتبع النسخ المخزّنة تنظيم وجهة الحفظ المختارة. لا تُنسخ المجلدات الفارغة.</p>}
      <details><summary className="cursor-pointer font-semibold">{batch.items.length} ملف صالح · {batch.skipped.length} مستبعد</summary>
        <ul className="max-h-44 overflow-auto pt-1 [overflow-wrap:anywhere]">{batch.items.map(item =>
          <li key={item.path}><bdi>{item.path}</bdi></li>)}</ul>
      </details>
      {!!batch.skipped.length && <ul className="max-h-24 overflow-auto text-amber-800 [overflow-wrap:anywhere]">{batch.skipped.map((item, i) =>
        <li key={i}><bdi>{item.name}</bdi> · {item.reason}</li>)}</ul>}
      {saving && <p role="status">جارٍ تجهيز الملفات على جهازك · {progress} من {batch.items.length}</p>}
      {done && <p role="status">{failures.length ? 'لم تكتمل إضافة جميع الملفات. راجع القائمة قبل إعادة المحاولة.' : 'أضيفت الملفات إلى قائمة الرفع. تابع حالة كل ملف حتى تأكيد الحفظ.'}</p>}
      {blocked && <p role="alert">{blocked}</p>}
      {!!failures.length && <ul role="alert" className="max-h-32 overflow-auto text-rose-800 [overflow-wrap:anywhere]">{failures.map((message, i) => <li key={i}>{message}</li>)}</ul>}
      <div className="flex flex-wrap gap-2">
        {done ? <button type="button" className={action} onClick={() => { onClose(); navigateTo.emit('/media/field-uploads'); }}>متابعة الرفع</button> :
          <button type="button" className={action} disabled={saving || !!blocked || !destinations || !batch.items.length} onClick={() => void enqueue()}>إضافة إلى قائمة الرفع ({batch.items.length})</button>}
        <button className={button} type="button" disabled={saving} onClick={onClose}>{done ? 'إغلاق' : 'إلغاء'}</button>
      </div>
    </div>
  </Modal>;
}
