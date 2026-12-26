import { useEffect, useRef, useState } from 'react';
import { LibraryBig } from 'lucide-react';
import { apiService } from '../../services/api';
import { confirmDialog } from '../../services/dialogs';
import { uploadMediaFile, type UploadedFile } from '../../services/mediaUpload';
import { canCreateInfographics } from '../media/graphicsStudioNavigation';
import { dataStore, type WriteOutcome } from '../../services/dataStore';
import type { Project } from './project';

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
  const active = useRef(true);
  const origin = useRef<string | null>(null);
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
    if (transfer.current || !await confirmDialog({
      title: retry ? 'إعادة حفظ سجل الفيديو؟' : 'حفظ الفيديو في مكتبة الوسائط؟',
      message: receipt.current ? 'سيُستخدم الملف المرفوع سابقًا دون رفع نسخة أخرى.' :
        'سيُرفع الملف إلى التخزين الافتراضي ويصبح متاحًا للمخوّلين في المكتبة. تأكد من حقوق الصوت والمواد ومصدر الأرقام.',
      confirmLabel: receipt.current ? retry ? 'إعادة الحفظ' : 'تحقّق' : 'رفع وحفظ', cancelLabel: 'إلغاء',
    }) || !valid()) return;
    setMessage('');
    origin.current = key;
    setBusy(true);
    setProgress(0);
    try {
      if (!receipt.current) {
        transfer.current = uploadMediaFile(file, setProgress);
        receipt.current = await transfer.current.promise;
      }
      if (!valid()) return;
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
      if (!valid()) return;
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
  return <div className="ag-row">
    {!done && <button type="button" disabled={progress !== undefined} onClick={() => void store()}>
      <LibraryBig size={16}/>{progress !== undefined ? progress + '٪' : retry ? 'إعادة حفظ السجل' : record.current ? 'تحقّق من الحفظ' : 'حفظ الفيديو في المكتبة'}</button>}
    {message && <small role="status">{message}</small>}
  </div>;
}
