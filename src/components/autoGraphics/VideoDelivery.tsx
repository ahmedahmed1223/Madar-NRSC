import { useEffect, useRef, useState } from 'react';
import { Archive, CircleCheck, Download, FileVideo, LibraryBig } from 'lucide-react';
import { apiService } from '../../services/api';
import { confirmDialog } from '../../services/dialogs';
import { uploadMediaFile, type UploadedFile } from '../../services/mediaUpload';
import { canCreateInfographics } from '../media/graphicsStudioNavigation';
import { dataStore, type WriteOutcome } from '../../services/dataStore';
import type { Project } from './project';
import { deliveryArchive } from './deliveryArchive';
import { download } from './transport';
import './audioDelivery.css';

export function deliveryStatus(outcome: WriteOutcome, pending: boolean, rejected: boolean,
  row: { deletedAt?: string; fileUrl?: string; url?: string } | undefined, url: string) {
  if (pending || outcome.pending) return 'pending';
  if (row) return outcome.ok && !row.deletedAt && [row.url,row.fileUrl].includes(url) ? 'saved' : 'pending';
  // An idle queue alone is not evidence of either acceptance or refusal.
  return rejected || !outcome.ok ? 'refused' : 'pending';
}

const retryMessage = 'لم يقبل الخادم سجل الفيديو. يمكنك إعادة حفظ السجل دون تكرار الرفع.';

export function VideoDelivery({ file, project, setBusy, permitted }: {
  file: File; project: Project; setBusy: (flag: boolean) => void; permitted?: () => boolean;
}) {
  const transfer = useRef<ReturnType<typeof uploadMediaFile> | null>(null);
  const receipt = useRef<UploadedFile | null>(null);
  const record = useRef('');
  const refused = useRef('');
  const [retry,setRetry] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  const [archiving,setArchiving] = useState(false);
  const active = useRef(true);
  const origin = useRef<string | null>(null);
  const actor = apiService.getCurrentUser();
  const unavailable = !actor || !canCreateInfographics(actor) || !dataStore.workspaceEntryScope(actor.id)
    ? 'تعذّر التحقق من حسابك وصلاحية التسليم. راجع اتصال مدار.'
    : permitted && !permitted() ? 'تغيّرت صلاحية استخدام الصوت. راجع التسجيل ثم أعد التصدير.' : '';
  const archiveReason = file.size > 96 * 1024 * 1024 ? 'حزمة ZIP متاحة للفيديو حتى ٩٦ ميغابايت.'
    : !file.size || !['video/mp4', 'video/webm'].includes(file.type) ? 'تتطلّب الحزمة فيديو MP4 أو WebM صالحًا.' : '';
  const working = archiving || progress !== undefined;
  const sessionMessage = 'تغيّرت الجلسة أو صلاحية استخدام الصوت. راجع الحساب والتسجيل وأعد التصدير.';
  useEffect(() => {
    active.current = true;
    const unsubscribe = dataStore.subscribe(event => {
      if (event.type !== 'write-confirmation' || event.collection !== 'media' || !record.current ||
          event.id !== record.current || event.outcome.pending || event.outcome.ok) return;
      // A refusal can arrive after awaitWrite timed out or the network reconnected.
      refused.current = event.id;
      setRetry(true);
      setMessage(retryMessage);
    });
    return () => { active.current = false; unsubscribe(); transfer.current?.abort(); };
  }, []);
  async function archive() {
    if (working || unavailable || archiveReason || !actor) return;
    const scope = dataStore.workspaceEntryScope(actor.id);
    if (!await confirmDialog({title:'تنزيل حزمة أرشفة محلية؟',
      message:'تشمل الفيديو والترجمة حتى إن كانت مخفية، والمصدر وتوقيت المشاهد ومرجع حقوق الصوت والخريطة. راجع صلاحية مشاركة هذه البيانات.',
      confirmLabel:'تنزيل الحزمة',cancelLabel:'إلغاء',focusCancel:true})) return;
    const valid = () => active.current && !!scope && scope === dataStore.workspaceEntryScope(actor.id) &&
      actor.id === apiService.getCurrentUser()?.id && canCreateInfographics(apiService.getCurrentUser()) && (!permitted || permitted());
    if (!valid()) { if (active.current) setMessage(sessionMessage); return; }
    setMessage('');
    setArchiving(true); setBusy(true);
    try {
      const blob = await deliveryArchive(file,project,valid);
      if (valid()) {
        download(blob,'madar-delivery.zip');
        setMessage('بدأ تنزيل حزمة الأرشفة. تحقّق من اكتمال التنزيل على جهازك.');
      } else if (active.current) setMessage(sessionMessage);
    } catch { if (active.current) setMessage('تعذّرت الأرشفة. راجع صلاحية الاستخدام وحجم الفيديو حتى ٩٦ ميغابايت.'); }
    finally { if (active.current) { setArchiving(false); setBusy(false); } }
  }
  async function store() {
    const actor = apiService.getCurrentUser();
    if (!actor || !canCreateInfographics(actor)) return;
    const scope = dataStore.workspaceEntryScope(actor.id);
    const station = actor.stationId;
    const department = actor.departmentId;
    const key = JSON.stringify([scope, station, department]);
    if (!scope || (origin.current && origin.current !== key)) {
      setMessage('تغيّرت جلسة العمل. راجع حسابك وأعد التصدير.'); return;
    }
    const valid = () => {
      const current = apiService.getCurrentUser();
      return active.current && (!permitted || permitted()) && current?.id === actor.id && station === current.stationId &&
        department === current.departmentId && scope === dataStore.workspaceEntryScope(actor.id) && canCreateInfographics(current);
    };
    if (working || unavailable || transfer.current || !await confirmDialog({
      title: retry ? 'إعادة حفظ سجل الفيديو؟' : 'حفظ الفيديو في مكتبة الوسائط؟',
      message: receipt.current ? 'سيُستخدم الملف المرفوع سابقًا دون رفع نسخة أخرى.' :
        'سيُرفع الملف إلى التخزين الافتراضي ويصبح متاحًا للمخوّلين في المكتبة. تأكد من حقوق الصوت والمواد ومصدر الأرقام.',
      confirmLabel: receipt.current ? retry ? 'إعادة الحفظ' : 'تحقّق' : 'رفع وحفظ', cancelLabel: 'إلغاء',
    })) return;
    if (!valid()) { if (active.current) setMessage(sessionMessage); return; }
    setMessage('');
    origin.current = key;
    setBusy(true);
    setProgress(0);
    try {
      if (!receipt.current) {
        transfer.current = uploadMediaFile(file, setProgress);
        receipt.current = await transfer.current.promise;
      }
      if (!valid()) { if (active.current) setMessage(sessionMessage); return; }
      const uploaded = receipt.current;
      setProgress(100);
      if (retry && record.current && refused.current === record.current &&
          !dataStore.hasPendingWrite('media',record.current) && !dataStore.confirmedRow('media',record.current)) {
        record.current = '';
      }
      if (!record.current && refused.current) {
        const existing = apiService.getMedia().find(row => row.id === refused.current ||
          [row.url,row.fileUrl].includes(uploaded.url));
        if (existing) record.current = existing.id;
      }
      setRetry(false);
      if (!record.current) {
        const saved = apiService.saveMediaAsset({ title: project.title, mediaType: 'VIDEO', url: uploaded.url, fileUrl: uploaded.url,
          fileName: uploaded.originalName, originalName: uploaded.originalName, mimeType: uploaded.mimeType,
          fileSize: uploaded.sizeBytes, fileSizeBytes: uploaded.sizeBytes, durationSeconds: project.duration,
          description: project.source, tags: ['الجرافيك الآلي'], folderId: null }, actor);
        record.current = saved.id;
        refused.current = '';
      }
      const outcome = await dataStore.awaitWrite('media',record.current);
      if (!valid()) { if (active.current) setMessage(sessionMessage); return; }
      const found = dataStore.confirmedRow('media',record.current)?.d;
      const status = deliveryStatus(outcome, dataStore.hasPendingWrite('media',record.current),
        refused.current === record.current, found, uploaded.url);
      if (status === 'saved') {
        setDone(true);
        setMessage('حُفظ الفيديو في المكتبة.');
      } else if (status === 'refused') {
        refused.current = record.current;
        setRetry(true);
        setMessage(retryMessage);
      } else setMessage('تم الرفع ولم يتأكد حفظ السجل بعد. تحقق مجددًا دون إعادة الرفع.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'تعذّر حفظ الفيديو في المكتبة.');
    } finally {
      transfer.current = null;
      if (active.current) { setProgress(undefined); setBusy(false); }
    }
  }
  const percent = Math.max(0, Math.min(100, Math.round(progress ?? 0)));
  const waiting = progress !== undefined && !!receipt.current;
  return <section aria-label="تسليم الفيديو" className="ag-delivery">
    <div className="ag-delivery-main">
      <div className="ag-delivery-file">
        <strong>{done ? <CircleCheck size={18}/> : <FileVideo size={18}/>}
          {done ? 'الفيديو في مكتبة الوسائط' : retry ? 'الملف مرفوع وينتظر الحفظ' : 'الفيديو جاهز للتسليم'}</strong>
        <small><bdi>{file.name}</bdi> · {project.duration} ث · <bdi dir="ltr">{(file.size / 1048576).toFixed(2)} MB</bdi></small>
      </div>
      <div className="ag-delivery-actions">
        <button type="button" disabled={working || !!unavailable} onClick={() => {
          if (permitted && !permitted()) { setMessage(sessionMessage); return; }
          try { download(file, file.name); setMessage('طُلب تنزيل الفيديو على جهازك.'); }
          catch { setMessage('تعذّر التنزيل. تحقّق من إعدادات المتصفح وأعد المحاولة.'); }
        }}><Download size={16}/>تنزيل الفيديو</button>
        {!done && <button type="button" className="ag-primary" disabled={working || !!unavailable} onClick={() => void store()}>
          <LibraryBig size={16}/>{progress !== undefined ? waiting ? 'تأكيد الحفظ…' : 'جارٍ الرفع…'
            : retry ? 'إعادة حفظ السجل' : record.current ? 'تحقّق من الحفظ' : 'حفظ الفيديو في المكتبة'}</button>}
        <button type="button" disabled={working || !!unavailable || !!archiveReason} onClick={() => void archive()}>
          <Archive size={16}/>{archiving ? 'جارٍ إعداد الحزمة…' : 'حزمة أرشفة محلية ZIP'}</button>
      </div>
    </div>
    {working && <div className="ag-delivery-meter">
      <small role="status">{archiving ? 'جارٍ تجميع الفيديو والترجمة وبيانات المشاهد…'
        : waiting ? 'اكتمل رفع الملف. ننتظر تأكيد المكتبة…' : 'رفع الفيديو · ' + percent + '٪'}</small>
      <progress max={100} value={archiving || waiting ? undefined : percent} aria-label="تقدّم التسليم"/>
    </div>}
    {!working && <small className="ag-delivery-locked">أوقف المعاينة وانتظر اكتمال العملية الحالية للتسليم.</small>}
    {unavailable ? <small role="alert">{unavailable}</small> : archiveReason && <small>{archiveReason}</small>}
    {message && <small role="status">{message}</small>}
  </section>;
}
