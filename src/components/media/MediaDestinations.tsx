import { UserNameSelect } from '../common/UserNameSelect';
import { createDepartmentLabeler } from '../../services/departmentLabels';
import { useEffect, useRef, useState } from 'react';
import { appLocale, formatReadingTime } from '../../shared/dateFormat';
import { Bell, Copy, File, Download, FolderInput, FolderOpen, FolderOutput, History, Folder, FolderPlus, Pencil, RefreshCw, Trash2, UploadCloud } from 'lucide-react';
import { useUiStyle } from '../../hooks/useUiStyle';
import { Modal } from '../common/Modal';
import { apiFetch } from '../../services/http';
import { ACCEPTED_UPLOAD_TYPES, canCorrectUploadFolder, discardMediaUpload, uploadDestinationFile, type UploadedFile } from '../../services/mediaUpload';
import { matchesQuery } from '../../shared/search';
import { confirmDialog, promptDialog } from '../../services/dialogs';
import { apiService } from '../../services/api';
import { departmentsOf } from '../../shared/departments';
import { ALL_STORAGE_STATIONS, storageDestinationServesStation, usesDatedDestinationFolder, type NamedMediaDestination, type StorageDestinationScope } from '../../shared/storage';
import { findUserRole } from '../../shared/rbac';
import { RbacService } from '../../services/rbacService';
import { stationsOf, stationGroupsOf, stationScope } from '../../shared/stations';
import { DropboxRootHint, plannedDestinationPlace, StoragePlaceLine } from './MediaStoragePlace';

interface Destination extends StorageDestinationScope, NamedMediaDestination { canTrashFolders?: boolean; canRepairRoot?: boolean; canCheckWrite?: boolean }
interface WriteCheck { space: 'team' | 'member' | 'account'; planned: string; checked: string; write: 'scope' | 'folder' }
interface Entry { name: string; folder: boolean; size: number; modifiedAt: string; ambiguous?: boolean; readOnly?: boolean }
interface Recipient { type: 'user' | 'department'; id: string }
const kinds = { video: 'الفيديو', audio: 'الصوت', image: 'الصور', document: 'الوثائق' };
type FileKind = keyof typeof kinds;
interface Listing { entries: Entry[]; watches: { path: string; recipient?: Recipient; kind?: FileKind; keywords?: string[]; includeUpdates?: boolean; catalog?: boolean }[] }
const endpoint = '/api/v1/storage/destinations';
import { STORAGE_DESTINATION_PROVIDERS as providers } from '../../shared/storage';
const button = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md border border-slate-300 px-2.5 text-sm hover:bg-slate-100 disabled:opacity-50';
const input = 'min-h-11 min-w-0 rounded-md border border-slate-300 bg-white px-2.5 text-sm';
const pageLength = 20;
interface Activity { id: string; employee: string; action: string; file: string; at: string }
const actions: Record<string, string> = {
  STORAGE_FILE_UPLOAD: 'رفع ملف', STORAGE_FILE_DOWNLOAD: 'تنزيل ملف', STORAGE_FILE_IMPORT: 'إضافة إلى المكتبة',
  STORAGE_FILE_RENAMED: 'إعادة تسمية ملف', STORAGE_FILE_MOVED: 'نقل ملف', STORAGE_FILE_DELETED: 'حذف ملف',
  STORAGE_FILE_DISCOVERED: 'رصد ملف جديد', STORAGE_ENTRY_COPIED: 'نسخ عنصر',
  STORAGE_FOLDER_MOVED: 'نقل مجلد', STORAGE_FOLDER_RENAMED: 'إعادة تسمية مجلد',
  STORAGE_FOLDER_CREATED: 'إنشاء مجلد', STORAGE_FOLDER_REMOVED: 'حذف مجلد',
};
const query = (folder: string) => new URLSearchParams({ folder }).toString();
const explain = (error: unknown) => error instanceof Error ? error.message : 'تعذر إتمام الإجراء';

export function MediaDestinations({ onClose, onConfigure, canManage, isAdmin, userId, onImport, initial, inline = false }: { onClose: () => void; onConfigure?: () => void; canManage: boolean; isAdmin: boolean; userId: string; inline?: boolean; initial?: { id: string; folder: string }; onImport?: (file: UploadedFile, provider: Destination['provider']) => void }) {
  const { isClassic } = useUiStyle();
  const [destinations, setDestinations] = useState<Destination[]>();
  const [id, setId] = useState('');
  const [folder, setFolder] = useState('');
  const [result, setResult] = useState<Listing>();
  const [search, setSearch] = useState('');
  const [entryType, setEntryType] = useState('all');
  const [sort, setSort] = useState('name');
  const [page, setPage] = useState(0);
  const [revision, reload] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [move, setMove] = useState<{ folder: string; name: string; isFolder: boolean; action: 'move' | 'copy' }>();
  const [file, setFile] = useState<File>();
  const [canRelocate, setCanRelocate] = useState(false);
  const [organizeByDate, setOrganizeByDate] = useState(false);
  const folderLocked = busy || (!!file && !canRelocate);
  const [percent, setPercent] = useState(0);
  const [activity, setActivity] = useState<Activity[]>();
  const [activitySearch, setActivitySearch] = useState('');
  const [recipientType, setRecipientType] = useState<Recipient['type'] | ''>('');
  const [recipientId, setRecipientId] = useState('');
  const [fileKind, setFileKind] = useState<FileKind | ''>('');
  const upload = useRef<AbortController | null>(null);
  const destination = destinations?.find(d => d.id === id);
  const [watchWords, setWatchWords] = useState('');
  const [catalog, setCatalog] = useState(false);
  const [includeUpdates, setIncludeUpdates] = useState(false);
  const watch = result?.watches.find(w => w.path === folder);
  const path = endpoint + '/' + encodeURIComponent(id);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch<{ data: Destination[] }>(endpoint, { signal: controller.signal }).then(({ data }) => {
      setDestinations(data);
      const requested = data.find(d => d.id === initial?.id);
      setId(requested?.id ?? data[0]?.id ?? '');
      if (requested && initial) setFolder(initial.folder);
    }).catch(error => { if (!controller.signal.aborted) setError(explain(error)); });
    return () => controller.abort();
  }, [initial]);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setResult(undefined);
    setError('');
    apiFetch<{ data: Listing }>(path + '?' + query(folder), { signal: controller.signal }).then(({ data }) => {
      setResult(data);
      const rule = data.watches.find(w => w.path === folder);
      setWatchWords(rule?.keywords?.join('، ') || '');
      setCatalog(!!rule?.catalog);
      setIncludeUpdates(!!rule?.includeUpdates);
      setRecipientType(rule?.recipient?.type ?? '');
      setRecipientId(rule?.recipient?.id ?? '');
      setFileKind(rule?.kind ?? '');
    }).catch(error => { if (!controller.signal.aborted) setError(explain(error)); });
    return () => controller.abort();
  }, [id, folder, path, revision]);

  useEffect(() => () => upload.current?.abort(), []);

  const refresh = () => reload(n => n + 1);
  const checkWrite = async () => {
    setBusy(true);
    setError('');
    setNotice('جارٍ فحص مسار الرفع في Dropbox…');
    try {
      const { data } = await apiFetch<{ data: WriteCheck }>(path + '/check-write', { method: 'POST', json: { folder, organizeByDate } });
      const space = { team: 'مساحة الفريق', member: 'مساحة العضو', account: 'مساحة الحساب' }[data.space];
      const access = data.write === 'scope' ? 'إذن التطبيق متاح. لم تُثبت إمكانية إنشاء مجلد في الجذر.'
        : 'إذن التطبيق متاح ولم يظهر قيد القراءة فقط في ' + data.checked + '.';
      setNotice(`${space} · مسار الرفع المتوقع ${data.planned} · ${access} لم يُرفع ملف أو يُنشأ مجلد.`);
    } catch (error) { setNotice(''); setError(explain(error)); }
    finally { setBusy(false); }
  };
  const changeFolder = (value: string) => {
    if (file && canRelocate && value !== folder) {
      // The old cursor is bound to the rejected folder. Keep the local file,
      // but never start a transfer to another path without a new button press.
      void discardMediaUpload(file);
      setPercent(0);
    }
    setOrganizeByDate(false);
    setFolder(value); setPage(0); setSearch(''); setNotice('');
  };
  const command = async (target: string, method: 'POST' | 'PUT', json: object, success: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiFetch(path + target, { method, json });
      setNotice(success);
      refresh();
      if ('operation' in json && typeof json.operation === 'string' && /^(move|copy)-/.test(json.operation)) setMove(undefined);
    } catch (error) { setError(explain(error)); }
    finally { setBusy(false); }
  };
  async function sendFile() {
    if (!file || !destination?.writable || !result || upload.current) return;
    const controller = new AbortController();
    upload.current = controller;
    setCanRelocate(false);
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const uploaded = await uploadDestinationFile(file, { id, folder, binding: destination.binding, ...(organizeByDate && { organizeByDate: true }) }, userId, controller.signal, setPercent, 'catalog');
      setFile(undefined);
      setNotice(uploaded.storageLocation?.path ? 'أُضيف الملف إلى مكتبة الوسائط وحُفظ في · ' + uploaded.storageLocation.path : 'أُضيف الملف إلى مكتبة الوسائط.');
      refresh();
    } catch (error) {
      if (canCorrectUploadFolder(error)) setCanRelocate(true);
      setError(controller.signal.aborted ? 'توقف الرفع. استأنفه من آخر جزء أكّده الخادم.' : explain(error));
    } finally { upload.current = null; setBusy(false); }
  }

  const visible = (result?.entries || []).filter(entry => matchesQuery(search, entry.name) &&
    (entryType === 'all' || entry.folder === (entryType === 'folder')))
    .sort((a, b) => Number(b.folder) - Number(a.folder) ||
      (sort === 'newest' ? b.modifiedAt.localeCompare(a.modifiedAt) : sort === 'size' ? b.size - a.size : 0) ||
      a.name.localeCompare(b.name, 'ar', { numeric: true }));
  const lastPage = Math.max(0, Math.ceil(visible.length / pageLength) - 1);
  const currentPage = Math.min(page, lastPage);
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const roles = RbacService.getRoleDefinitions();
  const users = isAdmin && recipientType === 'user' && destination ? apiService.getUsers().filter(user => {
    if (user.isActive === false || user.deletedAt) return false;
    const role = findUserRole(user, roles)?.id;
    const base = roles.find(item => item.isSystemRole && item.roleCode === user.role)?.id;
    if (destination.excludedRoleIds?.some(id => id === role || id === base)) return false;
    const scope = stationScope(stations, user, stationGroupsOf(settings));
    if (destination.stationId === ALL_STORAGE_STATIONS && user.stationId) {
      return scope.has(user.stationId) && storageDestinationServesStation(destination, user.stationId);
    }
    return [...scope].some(id => storageDestinationServesStation(destination, id));
  }) : [];
  const labelDepartment = createDepartmentLabeler();
  const departments = isAdmin && recipientType === 'department' && destination ? departmentsOf(settings)
    .filter(item => !item.archived && (!item.stationIds?.length || item.stationIds.some(id => storageDestinationServesStation(destination, id)))) : [];

  const explorer = <div className="min-w-0 space-y-3">
      {error && <div className="space-y-2">
        <p role="alert" className="rounded-md bg-red-50 p-2.5 text-sm text-red-800">{error}</p>
        {!folder && !result && isAdmin && destination?.writable && destination.canRepairRoot &&
          <button type="button" className={button} disabled={busy} onClick={async () => {
            if (await confirmDialog({ title: 'إعادة إنشاء مجلد الوجهة', message: 'ينشئ مدار المسار الناقص داخل مجلد حساب Drive الحالي.', confirmLabel: 'إعادة الإنشاء' })) {
              void command('/repair-root', 'POST', {}, 'مجلد الوجهة جاهز.');
            }
          }}>إعادة إنشاء مجلد الوجهة</button>}
      </div>}
      {notice && <p role="status" className="text-sm font-medium text-slate-700">{notice}</p>}
      {!destinations && !error && <p role="status" className="text-sm">جارٍ قراءة الوجهات…</p>}
      {destinations?.length === 0 && (
        isClassic ? (
          <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            <p role="status">لا توجد وجهات تخزين مشتركة متاحة لمحطتك.</p>
            {onConfigure ? <button type="button" className={button} onClick={onConfigure}>إعداد حسابات التخزين والوجهات</button>
              : <p>يمكن لمدير النظام إتاحة مجلد تخزين لمحطتك.</p>}
          </div>
        ) : (
          <div className="py-10 px-4 text-center space-y-3">
            <div className="size-14 rounded-2xl bg-blue-50 text-blue-700 border border-blue-100 grid place-items-center mx-auto" aria-hidden="true">
              <FolderOpen className="w-6 h-6" />
            </div>
            <p role="status" className="text-base font-bold text-slate-900 text-balance">لا توجد وجهات تخزين مشتركة متاحة لمحطتك.</p>
            {onConfigure ? (
              <button type="button" className="inline-flex min-h-11 sm:min-h-10 items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 px-4 text-xs font-bold text-white shadow-2xs transition-colors" onClick={onConfigure}>
                إعداد حسابات التخزين والوجهات
              </button>
            ) : (
              <p className="text-xs text-slate-600 max-w-md mx-auto">يمكن لمدير النظام إتاحة مجلد تخزين لمحطتك.</p>
            )}
          </div>
        )
      )}
      {destination && <>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-0 flex-1 gap-1 text-sm font-medium">وجهة التخزين
            <select className={input} value={id} disabled={busy || !!file || !!move} onChange={event => { setId(event.target.value); setActivity(undefined); setActivitySearch(''); changeFolder(''); }}>
              {destinations?.map(d => <option key={d.id} value={d.id}>{d.label} · {providers[d.provider]}</option>)}
            </select>
          </label>
          <button type="button" className={button} disabled={busy} onClick={refresh} title="تحديث المجلد" aria-label="تحديث المجلد"><RefreshCw size={16} aria-hidden /></button>
        </div>
        <p className="text-sm text-slate-700"><StoragePlaceLine place={plannedDestinationPlace({ ...destination, uploadBase: undefined }, folder)} /></p>
        {destination.writable && <DropboxRootHint destination={destination} folder={folder} />}
        {!folder && destination.writable && destination.uploadBase &&
          <p className="text-sm text-slate-700">مجلد الرفع الافتراضي · <bdi>{destination.uploadBase}</bdi> · ثم المحطة والتاريخ</p>}
        <nav aria-label="مسار المجلد" className="flex flex-wrap items-center gap-1.5 text-sm">
          <button type="button" className={button} disabled={folderLocked || !folder} onClick={() => changeFolder('')}>المجلد الرئيسي</button>
          {folder.split('/').filter(Boolean).map((part, i, all) => <button type="button" className={button} key={i} disabled={folderLocked || i === all.length - 1} onClick={() => changeFolder(all.slice(0, i + 1).join('/'))}>{part}</button>)}
          {destination.canCheckWrite && <button type="button" className={button} disabled={busy || !result} onClick={() => void checkWrite()}>
            فحص مسار الرفع
          </button>}
        </nav>
        {destination.provider === 'dropbox' && destination.writable && folder &&
          <label className="flex min-h-11 items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={organizeByDate} disabled={busy || (!!file && percent > 0 && !canRelocate)} onChange={event => {
              if (file) void discardMediaUpload(file);
              setNotice(''); setPercent(0); setOrganizeByDate(event.target.checked);
            }} />
            تنظيم الرفع داخل هذا المجلد حسب المحطة والسنة والشهر واليوم
          </label>}
        {!destination.writable && <p className="text-sm text-slate-600">الوجهة للقراءة فقط في مدار. راجع إعداد الرفع للوجهة وصلاحية رفع الوسائط في المحطة.</p>}
        {destination.writable && !canManage && <p className="text-sm text-slate-600">يمكنك الرفع وإنشاء مجلدات. إدارة الملفات تتطلب صلاحية حذف الوسائط في مدار.</p>}
        {move && <section className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm" aria-label="اختيار المجلد المقصود">
          <span className="min-w-0 wrap-anywhere">{move.action === 'copy' ? 'نسخ' : 'نقل'} «{move.name}». اختر المجلد المقصود.</span>
          <button type="button" className={button + ' bg-white'} disabled={busy || !result || (folder === move.folder && move.action === 'move')} onClick={async () => {
            const sameFolder = folder === move.folder;
            const nextName = sameFolder ? (await promptDialog({ title: 'نسخ في المجلد نفسه', label: 'اسم النسخة' }))?.trim() : undefined;
            if (sameFolder && !nextName) return;
            const verb = move.action === 'copy' ? 'نسخ' : 'نقل';
            if (await confirmDialog({ title: verb + ' العنصر', message: verb + ' «' + move.name + '» إلى «' + (folder || 'المجلد الرئيسي') + '»؟', confirmLabel: verb })) {
              void command('/entry', 'POST', { folder: move.folder, name: move.name, operation: move.action + (move.isFolder ? '-folder' : '-file'), nextFolder: folder, nextName },
                move.action === 'copy' ? 'تم نسخ العنصر' : 'تم نقل العنصر');
            }
          }}>{move.action === 'copy' ? 'نسخ إلى هنا' : 'نقل إلى هنا'}</button>
          <button type="button" className={button + ' bg-white'} disabled={busy} onClick={() => setMove(undefined)}>إلغاء</button>
        </section>}
        {isAdmin && <button type="button" className={button} disabled={busy} onClick={async () => {
          if (activity) { setActivity(undefined); return; }
          setBusy(true);
          setError('');
          try { setActivity((await apiFetch<{ data: Activity[] }>(path + '/activity')).data); }
          catch (error) { setError(explain(error)); }
          finally { setBusy(false); }
        }}><History size={16} aria-hidden /> {activity ? 'إغلاق سجل النشاط' : 'سجل نشاط الموظفين'}</button>}
        {activity && <section aria-label="سجل نشاط الموظفين" className="space-y-2 rounded-lg border border-slate-200 p-3">
          <input className={input + ' w-full'} type="search" aria-label="ابحث بالملف أو الموظف أو الإجراء" placeholder="ابحث بالملف أو الموظف أو الإجراء" value={activitySearch} onChange={event => setActivitySearch(event.target.value)} />
          <ul className="max-h-56 divide-y divide-slate-200 overflow-y-auto text-sm">
            {activity.filter(row => matchesQuery(activitySearch, row.employee, row.file, actions[row.action])).map(row => <li className="grid gap-0.5 py-2" key={row.id}>
              <span className="font-medium">{row.employee} · {actions[row.action] ?? row.action}</span>
              <span dir="auto" className="break-all">{row.file}</span>
              <time className="text-xs text-slate-600" dateTime={row.at}><bdi>{formatReadingTime(row.at)}</bdi></time>
            </li>)}
          </ul>
          {!activity.length && <p className="text-sm">لا توجد عمليات مسجّلة لهذه الوجهة.</p>}
        </section>}
        <div className="flex flex-wrap items-center gap-2">
          <input className={input + ' flex-1'} type="search" aria-label="بحث في المجلد" placeholder="بحث في المجلد" value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
          <select className={input} aria-label="نوع العنصر" value={entryType} onChange={event => { setEntryType(event.target.value); setPage(0); }}>
            <option value="all">كل العناصر</option><option value="folder">المجلدات</option><option value="file">الملفات</option>
          </select>
          <select className={input} aria-label="ترتيب عناصر المجلد" value={sort} onChange={event => { setSort(event.target.value); setPage(0); }}>
            <option value="name">الاسم</option><option value="newest">آخر تعديل</option><option value="size">الأكبر حجمًا</option>
          </select>
          {destination.writable && <>
            <button type="button" className={button} disabled={busy || !result || !!move} onClick={async () => {
              const name = await promptDialog({ title: 'مجلد جديد', label: 'اسم المجلد', required: true, message: 'أدخل اسم المجلد للمتابعة.' });
              if (name?.trim()) void command('/entry', 'POST', { folder, operation: 'mkdir', name: name.trim() }, 'أُنشئ المجلد');
            }}><FolderPlus size={16} aria-hidden /> مجلد جديد</button>
            {!file && <label className={button + ' cursor-pointer focus-within:ring-2 focus-within:ring-blue-600'}>
              <UploadCloud size={16} aria-hidden /> اختر ملفًا للرفع
              <input type="file" className="sr-only" accept={ACCEPTED_UPLOAD_TYPES.join(',')} disabled={busy || !result}
                onChange={event => { setFile(event.target.files?.[0]); setCanRelocate(false); setPercent(0); }} />
            </label>}
          </>}
        </div>
        {file && <div className="flex flex-wrap items-center gap-2 rounded-md border border-slate-200 p-2.5 text-sm">
          <span dir="auto" className="break-all">{file.name}</span>
          {canRelocate && <span role="status">يمكنك فتح مجلد آخر هنا مع الاحتفاظ بالملف. راجع المسار ثم اضغط «ابدأ الرفع» ليبدأ من جديد.</span>}
          {(organizeByDate || usesDatedDestinationFolder(destination.provider, folder)) && <span>الحفظ في مجلد اليوم داخل وجهة المحطة · سنة / شهر / يوم</span>}
          <progress aria-label="تقدّم الرفع" value={percent} max={100} />
          <span>{percent}%</span>
          {busy && percent === 99 && <span role="status">جارٍ تأكيد الحفظ في وجهة التخزين…</span>}
          {busy ? <button type="button" className={button} disabled={percent === 99} onClick={() => upload.current?.abort()}>إيقاف مؤقت</button> :
            <><button type="button" className={button} disabled={!result || !destination.writable} onClick={() => void sendFile()}>{percent ? 'استئناف الرفع' : 'ابدأ الرفع'}</button>
              <button type="button" className={button} onClick={() => { void discardMediaUpload(file); setFile(undefined); setPercent(0); }}>إلغاء الرفع</button></>}
        </div>}
        <div className="divide-y divide-slate-200 border-y border-slate-200">
          {!result && !error && <p className="py-3 text-sm" role="status">جارٍ تحديث المجلد…</p>}
          {result && !visible.length && <p className="py-3 text-sm">{search ? 'لا توجد نتائج لهذا البحث' : 'المجلد فارغ'}</p>}
          {visible.slice(currentPage * pageLength, (currentPage + 1) * pageLength).map(entry => <div key={entry.name} className="flex min-w-0 items-center gap-2 py-1.5 text-sm">
            {entry.ambiguous ? <span dir="auto" className="min-w-0 flex-1 break-all">{entry.name} · اسم مكرر في الوجهة</span> : entry.folder
              ? <button type="button" className={button + ' min-w-0 justify-start text-start'} disabled={folderLocked} onClick={() => changeFolder([folder, entry.name].filter(Boolean).join('/'))}><Folder size={16} className="shrink-0" aria-hidden /><span dir="auto" className="break-all">{entry.name}</span></button>
              : <span dir="auto" className="flex min-w-0 flex-1 items-center gap-2 wrap-anywhere"><File size={16} aria-hidden className="shrink-0 text-slate-500" />{entry.name}</span>}
            {entry.readOnly && <span className="text-xs text-slate-600">للقراءة فقط في Dropbox</span>}
            <span className="hidden shrink-0 text-xs tabular-nums text-slate-600 lg:inline" title="حجم الملف">
              {!entry.folder && entry.size >= 0 ? new Intl.NumberFormat('ar', { maximumFractionDigits: 1 }).format(entry.size / 1_048_576) + ' م.ب' : ''}
            </span>
            {!entry.ambiguous && <div className="ms-auto flex max-w-[9rem] shrink-0 flex-wrap justify-end gap-1 sm:max-w-none">
              {!entry.folder && <a className={button} title="تنزيل" aria-label={'تنزيل ' + entry.name} href={path + '/download?' + new URLSearchParams({ folder, name: entry.name })}><Download size={16} aria-hidden /></a>}
              {!entry.folder && onImport && <button type="button" className={button} disabled={busy || !!file} title="إضافة إلى مكتبة الوسائط" aria-label={'إضافة ' + entry.name + ' إلى مكتبة الوسائط'} onClick={async () => {
                setBusy(true);
                setError('');
                setNotice('جارٍ نقل المادة إلى مكتبة الوسائط…');
                try { onImport((await apiFetch<{ data: UploadedFile }>(path + '/import', { method: 'POST', json: { folder, name: entry.name } })).data, destination.provider); }
                catch (error) { setError(explain(error)); }
                finally { setBusy(false); setNotice(''); }
              }}><FolderInput size={16} aria-hidden /></button>}
              {destination.writable && canManage && <>
                <button type="button" className={button} disabled={entry.readOnly || busy || !!file || !!move} title="إعادة تسمية" aria-label={'إعادة تسمية ' + entry.name} onClick={async () => {
                  const nextName = await promptDialog({ title: 'إعادة تسمية العنصر', label: 'الاسم الجديد', defaultValue: entry.name });
                  if (nextName?.trim() && nextName.trim() !== entry.name) void command('/entry', 'POST', { folder, operation: entry.folder ? 'rename-folder' : 'rename-file', name: entry.name, nextName: nextName.trim() }, 'تم تغيير الاسم');
                }}><Pencil size={16} aria-hidden /></button>
                <button type="button" className={button} disabled={entry.readOnly || busy || !!file || !!move} title="نقل إلى مجلد" aria-label={'نقل ' + entry.name}
                  onClick={() => setMove({ name: entry.name, folder, isFolder: entry.folder, action: 'move' })}><FolderOutput size={16} aria-hidden /></button>
                <button type="button" className={button} disabled={busy || !!file || !!move} title="نسخ إلى مجلد" aria-label={'نسخ ' + entry.name}
                  onClick={() => setMove({ name: entry.name, folder, isFolder: entry.folder, action: 'copy' })}><Copy size={16} aria-hidden /></button>
                <button type="button" className={button} disabled={entry.readOnly || busy || !!file || !!move} title={entry.folder ? (destination.canTrashFolders ? 'حذف المجلد ومحتوياته' : 'حذف مجلد فارغ') : 'حذف الملف'}  onClick={async () => {
                  const request = { folder, operation: entry.folder ? (destination.canTrashFolders ? 'delete-folder' : 'remove-empty-folder') : 'delete-file', name: entry.name };
                  setBusy(true); setError(''); setNotice('');
                  try {
                    let summary = '';
                    let confirmation = {};
                    if (request.operation === 'delete-folder') {
                      setNotice('جارٍ فحص كل محتويات المجلد…');
                      const { data } = await apiFetch<{ data: { files: number; folders: number; bytes: number; review: string; expiresAt: number } }>(
                        path + '/entry', { method: 'POST', json: { ...request, preview: true } });
                      setNotice('');
                      summary = `\nيشمل الحذف ${data.files} ملفًا و${data.folders} مجلدًا فرعيًا بحجم ${data.bytes.toLocaleString(appLocale())} بايت.`;
                      confirmation = { review: data.review, expiresAt: data.expiresAt };
                    }
                    if (await confirmDialog({ title: 'حذف من وجهة التخزين', message: 'هل تريد حذف «\u2068' + entry.name + '\u2069» من الوجهة المتصلة؟' +
                      summary, confirmLabel: 'حذف', danger: true })) await command('/entry', 'POST', { ...request, ...confirmation }, 'تم الحذف');
                  } catch (error) { setNotice(''); setError(explain(error)); }
                  finally { setBusy(false); }
                }}><Trash2 size={16} aria-hidden /><span className="sr-only">{'حذف ' + entry.name}</span></button>
              </>}
            </div>}
          </div>)}
        </div>
        {lastPage > 0 && <div className="flex items-center gap-2 text-sm">
          <button type="button" className={button} disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>السابق</button>
          <span>{currentPage + 1} / {lastPage + 1}</span>
          <button type="button" className={button} disabled={currentPage >= lastPage} onClick={() => setPage(currentPage + 1)}>التالي</button>
        </div>}
        {result && <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-sm">أنواع الملفات للتنبيه
            <select className={input} value={fileKind} onChange={event => setFileKind(event.target.value as FileKind | '')}>
              <option value="">جميع الملفات</option>
              {Object.entries(kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {isAdmin && <label className="grid gap-1 text-sm">المستلم
            <select className={input} value={recipientType} onChange={event => { setRecipientType(event.target.value as Recipient['type'] | ''); setRecipientId(''); }}>
              <option value="">أنا</option><option value="user">موظف</option><option value="department">قسم</option>
            </select>
          </label>}
          {isAdmin && recipientType && <span className="grid gap-1 text-sm">
            <UserNameSelect caption={<>{recipientType === 'user' ? 'الموظف' : 'القسم'}</>} className={input} value={recipientId} onChange={event => setRecipientId(event.target.value)}>
              <option value="">اختر…</option>
              {users.map(user => <option key={user.id} value={user.id}>{user.fullName}</option>)}
              {departments.map(department => <option key={department.id} value={department.id}>{labelDepartment(department)}</option>)}
            </UserNameSelect>
          </span>}
          <label className="grid gap-1 text-sm">كلمات في اسم الملف
            <input className={input} value={watchWords} onChange={event => setWatchWords(event.target.value)} placeholder="اختياري، افصل الكلمات بفاصلة" />
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={includeUpdates} onChange={event => setIncludeUpdates(event.target.checked)} /> تنبيه عند تحديث ملف موجود
          </label>
          {isAdmin && <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={catalog} onChange={event => setCatalog(event.target.checked)} />إضافة الملفات الجديدة المطابقة من هذا المجلد إلى المكتبة تلقائيًا
          </label>}
          <button type="button" className={button} disabled={busy || (!!recipientType && !recipientId)} onClick={() => void command('/watch', 'PUT', {
            folder, enabled: true, kind: fileKind || undefined, keywords: watchWords.split(/[,،]/).map(word => word.trim()).filter(Boolean), includeUpdates, catalog, recipient: recipientType ? { type: recipientType, id: recipientId } : undefined,
          }, 'فُعّلت تنبيهات الملفات الجديدة في هذا المجلد')}><Bell size={16} aria-hidden /> {watch ? 'حفظ قاعدة التنبيه' : 'متابعة الملفات الجديدة'}</button>
          {watch && <button type="button" className={button} disabled={busy} onClick={() => void command('/watch', 'PUT', { folder, enabled: false }, 'أوقفت متابعة المجلد')}>إيقاف المتابعة</button>}
        </div>}
      </>}
      {!inline && <button type="button" className={button} disabled={busy || !!file} onClick={onClose}>إغلاق</button>}
    </div>;
  if (inline) return explorer;
  return <Modal isOpen onClose={() => { if (!busy && !file) onClose(); }} maxWidth="4xl" title="مجلدات التخزين المتصلة">{explorer}</Modal>;
}
