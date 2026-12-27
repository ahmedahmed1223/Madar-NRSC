import { useEffect, useRef, useState, type RefObject } from 'react';
import { Download, FileArchive, FolderOpen } from 'lucide-react';
import { confirmDialog } from '../../services/dialogs';

function download(bytes: BlobPart, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function StudioFilePicker({ action, disabled, open, error }: {
  action: string; disabled: boolean; open: (source: string | ArrayBuffer) => void; error: (text: string) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function load(file: File) {
    setReading(true);
    try {
      if (!file.name.toLowerCase().endsWith('.ogs') || !file.size || file.size > 32 * 1024 * 1024) throw Error();
      const bytes = await file.arrayBuffer();
      if (bytes.byteLength > 22 && new DataView(bytes).getUint32(0) === 0x504b0304) {
        if (mounted.current && await confirmDialog({ title: 'فتح مجموعة قوالب OGraf',
          message: 'ستُفتح المجموعة في المحرّر المرتبط كمسودة جديدة. افتح الملفات الموثوقة فقط.',
          confirmLabel: 'فتح المشروع', focusCancel: true }) && mounted.current) open(bytes);
        return;
      }
      const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const data = JSON.parse(source);
      const id = (v: unknown) => typeof v === 'string' && v.trim().length && v.length <= 128;
      if (data?.archiveFragment || !id(data?.id) || !id(data?.mainCompositionId) || typeof data.name !== 'string' || !data.name.trim() ||
          data.name.length > 160 || !Array.isArray(data.compositions) || data.compositions.length > 128 ||
          !data.compositions.every((row: { id?: unknown }) => id(row?.id))) throw Error();
      const ids = new Set(data.compositions.map((row: { id: string }) => row.id));
      if (!ids.has(data.mainCompositionId) || ids.size !== data.compositions.length) throw Error();
      if (mounted.current && await confirmDialog({ title: 'فتح مشروع OGraf Studio',
        message: 'سيُفتح «' + data.name + '» في المحرّر المرتبط كمسودة خاصة جديدة. افتح فقط المشاريع التي تثق بمصدرها.',
        confirmLabel: 'فتح المشروع', focusCancel: true }) && mounted.current) open(source);
    } catch {
      if (mounted.current) error('اختر مشروعًا أو مجموعة قوالب بصيغة .ogs حتى ٣٢ ميغابايت. لا تُفتح حزم التشغيل كملفات تصميم.');
    } finally { if (mounted.current) setReading(false); }
  }
  return <>
    <input ref={picker} type="file" accept=".ogs" hidden aria-label="ملف مشروع OGraf" onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) void load(file);
    }} />
    <button type="button" disabled={disabled || reading} className={action + ' gap-2'} onClick={() => picker.current?.click()}>
      <FolderOpen size={16} aria-hidden />فتح .ogs</button>
  </>;
}

type DownloadKind = 'zip' | 'ogs' | 'extract';

export function StudioDownloads({ action, frame, origin, session, disabled, dirty, templateSet, packageReady, projectFiles, largeProject }: {
  action: string; frame: RefObject<HTMLIFrameElement | null>; origin: string;
  session: { source?: string; localBytes?: ArrayBuffer; revision: number; nonce: string };
  disabled: boolean; dirty: boolean; templateSet: boolean; packageReady: boolean; projectFiles?: boolean; largeProject?: boolean;
}) {
  const [pending, request] = useState<{ id: string; kind: DownloadKind }>();
  const [error, setError] = useState('');
  const { nonce, revision, source, localBytes } = session;
  const saved = !!source && !!revision && !dirty && !templateSet;
  const savedSet = templateSet && !!revision && !dirty && !!localBytes;
  function start(kind: DownloadKind) {
    setError('');
    if (kind === 'ogs' && savedSet && !packageReady) {
      download(localBytes!, 'madar-set-v' + revision + '.ogs', 'application/zip');
    } else if (kind === 'ogs' && saved && !packageReady) {
      download(source!, 'madar-template-v' + revision + '.ogs', 'application/json');
    } else request({ id: crypto.randomUUID(), kind });
  }
  useEffect(() => {
    if (!pending) return;
    const target = frame.current?.contentWindow;
    const zip = pending.kind === 'zip';
    if (!target || disabled || !packageReady || (zip && !saved)) { request(undefined); return; }
    const { id, kind } = pending;
    function receive(event: MessageEvent) {
      const data = event.data;
      if (event.source !== target || target !== frame.current?.contentWindow || event.origin !== origin ||
          data?.type !== (zip ? 'madar.ograf.package.v1' : 'madar.ograf.editable.v1') || data.nonce !== nonce ||
          data.baseRevision !== revision || data.request !== id) return;
      const bytes: unknown = data.bytes;
      request(undefined);
      const archive = zip || (templateSet && kind === 'ogs');
      if (data.failed || !(bytes instanceof ArrayBuffer) || bytes.byteLength < 4 ||
          bytes.byteLength > (zip ? 64 : 32) * 1024 * 1024 ||
          (archive ? new DataView(bytes).getUint32(0) !== 0x504b0304 : new Uint8Array(bytes)[0] !== 123)) {
        setError(zip ? 'تعذّر تجهيز الحزمة. راجع توافق المشهد الرئيسي والوسائط.' :
          'تعذّر تنزيل التصميم. اختر قالبًا وتحقّق من أن الملف لا يتجاوز ٣٢ ميغابايت.');
        return;
      }
      const name = archive && !zip ? 'madar-set' : 'madar-template' + (saved ? '-v' + revision : '');
      download(bytes, name + (zip ? '.ograf.zip' : '.ogs'), archive ? 'application/zip' : 'application/json');
    }
    window.addEventListener('message', receive);
    const timer = window.setTimeout(() => {
      setError('انتهت مهلة التصدير. أعد المحاولة.');
      request(undefined);
    }, 50000);
    target.postMessage({ type: zip ? 'madar.ograf.export.v1' : 'madar.ograf.download.v1',
      activeOnly: kind === 'extract', nonce, revision, request: id }, origin);
    return () => { clearTimeout(timer); window.removeEventListener('message', receive); };
  }, [pending, frame, origin, nonce, revision, disabled, packageReady, saved, templateSet]);
  const blocked = disabled || !!pending;
  return <>
    <button type="button" className={action + ' gap-1'} disabled={blocked || (!packageReady && !saved && !savedSet)}
      onClick={() => start('ogs')}>
      <Download size={16} aria-hidden />{templateSet ? 'تنزيل المجموعة' : 'تنزيل المشروع'}</button>
    {templateSet ? <button type="button" className={action + ' gap-1'} disabled={blocked || !packageReady}
      onClick={() => start('extract')}><Download size={16} aria-hidden />استخراج القالب النشط</button> :
      <button type="button" className={action + ' gap-1'} disabled={blocked || !saved || !packageReady}
        onClick={() => start('zip')}><FileArchive size={16} aria-hidden />تصدير OGraf ZIP</button>}
    <small role="status">{pending ? 'جارٍ التصدير…' : templateSet
      ? projectFiles ? 'يشمل حفظ المجموعة كل القوالب حتى ٣٢ ميغابايت. للتصديق، استخرج القالب المطلوب واحفظه منفردًا حتى ١ ميغابايت.'
        : 'يتطلب حفظ المجموعة محرّر OGraf المحدّث. نزّل نسخة محلية قبل المغادرة.'
      : !packageReady ? 'يتطلب التصدير اتصالًا بمحرّر OGraf Studio المحدّث.'
      : !saved ? 'التنزيل نسخة محلية. احفظ في مدار لتصدير حزمة التشغيل.' + (projectFiles ? ' حدّ المشروع ٣٢ ميغابايت.' : ' حدّ المسودة ١ ميغابايت.')
      : largeProject ? 'حُفظ الملف كاملًا. يتطلب التصديق تقليل حجم المشروع إلى ١ ميغابايت.'
      : 'التصدير للمشهد الرئيسي. افحص الخطوط والوسائط على جهاز العرض قبل الاعتماد.'}</small>
    {error && <span role="alert">{error}</span>}
  </>;
}
