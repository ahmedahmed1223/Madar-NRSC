import { useEffect, useRef, useState } from 'react';
import { LibraryBig } from 'lucide-react';
import { apiService } from '../../services/api';
import { confirmDialog } from '../../services/dialogs';
import { uploadMediaFile, type UploadedFile } from '../../services/mediaUpload';
import { canCreateInfographics } from '../media/graphicsStudioNavigation';
import { dataStore } from '../../services/dataStore';
import type { Project } from './project';

export function VideoDelivery({ file, project, setBusy }: { file: File; project: Project; setBusy: (flag: boolean) => void }) {
  const transfer = useRef<ReturnType<typeof uploadMediaFile> | null>(null);
  const receipt = useRef<UploadedFile | null>(null);
  const record = useRef('');
  const [progress, setProgress] = useState<number>();
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  const active = useRef(true);
  const origin = useRef<string | null>(null);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; transfer.current?.abort(); };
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
      return active.current && current?.id === actor.id && station === current.stationId &&
        department === current.departmentId && scope === dataStore.workspaceEntryScope(actor.id) && canCreateInfographics(current);
    };
    if (transfer.current || !await confirmDialog({
      title: 'حفظ الفيديو في مكتبة الوسائط؟',
      message: 'سيُرفع الملف إلى التخزين الافتراضي ويصبح متاحًا للمخوّلين في المكتبة. تأكد من حقوق الصوت والمواد ومصدر الأرقام.',
      confirmLabel: 'رفع وحفظ', cancelLabel: 'إلغاء',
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
      if (!record.current) {
        const saved = apiService.saveMediaAsset({ title: project.title, mediaType: 'VIDEO', url: uploaded.url, fileUrl: uploaded.url,
          fileName: uploaded.originalName, originalName: uploaded.originalName, mimeType: uploaded.mimeType,
          fileSize: uploaded.sizeBytes, fileSizeBytes: uploaded.sizeBytes, durationSeconds: project.duration,
          description: project.source, tags: ['الجرافيك الآلي'], folderId: null }, actor);
        record.current = saved.id;
      }
      const outcome = await dataStore.awaitWrite('media',record.current);
      if (!valid()) return;
      const found = dataStore.confirmedRow('media',record.current)?.d;
      if (outcome.ok && found && !found.deletedAt && [found.url,found.fileUrl].includes(uploaded.url)) {
        setDone(true);
        setMessage('حُفظ الفيديو في المكتبة.');
      } else if (!outcome.ok && !found && !dataStore.hasPendingWrite('media',record.current)) {
        record.current = '';
        setMessage('لم يقبل الخادم سجل الفيديو. يمكنك إعادة حفظ السجل دون تكرار الرفع.');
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
      <LibraryBig size={16}/>{progress !== undefined ? progress + '٪' : record.current ? 'تحقّق من الحفظ' : 'حفظ الفيديو في المكتبة'}</button>}
    {message && <small role="status">{message}</small>}
  </div>;
}
