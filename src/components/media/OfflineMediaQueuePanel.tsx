import { CloudUpload, FolderOpen, Pause, Play, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { confirmDialog } from '../../services/dialogs';
import { compareFieldUploads, controlFieldUpload, FieldUploadQueueQuotaError, fieldUploadProgress, lastFieldScope, observeFieldUploads, queueFieldFile, reselectFieldFile, verifyFieldScope } from '../../services/fieldUploadQueue';
import { listFieldUploads, type FieldScope, type FieldUpload, type FieldUploadContext } from '../../services/fieldUploadStore';
import { ACCEPTED_UPLOAD_TYPES, mediaUploadFolder } from '../../services/mediaUpload';
import { navigateTo } from '../../services/uiEvents';
import { NamedMediaDestinationPicker, plannedDestinationPlace, preferredMediaDestination, StoragePlaceLine, useNamedMediaDestinations } from './MediaStoragePlace';

interface Props {
  userId: string;
  dbId?: string;
  stationId?: string | null;
  offline?: boolean;
  folderId?: string | null;
  context?: FieldUploadContext;
  contexts?: FieldUploadContext[];
}

const secondary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50';
const input = 'min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-600';
const states = {
  'needs-file': 'أعد اختيار الملف',
  waiting: 'محفوظ على الجهاز',
  paused: 'متوقف مؤقتًا',
  error: 'يحتاج مراجعة',
  done: 'تم الرفع',
  cancelled: 'ملغى',
} satisfies Record<FieldUpload['state'], string>;

function byteLabel(bytes: number) {
  const megabytes = bytes / 1024 / 1024;
  return new Intl.NumberFormat('ar', {
    style: 'unit', unit: megabytes >= 1 ? 'megabyte' : 'kilobyte', maximumFractionDigits: 1,
  }).format(megabytes >= 1 ? megabytes : bytes / 1024);
}

export function OfflineMediaQueuePanel({ userId, dbId, stationId, offline = false, folderId, context, contexts = [] }: Props) {
  const headingId = useId();
  const chooseFiles = useRef<HTMLInputElement>(null);
  const [scope, setScope] = useState<FieldScope | undefined>(() => dbId ? { userId, dbId, stationId } : lastFieldScope(userId));
  const [rows, setRows] = useState<FieldUpload[]>();
  const [selectedContext, setSelectedContext] = useState('');
  const [storageChoice, setStorageChoice] = useState<{ id?: string; folder: string }>({ folder: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(navigator.onLine !== false);
  const chosen = context ?? contexts.find(ref => ref.kind + ':' + ref.id === selectedContext);
  const online = !offline && connected;
  useEffect(() => {
    const online = () => setConnected(true);
    const offline = () => setConnected(false);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
    };
  }, []);
  useEffect(() => {
    if (dbId) { setScope({ userId, dbId, stationId }); return; }
    if (!online) { setScope(lastFieldScope(userId)); return; }
    const controller = new AbortController();
    void verifyFieldScope(userId, controller.signal).then(value => { if (!controller.signal.aborted) setScope(value); })
      .catch(() => { if (!controller.signal.aborted) setError('تعذّر التحقق من حساب الرفع. أعد الاتصال ثم حاول مجددًا.'); });
    return () => controller.abort();
  }, [userId, dbId, stationId, online]);
  const scoped = scope?.userId === userId && scope.stationId === stationId && (!dbId || dbId === scope.dbId) ? scope : undefined;
  const destinations = useNamedMediaDestinations(online && !!scoped, scoped && JSON.stringify([scoped.dbId, scoped.userId, scoped.stationId]));
  const options = destinations?.choices ?? [];
  const destinationId = storageChoice.id ?? preferredMediaDestination(options)?.id ?? '';
  const chosenDestination = options.find(item => item.id === destinationId);
  const loadingStorage = online && !!scoped && !destinations;
  const folder = mediaUploadFolder(storageChoice.folder.trim());
  const maySelectFiles = !!scoped && !saving && !loadingStorage && (!destinationId || (!!chosenDestination && folder !== undefined));
  useEffect(() => {
    if (!scoped) return;
    let live = true;
    let request = 0;
    const read = () => {
      const attempt = ++request;
      void listFieldUploads(scoped).then(entries => {
        if (live && attempt === request) setRows(entries.filter(entry => entry.state !== 'cancelled')
          .sort(compareFieldUploads));
      }).catch(() => { if (live) setError('تعذّر فتح قائمة الرفع المحلية على هذا الجهاز.'); });
    };
    read();
    const unsubscribe = observeFieldUploads(read);
    return () => { live = false; unsubscribe(); };
  }, [scoped]);
  const scopedRows = scoped ? (rows ?? []).filter(entry => entry.userId === scoped.userId && entry.dbId === scoped.dbId && (entry.stationId === undefined || entry.stationId === scoped.stationId)) : [];
  const upNext = scopedRows.filter(row => row.state !== 'done').length;
  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!files.length || !scoped || !maySelectFiles) return;
    setSaving(true);
    setError('');
    let refused = false;
    let unqueuedForQuota = false;
    for (const file of files) {
      try {
        await queueFieldFile(scoped, file, { folderId, context: chosen,
          destination: chosenDestination ? { id: chosenDestination.id, binding: chosenDestination.binding, folder } : undefined,
          plannedStorage: chosenDestination ? plannedDestinationPlace(chosenDestination, folder) : destinations?.primary });
      }
      catch (issue) {
        if (issue instanceof FieldUploadQueueQuotaError) unqueuedForQuota = true;
        else refused = true;
      }
    }
    setError([
      unqueuedForQuota && 'لم تُضف بعض الملفات إلى قائمة الرفع بسبب عدم كفاية مساحة التخزين المحلية. احتفظ بالأصول، وحرّر مساحة ثم أعد اختيار الملفات التي لم تُضف.',
      refused && 'تعذّر حفظ بعض الملفات على هذا الجهاز. احتفظ بالأصول وراجع حالة كل ملف.',
    ].filter(Boolean).join(' '));
    setSaving(false);
  };
  const act = async (entry: FieldUpload, action: Parameters<typeof controlFieldUpload>[1]) => {
    setError('');
    try { await controlFieldUpload(entry, action); }
    catch { setError('تعذّر تحديث قائمة الرفع. أعد المحاولة.'); }
  };
  const remove = async (entry: FieldUpload) => {
    if (entry.state !== 'done' && !await confirmDialog({
      title: 'إلغاء رفع الملف؟',
      message: 'ستُزال النسخة من قائمة هذا الجهاز. احتفظ بالملف الأصلي إذا احتجت رفعه لاحقًا.',
      confirmLabel: 'إلغاء الرفع', cancelLabel: 'إبقاء الملف', danger: true,
    })) return;
    await act(entry, 'cancel');
  };

  return <section dir="rtl" aria-labelledby={headingId} className="grid min-w-0 gap-4">
    <header className="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
      <div className="min-w-0">
        <h2 id={headingId} className="text-lg font-bold text-slate-900">الرفع الميداني</h2>
        <p className="mt-1 max-w-prose text-sm leading-relaxed text-slate-600">
          أضف ملفاتك الآن. عند عودة الشبكة وفتح مدار، يتابع الرفع من آخر جزء أكّده الخادم. بعد ساعتين من توقف الرفع، قد يبدأ الملف من جديد من نسخته المحفوظة.
        </p>
      </div>
      <span role="status" className={'rounded-md px-2.5 py-1 text-xs font-bold ' + (online ? 'bg-blue-50 text-blue-800' : 'bg-amber-50 text-amber-900')}>
        {online ? 'متصل' : 'بانتظار الشبكة'}{upNext > 0 ? ' · ' + new Intl.NumberFormat('ar').format(upNext) + ' في القائمة' : ''}
      </span>
    </header>
    <NamedMediaDestinationPicker choices={options} primary={destinations?.primary}
      id={destinationId} folder={storageChoice.folder} onChange={(id, folder) => setStorageChoice({ id, folder })}
      browse={online} disabled={saving} loading={loadingStorage} failed={online && destinations?.failed} />
    <div className="flex min-w-0 flex-wrap items-end gap-3">
      <input ref={chooseFiles} type="file" multiple accept={ACCEPTED_UPLOAD_TYPES.join(',')} aria-label="ملفات الرفع الميداني"
        className="sr-only" tabIndex={-1} disabled={!maySelectFiles} onChange={event => void pick(event)} />
      <button type="button" disabled={!maySelectFiles} onClick={() => chooseFiles.current?.click()}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-3 text-sm font-bold text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50">
        <CloudUpload size={18} aria-hidden="true" /> {saving ? 'جارٍ حفظ الملفات…' : 'إضافة ملفات'}
      </button>
      {!context && contexts.length > 0 && <label className="grid min-w-0 max-w-full gap-1 text-xs font-semibold text-slate-700">
        ربط الملفات بسجل
        <select className={input} value={selectedContext} onChange={event => setSelectedContext(event.target.value)}>
          <option value="">بدون ربط</option>
          {contexts.map(ref => <option key={ref.kind + ':' + ref.id} value={ref.kind + ':' + ref.id}>
            {ref.kind === 'news' ? 'خبر' : 'تكليف'} · {ref.title.slice(0, 100)}
          </option>)}
        </select>
      </label>}
      {context && <p className="min-w-0 text-sm font-semibold text-slate-700 [overflow-wrap:anywhere]">{context.title}</p>}
    </div>
    {error && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-900">{error}</p>}
    {scopedRows.length === 0 && <p className="rounded-xl border border-dashed border-slate-300 bg-white p-5 text-sm text-slate-600">
      {!scoped ? 'افتح الرفع بحسابك عند توفر الاتصال لإعداد الحفظ على هذا الجهاز.' : rows ? 'لا توجد ملفات في قائمة الرفع.' : 'جارٍ فتح قائمة الرفع…'}
    </p>}
    <ul className="grid min-w-0 gap-2">
      {scopedRows.map(entry => {
        const percent = fieldUploadProgress(entry);
        const status = percent === undefined ? entry.state === 'waiting' && !online ? 'بانتظار الرفع من هذا الجهاز' : states[entry.state]
          : percent === 99 ? 'جارٍ تأكيد الرفع' : 'جارٍ الرفع';
        const place = entry.uploaded?.storageLocation ?? (entry.state !== 'done' ? entry.plannedStorage : undefined);
        return <li key={entry.queueId} className="grid min-w-0 gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <div className="min-w-0 space-y-1">
            <p dir="auto" className="text-sm font-bold text-slate-900 [overflow-wrap:anywhere]">{entry.name}</p>
            <p className={'text-xs font-semibold ' + (entry.state === 'done' ? 'text-emerald-800' : 'text-slate-700')}>
              {entry.urgent && 'عاجل · '}{status} · {byteLabel(entry.size)}
              {percent !== undefined && percent < 99 && ' · المتبقي تقريبًا ' + byteLabel(entry.size * (100 - percent) / 100)}
            </p>
            {place && <p className="text-xs text-slate-700">
              {entry.uploaded?.storageLocation ? 'مكان الحفظ الفعلي · ' : 'الوجهة المطلوبة · '}<StoragePlaceLine place={place} />
            </p>}
            {entry.context && <p dir="auto" className="text-xs text-slate-600 [overflow-wrap:anywhere]">{entry.context.title}</p>}
            {percent !== undefined && <progress max={100} value={percent} aria-label={'رفع ' + entry.name} className="block h-2 w-full max-w-72 accent-blue-700" />}
            {entry.error && <p className="text-xs text-rose-800 [overflow-wrap:anywhere]">{entry.error}</p>}
          </div>
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {entry.state === 'done' && entry.assetId && !offline && <button className={secondary} type="button"
              onClick={() => navigateTo.emit('/media/' + encodeURIComponent(entry.assetId!))}>
              <FolderOpen size={16} aria-hidden="true" /> عرض المادة
            </button>}
            {entry.state !== 'done' && percent === undefined && <button className={secondary} type="button" aria-pressed={!!entry.urgent}
              onClick={() => void act(entry, entry.urgent ? 'normal' : 'urgent')}>{entry.urgent ? 'إلغاء الأولوية' : 'رفع عاجل'}</button>}
            {entry.state === 'waiting' && <button className={secondary} type="button" disabled={percent === 99} onClick={() => void act(entry, 'pause')}>
              <Pause size={16} aria-hidden="true" /> إيقاف مؤقت
            </button>}
            {entry.state === 'needs-file' && <label className={secondary + ' cursor-pointer focus-within:ring-2 focus-within:ring-blue-600'}>
              <RotateCcw size={16} aria-hidden="true" /> إعادة اختيار الملف
              <input type="file" className="sr-only" disabled={saving} accept={ACCEPTED_UPLOAD_TYPES.join(',')} onChange={async event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (!file || saving) return;
                setSaving(true);
                setError('');
                try { await reselectFieldFile(entry, file); }
                catch { setError('تعذّر استعادة الملف. راجع السبب في القائمة.'); }
                finally { setSaving(false); }
              }} />
            </label>}
            {(entry.state === 'paused' || entry.state === 'error') && <button className={secondary} type="button" onClick={() => void act(entry, 'resume')}>
              <Play size={16} aria-hidden="true" /> {entry.state === 'paused' ? 'استئناف' : 'إعادة المحاولة'}
            </button>}
            {entry.state === 'error' && (entry.context || entry.folderId) && <button className={secondary} type="button" onClick={() => void act(entry, 'clear-context')}>
              حفظ في المكتبة دون ربط
            </button>}
            <button type="button" className={secondary} disabled={saving || percent === 99} onClick={() => void remove(entry)}>
              <Trash2 size={16} aria-hidden="true" /> {entry.state === 'done' ? 'إخفاء من القائمة' : 'إلغاء'}
            </button>
          </div>
        </li>;
      })}
    </ul>
  </section>;
}
