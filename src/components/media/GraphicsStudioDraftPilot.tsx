import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { LoaderCircle, Maximize2, Minimize2, Plus, RefreshCw, Save } from 'lucide-react';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { useUiStyle } from '../../hooks/useUiStyle';
import { MidoneCgPreviewStage } from './MidoneCgPreviewStage';
import { parseOgrafTemplateDocument, type OgrafTemplateDocument } from '../../shared/ografTemplateDocument';
import { approvedOgrafStudioUrl } from '../../shared/ografStudioUrl';
import { newId } from '../../shared/ids';
import { GraphicsMaterial } from './GraphicsMaterial';
import { StudioLibraryImport } from './StudioLibraryImport';
import { GraphicsTemplateEditor, lowerThird } from './GraphicsTemplateEditor';
import { useDesignerTools } from './GraphicsDesignerTools';
import { ApiError } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { listGraphicsDrafts, manageGraphicsDraft, openGraphicsDraft, saveGraphicsDraft, saveGraphicsProjectFile, type GraphicsChange,
  type GraphicsDraftSummary, type GraphicsListQuery } from '../../services/graphicsStudioDraftsApi';
import { draftStates, formatGraphicsDate, GraphicsActions, GraphicsFilters } from './GraphicsCatalog';
import { focusGraphicsSection, GraphicsStudioSections, GraphicsStudioWorkflow, type GraphicsReviewer } from './GraphicsStudioWorkflow';
import { readOgrafStudioArchive } from '../../shared/ografStudioArchiveBridge';
import { importStudioLayers } from '../../shared/ografStudioImport';
import { SavedDraftDownload, StudioDownloads, StudioFilePicker } from './GraphicsStudioFiles';
import { useStudioAutosave } from './useStudioAutosave';

type Session = { id: string; nonce: string; revision: number; source?: string; localBytes?: ArrayBuffer; studioUrl?: string };
type Connection = 'connecting' | 'ready' | 'failed' | 'timeout' | 'legacy-wait' | 'legacy';
const legacyMaxBytes = 1024 * 1024;
function acceptsLegacy(session: Session) {
  return !session.localBytes && (!session.source || new TextEncoder().encode(session.source).byteLength <= legacyMaxBytes);
}
function sendSession(target: Window, current: Session, origin: string) {
  const bytes = current.localBytes?.slice(0) ?? (current.source === undefined ? undefined : new TextEncoder().encode(current.source).buffer);
  target.postMessage({
    type: 'madar.ograf.session.v1', nonce: current.nonce, revision: current.revision,
    ...(bytes ? { projectBytes: bytes } : {}),
  }, origin, bytes ? [bytes] : []);
}
const action = 'inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-900 hover:bg-slate-50 disabled:opacity-50';

// Opening a blank designer never creates a server draft.
function starterSession(studioUrl?: string): Session {
  return { id: newId('graphics'), nonce: studioUrl ? crypto.randomUUID() : newId('native'), revision: 0, studioUrl,
    source: studioUrl ? undefined : JSON.stringify(lowerThird()) };
}

export function GraphicsStudioDraftPilot({ studioUrl: developmentUrl, reviewer, graphicsLeave, onOpenBreaking, preferenceKey }: {
  preferenceKey?: string;
  studioUrl?: string; reviewer?: GraphicsReviewer; graphicsLeave: RefObject<(() => Promise<boolean>) | null>; onOpenBreaking?: () => void;
}) {
  const { isMidone } = useUiStyle();
  const tools = useDesignerTools(preferenceKey);
  const [studioUrl, setStudioUrl] = useState<string>();
  const [template, setTemplate] = useState<OgrafTemplateDocument>();
  const [page, setPage] = useState<Awaited<ReturnType<typeof listGraphicsDrafts>>>();
  const [query, setQuery] = useState<GraphicsListQuery>({ page: 1 });
  const [refresh, setRefresh] = useState(0);
  const [savedDraft, setSavedDraft] = useState<GraphicsDraftSummary>();
  function rememberSaved(saved: GraphicsDraftSummary) {
    setSavedDraft(saved);
    setQuery({ page: 1 });
  }
  const [session, setSession] = useState<Session>(starterSession);
  // A settings refresh must never navigate an editor containing unsaved work.
  const origin = session.studioUrl ? new URL(session.studioUrl).origin : '';
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [isolatedCertification, setIsolatedCertification] = useState(false);
  const [ready, setReady] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const active = useRef<Session | null>(null);
  const operation = useRef<AbortController | null>(null);
  const switching = useRef(false);
  const handshaken = useRef(false);
  const legacy = useRef(false);
  const [loaded, setLoaded] = useState<{ nonce: string }>();
  const [connection, setConnection] = useState<Connection>('connecting');
  const studioReady = connection === 'ready' || connection === 'legacy';
  const showFrame = studioReady || connection === 'legacy-wait';
  const [packageReady, setPackageReady] = useState(false);
  const [mediaReady, setMediaReady] = useState(false);
  const [templateSet, setTemplateSet] = useState(false);
  const [projectFiles, setProjectFiles] = useState(false);
  const canSaveStudio = !templateSet || projectFiles;
  const changeSerial = useRef(0);
  const [editSerial, setEditSerial] = useState(0);
  const [fullScreen, setFullScreen] = useState(false);
  const [reviewSlot, setReviewSlot] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const change = () => setFullScreen(!!editor.current && document.fullscreenElement === editor.current);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);
  const toggleFullScreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await editor.current?.requestFullscreen();
    } catch { setError('لم يسمح المتصفّح بملء الشاشة. يمكنك الاستمرار هنا.'); }
  };
  const requestStudioSave = () => {
    const current = active.current;
    if (!current || !handshaken.current || !frame.current?.contentWindow || busy || !canSaveStudio ||
        operation.current || switching.current || current.nonce !== session.nonce) return;
    frame.current.contentWindow.postMessage({ type: 'madar.ograf.save.v1', nonce: current.nonce }, origin);
  };
  const [studioDirty, setStudioDirty] = useState(false);
  const dirty = template ? session.source !== JSON.stringify(template) : studioDirty;
  useStudioAutosave({ nonce: session.nonce, revision: session.revision, editSerial, dirty: studioDirty,
    enabled: !template && connection === 'ready' && canSaveStudio && !busy && !error && !developmentUrl, requestSave: requestStudioSave });
  useUnsavedChangesGuard(dirty || busy);
  useEffect(() => {
    if (active.current?.nonce === session.nonce) focusGraphicsSection('design');
  }, [session.nonce]);

  useLayoutEffect(() => {
    if (!dirty && !busy) return;
    graphicsLeave.current = async () => {
      if (operation.current) {
        setError('انتظر تأكيد الخادم قبل مغادرة الاستوديو.');
        return false;
      }
      if (switching.current) return false;
      switching.current = true;
      try {
        return await confirmDialog({ title: 'مغادرة الاستوديو؟',
          message: 'ستفقد أي تعديلات لم تحفظها بعد. هل تريد المتابعة؟',
          confirmLabel: 'مغادرة الاستوديو', cancelLabel: 'البقاء هنا', danger: true, focusCancel: true });
      } finally { switching.current = false; }
    };
    return () => { graphicsLeave.current = null; };
  }, [graphicsLeave, dirty, busy]);

  function activate(next: Session, document?: OgrafTemplateDocument, saved?: GraphicsDraftSummary, unsaved = false) {
    active.current = next;
    handshaken.current = false;
    legacy.current = false;
    setLoaded(undefined);
    setConnection('connecting');
    setStudioDirty(unsaved);
    setEditSerial(0);
    setTemplateSet(!!next.localBytes);
    setProjectFiles(false);
    setPackageReady(false);
    setMediaReady(false);
    setSavedDraft(saved);
    setTemplate(document);
    setSession(next);
  }

  function startBlank(url?: string) {
    activate(starterSession(url), url ? undefined : lowerThird());
  }

  useEffect(() => {
    const request = new AbortController();
    void listGraphicsDrafts(request.signal, query).then(result => {
      if (!request.signal.aborted) {
        const url = approvedOgrafStudioUrl(result.studioUrl ?? developmentUrl, window.location.origin);
        setStudioUrl(url);
        if (!active.current) {
          setError('');
          startBlank(url);
        }
        setIsolatedCertification(!!result.isolatedCertification);
        setPage(result);
        setReady(true);
      }
    }).catch(() => { if (!request.signal.aborted) setError('تعذر تحميل مسودات الجرافيك.'); });
    return () => request.abort();
  }, [query, refresh, developmentUrl]);
  useEffect(() => () => {
    operation.current?.abort();
    active.current = null;
  }, []);

  useEffect(() => {
    if (!session.studioUrl || connection !== 'connecting') return;
    // Loading the editor bundle can take longer than the in-frame handshake.
    const hasLoaded = loaded?.nonce === session.nonce;
    const target = frame.current?.contentWindow;
    const retries = hasLoaded && target ? (acceptsLegacy(session) ? [650, 2500, 6500] : [5500]).map(delay =>
      window.setTimeout(() => {
        const current = active.current;
        if (!handshaken.current && !legacy.current && current?.nonce === session.nonce &&
          frame.current?.contentWindow === target) sendSession(target, current, origin);
      }, delay)) : [];
    const timer = window.setTimeout(() => {
      if (active.current?.nonce === session.nonce && !handshaken.current) setConnection('timeout');
    }, hasLoaded ? 15_000 : 60_000);
    return () => {
      window.clearTimeout(timer);
      retries.forEach(id => window.clearTimeout(id));
    };
  }, [session, connection, loaded, origin]);

  function retryConnection() {
    if (busy || operation.current || switching.current || handshaken.current || active.current !== session ||
        !session.studioUrl || session.studioUrl !== studioUrl) return;
    // No edits have been accepted by this frame. Keep the exact imported bytes or saved revision.
    activate({ ...session, nonce: crypto.randomUUID() }, undefined, savedDraft, studioDirty);
  }

  function connect() {
    const current = active.current;
    const target = frame.current?.contentWindow;
    if (!current || !target || current.nonce !== session.nonce || !origin) return;
    handshaken.current = false;
    legacy.current = false;
    setLoaded({ nonce: current.nonce });
    setConnection('connecting');
    setPackageReady(false);
    setMediaReady(false);
    setProjectFiles(false);
    sendSession(target, current, origin);
  }

  useLayoutEffect(() => {
    if (!origin) return;
    function receive(event: MessageEvent) {
      const current = active.current;
      const target = frame.current?.contentWindow;
      if (!current || !target || event.source !== target || event.origin !== origin || event.data?.nonce !== current.nonce) return;
      if (event.data.type === 'madar.ograf.ready.v1') {
        legacy.current = false;
        handshaken.current = true;
        setConnection('ready');
        setPackageReady(event.data.packageExport === true);
        setMediaReady(event.data.mediaImport === true);
        setTemplateSet(event.data.templateSet === true);
        setProjectFiles(event.data.projectFiles === true);
        return;
      }
      if (!handshaken.current) {
        if (event.data.type === 'madar.ograf.open-failed.v1') {
          legacy.current = false;
          setConnection('failed');
        }
        // A pre-10.1 editor only confirms its nonce on the first edit. Never
        // accept files or enable writes on iframe load or timeout alone.
        if (!legacy.current || event.data.type !== 'madar.ograf.changed.v1' || !acceptsLegacy(current)) return;
        handshaken.current = true;
        setConnection('legacy');
      }
      if (event.data.type === 'madar.ograf.color-result.v1') {
        setError(event.data.ok ? '' : 'اختر طبقة نص أو شكل واحدة غير مقفلة، وتحقق من أن اللون مختلف.');
        return;
      }
      if (event.data.type === 'madar.ograf.save-failed.v1') {
        setError(previous => previous || 'لم يتأكد الحفظ. أعد المحاولة بعد توقّف التعديل وتحقّق من حدّ ٣٢ ميغابايت وإصدار المحرّر.');
        return;
      }
      if (event.data.type === 'madar.ograf.changed.v1') {
        changeSerial.current++;
        setEditSerial(x => x + 1);
        setStudioDirty(true);
        setStatus('تعديلات غير محفوظة');
        return;
      }
      if (switching.current || operation.current) return;
      const serial = changeSerial.current;
      const archive = readOgrafStudioArchive(event, { origin, frame: target, nonce: current.nonce, revision: current.revision });
      if (!archive || archive.kind !== 'project') return;
      // Only editable .ogs bytes may travel on this channel. The server checks the archive and identity.
      const reply = (ok: boolean, revision: number) => target.postMessage({
        type: 'madar.ograf.ack.v1', nonce: current.nonce, baseRevision: current.revision, revision, ok,
      }, origin);
      if (legacy.current && (archive.bytes.byteLength > legacyMaxBytes || new Uint8Array(archive.bytes)[0] === 0x50)) {
        reply(false, current.revision);
        setError('وضع التوافق يحفظ مشروعًا منفردًا حتى ١ ميغابايت. نزّل نسخة محلية واطلب تحديث المحرّر.');
        return;
      }
      const isSet = archive.bytes.byteLength >= 4 && new DataView(archive.bytes).getUint32(0) === 0x504b0304;
      let source: string | undefined;
      try {
        if (!isSet) source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(archive.bytes);
        if (current.revision > 0 && (isSet !== !!current.localBytes ||
            current.source && source && JSON.parse(current.source).id !== JSON.parse(source).id)) {
          reply(false, current.revision);
          setStudioDirty(true);
          setError('تغيّر المشروع داخل المصمّم. نزّل الملف وافتحه كمسودة جديدة لحماية النسخة السابقة.');
          return;
        }
      } catch {
        reply(false, current.revision);
        setError('تعذّرت قراءة ملف المشروع. احتفظ بنسخة محلية وأعد المحاولة.');
        return;
      }
      const request = new AbortController();
      operation.current = request;
      setBusy(true);
      setStatus('جارٍ حفظ المسودة…');
      setError('');
      const save = isSet || archive.bytes.byteLength > 1024 * 1024
        ? saveGraphicsProjectFile(current.id, current.revision, archive.bytes, request.signal)
        : saveGraphicsDraft(current.id, current.revision, source!, request.signal);
      void save.then(saved => {
        if (request.signal.aborted || active.current !== current || frame.current?.contentWindow !== target) return;
        active.current = { ...current, revision: saved.revision, source, localBytes: isSet ? archive.bytes : undefined };
        setSession(active.current);
        setError('');
        rememberSaved(saved);
        reply(true, saved.revision);
        const changed = changeSerial.current !== serial;
        setStudioDirty(changed);
        setStatus(changed ? 'حُفظت النسخة المرسلة. لديك تعديلات أحدث.' : 'حُفظت المسودة في مدار.');
      }).catch((failure: unknown) => {
        if (request.signal.aborted || active.current !== current) return;
        reply(false, current.revision);
        setStatus('');
        setStudioDirty(true);
        setError(failure instanceof ApiError && [400, 403, 409].includes(failure.status) ? failure.message :
          failure instanceof ApiError && failure.status === 413 ? 'يتجاوز الملف حدّ الرفع. نزّل نسخة محلية وقلّل حجم الوسائط.' :
          'لم يؤكد الخادم حفظ المسودة. نزّل نسخة محلية قبل المغادرة.');
      }).finally(() => {
        if (operation.current !== request) return;
        operation.current = null;
        if (!request.signal.aborted) setBusy(false);
      });
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [origin]);

  async function convertSaved() {
    const project = active.current;
    const changeAtOpen = changeSerial.current;
    if (!project?.source || template || studioDirty || busy || !studioReady) return;
    try {
      const result = importStudioLayers(project.source);
      if (document.fullscreenElement === editor.current && editor.current) await document.exitFullscreen();
      const accepted = await confirmDialog({
        title: 'نسخة قابلة للتحرير في مدار',
        confirmLabel: 'فتح النسخة', cancelLabel: 'العودة إلى المشروع',
        focusCancel: !!result.omitted.length,
        message: [
          'سيُنقل ' + result.document.layers.length + ' من طبقات المشهد الرئيسي بالحالة الأولى لمدة ١٠ ثوانٍ. لا تنتقل الحركة أو المؤثرات أو الخطوط المخصصة أو الشيفرة.',
          result.otherScenes ? 'عدد المشاهد الأخرى التي تبقى في الأصل فقط ' + result.otherScenes : '',
          ...result.exclusions.map(({ reason, indices }) => 'طبقات مستبعدة (' + indices.length + ') · ' + reason + ' · ' + indices.join('، ')),
          result.fieldCount ? 'ستصبح الحقول النصية المرتبطة مطلوبة، دون القيم الافتراضية أو شروط الإدخال الأصلية.' : 'النصوص ثابتة. يمكنك اختيار ما يملؤه المحرّر في النسخة.',
          'سيبقى الأصل محفوظًا. افتح المسودة المستقلة لمراجعة مواضع الطبقات وحقولها قبل الحفظ.',
        ].filter(Boolean).join('\n'),
      });
      if (!accepted || active.current !== project) return;
      if (changeSerial.current !== changeAtOpen) { setError('تغيّر المشروع. احفظ آخر تعديل وأعد التحويل.'); return; }
      await select(undefined, result.document);
    } catch (e) { setError(e instanceof SyntaxError || !(e instanceof Error)
      ? 'تعذّرت قراءة المشروع. افتح المشهد الرئيسي واحفظه مجددًا.' : e.message); }
  }
  async function openInStudio() {
    if (!template || dirty || !session.revision || busy || !studioUrl) return;
    const previous = active.current;
    try {
      const { toOgrafStudio } = await import('../../shared/toOgrafStudio');
      const copy = toOgrafStudio(template);
      if (active.current !== previous || !previous) return;
      if (new TextEncoder().encode(copy.source).byteLength > 32 * 1024 * 1024) throw Error();
      if (await confirmDialog({ title: 'فتح نسخة في OGraf Studio',
        message: ['سيبقى الأصل محفوظًا في مدار. راجع الطبقات والحركة في النسخة الجديدة قبل اعتمادها.', ...copy.omitted].join('\n'),
        confirmLabel: 'فتح النسخة', focusCancel: true }) && active.current === previous) {
        await select(undefined, undefined, true, copy.source);
      }
    } catch { setError('تعذّر تحويل التصميم. راجع الطبقات والوسائط ثم أعد المحاولة.'); }
  }

  async function select(id?: string, duplicate?: OgrafTemplateDocument, external = false, externalSource?: string | ArrayBuffer) {
    if (operation.current || switching.current || !ready || (external && !studioUrl)) return;
    switching.current = true;
    const initialChange = changeSerial.current;
    try {
      if (dirty && !await confirmDialog({ title: 'تبديل المسودة', message: 'ستفقد التعديلات غير المحفوظة عند تبديل المسودة. هل تريد المتابعة؟',
        confirmLabel: 'تبديل المسودة', cancelLabel: 'البقاء هنا', danger: true, focusCancel: true })) return;
      const request = new AbortController();
      operation.current = request;
      setBusy(true);
      setStatus('');
      setError('');
      try {
        const saved = id ? await openGraphicsDraft(id, request.signal) : null;
        if (request.signal.aborted) return;
        if (changeSerial.current !== initialChange) {
          setError('وصل تعديل جديد أثناء فتح المسودة. احفظ التغييرات ثم أعد المحاولة.');
          return;
        }
        let document: OgrafTemplateDocument | undefined;
        if (saved) {
          const raw = saved.fileType ? undefined : JSON.parse(saved.source!);
          if (raw?.schemaVersion === 1 && Array.isArray(raw.layers)) document = parseOgrafTemplateDocument(raw);
          else if (!studioUrl) {
            setError('يتطلب تحرير هذه المسودة اتصالًا بمحرّر OGraf. يمكنك تنزيل النسخة المحفوظة من «مسوداتي».');
            return;
          }
        } else if (duplicate) document = { ...duplicate, name: ('نسخة ' + duplicate.name).slice(0, 100) };
        else if (!external) document = lowerThird();
        const next = { id: saved?.id ?? ('graphics-' + crypto.randomUUID()), nonce: crypto.randomUUID(), revision: saved?.revision ?? 0,
          studioUrl: document ? undefined : studioUrl,
          source: document && !duplicate ? JSON.stringify(document) : saved?.source ?? (typeof externalSource === 'string' ? externalSource : undefined),
          localBytes: saved?.localBytes ?? (externalSource instanceof ArrayBuffer ? externalSource : undefined) };
        activate(next, document, saved ?? undefined, !!externalSource);
      } catch {
        if (!request.signal.aborted) setError('لم أتمكن من فتح المسودة. بقي عملك الحالي مفتوحًا.');
      } finally {
        if (operation.current === request) {
          operation.current = null;
          if (!request.signal.aborted) setBusy(false);
        }
      }
    } finally { switching.current = false; }
  }

  async function saveNative(copy = false) {
    if (!template || !ready || switching.current || operation.current) return;
    const request = new AbortController();
    operation.current = request;
    setBusy(true);
    setError('');
    setStatus('جارٍ حفظ المسودة…');
    try {
      const checked = parseOgrafTemplateDocument(copy ? { ...template, name: ('نسخة ' + template.name).slice(0, 100) } : template);
      const source = JSON.stringify(checked);
      const saved = await saveGraphicsDraft(copy ? 'graphics-' + crypto.randomUUID() : session.id, copy ? 0 : session.revision, source, request.signal);
      if (request.signal.aborted) return;
      const next = { ...session, id: saved.id, source, revision: saved.revision };
      active.current = next;
      setSession(next);
      setTemplate(checked);
      rememberSaved(saved);
      setError('');
      setStatus('حُفظت المسودة في مدار.');
    } catch (failure) {
      if (request.signal.aborted) return;
      setStatus('');
      setError(failure instanceof ApiError ? failure.message + (failure.status === 409 ? ' يمكنك حفظ نسخة مستقلة.' : '')
        : failure instanceof TypeError && failure.message.startsWith('حقل غير صالح') ? failure.message
        : 'لم يؤكد الخادم الحفظ. ما زالت تعديلاتك هنا.');
    } finally {
      if (operation.current === request) {
        operation.current = null;
        setBusy(false);
      }
    }
  }

  async function manage(item: GraphicsDraftSummary, change: GraphicsChange) {
    if (operation.current || switching.current) return;
    const close = session.id === item.id && (change.action === 'archive' || change.action === 'trash');
    if (close && dirty) { setError('احفظ تعديلاتك قبل نقل المسودة.'); return; }
    const request = new AbortController();
    operation.current = request;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const changed = await manageGraphicsDraft(item, change, request.signal);
      if (request.signal.aborted) return;
      if (close) startBlank(studioUrl);
      if (change.action === 'duplicate' || change.action === 'restore') setQuery({ page: 1 });
      setStatus(change.action === 'duplicate' ? 'أُنشئت مسودة مستقلة باسم «' + changed.name + '».' : 'تم تحديث «' + changed.name + '».');
    } catch (failure) {
      if (!request.signal.aborted) setError(failure instanceof ApiError && failure.status === 409
        ? failure.message : 'تعذّر تحديث المسودة. راجع الصلاحية وطول التصنيف.');
    } finally {
      if (operation.current === request) {
        operation.current = null;
        setBusy(false);
        setRefresh(value => value + 1);
      }
    }
  }

  const drafts = <section aria-labelledby="graphics-drafts-heading" className="min-w-0 space-y-2 border-t border-slate-200 pt-3">
      <h2 id="graphics-drafts-heading" tabIndex={-1} className="scroll-mt-24 text-base font-bold">مسوداتي في الجرافيك</h2>
      <GraphicsFilters drafts page={page} query={query} setQuery={setQuery} action={action} busy={busy} />
      {page && !page.items.length && <p className="text-sm text-slate-600">لا توجد مسودات تطابق خيارات العرض.</p>}
      <ul aria-label="مسوداتي في الجرافيك" className="divide-y divide-slate-200">
        {page?.items.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <div className="min-w-0 space-y-1">
            <button type="button" className={action + ' max-w-full break-words text-start'}
              disabled={busy || (item.folder ?? 'active') !== 'active'} onClick={() => void select(item.id)}>{item.name} · مراجعة {item.revision}</button>
            <p className="break-words text-xs text-slate-600">{draftStates[item.status ?? 'draft']} · {item.fileType === 'set' ? 'مجموعة قوالب · ' : ''}
              {item.category || 'بلا تصنيف'} · {formatGraphicsDate(item.updatedAt)}</p>
          </div>
          <SavedDraftDownload key={item.revision} item={item} action={action} disabled={busy} refresh={() => setRefresh(value => value + 1)} />
          <GraphicsActions item={item} action={action} busy={busy} canManage onChange={change => void manage(item, change)} />
        </li>)}
      </ul>
    </section>;

  return <section dir="rtl" aria-labelledby="madar-graphics-pilot-title" className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
    <div className={template ? 'studio-workspace theme-fixed' : 'space-y-2'}>
    <header className="studio-action-heading flex flex-wrap items-center justify-between gap-2">
      <div><h1 id="madar-graphics-pilot-title" className={template ? 'no-strap text-lg font-bold' : 'text-lg font-bold'}>{developmentUrl ? 'استوديو الجرافيك التجريبي' : 'استوديو الجرافيك'}</h1>
      </div>
      <GraphicsStudioSections designer reviewer={reviewer} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className={action + ' gap-1'} disabled={busy || !ready} onClick={() => void select(undefined, undefined, !!studioUrl)}>
          <Plus size={17} aria-hidden />مسودة جرافيك جديدة
        </button>
        {studioUrl && template && !!session.revision && <button type="button" className={action} disabled={busy || dirty}
          title={dirty ? 'احفظ التعديلات أولًا' : 'إنشاء نسخة مستقلة'} onClick={() => void openInStudio()}>نسخة في OGraf Studio</button>}
        {studioUrl && <StudioFilePicker key={session.nonce} action={action} disabled={busy || !ready}
          open={source => void select(undefined, undefined, true, source)} error={setError} />}
        {onOpenBreaking && <button type="button" className={action} onClick={onOpenBreaking}>إدارة العواجل وشريط الجرافيك</button>}
      </div>
    </header>
    <section aria-labelledby="graphics-design-heading" className="min-w-0 space-y-2">
    <div className={template ? 'sr-only' : 'flex flex-wrap items-center justify-between gap-2'}>
      <h2 id="graphics-design-heading" tabIndex={-1} className="scroll-mt-24 text-base font-bold">{session.studioUrl ? 'تصميم المشروع في OGraf Studio' : 'تصميم القالب'}</h2>
      {ready && <span className="min-w-0 break-words text-sm text-slate-600">{savedDraft
        ? <><bdi>{savedDraft.name}</bdi> · مراجعة {savedDraft.revision}</> : 'مسودة جديدة'}</span>}
    </div>
    {!ready && (!error ? <p role="status">جارٍ تجهيز مساحة التصميم…</p> :
      <button type="button" className={action} onClick={() => { setError(''); setRefresh(value => value + 1); }}>إعادة تحميل المسودات</button>)}
    {!template && !fullScreen && status && <p role="status" className="text-sm">{status}</p>}
    {!template && !fullScreen && error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {template && <div ref={editor} className="studio-host">
      {fullScreen && <div className="studio-focus-heading">
        <strong>استوديو الجرافيك</strong>
        <GraphicsStudioSections designer reviewer={reviewer} onNavigate={async section => {
          if (section === 'design') {
            editor.current?.querySelector<HTMLInputElement>('.studio-name input')?.focus();
            return;
          }
          await toggleFullScreen();
          focusGraphicsSection(section);
        }} />
        <small>معاينة محلية · خارج الهواء</small>
      </div>}
      {error && <p role="alert">{error}</p>}
      <GraphicsTemplateEditor key={session.nonce} doc={template} tools={tools} dirty={dirty || !session.revision} busy={busy || !ready}
      expanded={fullScreen} onExpand={typeof document !== 'undefined' && document.fullscreenEnabled ? () => void toggleFullScreen() : undefined}
      previewStatus={status || (session.revision ? 'مراجعة ' + session.revision : 'مسودة جديدة')} onReviewSlot={fullScreen ? undefined : setReviewSlot}
      onChange={value => { setTemplate(value); setStatus(session.source === JSON.stringify(value) ? '' : 'تعديلات غير محفوظة'); setError(''); }}
      onSave={copy => void saveNative(copy)} />
    </div>}
    {!template && session.studioUrl && <div ref={editor} className={fullScreen ? "relative flex h-dvh w-screen flex-col gap-1 overflow-auto bg-white p-2" : "relative space-y-2"}>
      {studioUrl !== session.studioUrl && <p role="status" className="text-sm">تغيّرت إعدادات الاستوديو. نزّل تعديلاتك قبل تبديل المشروع.</p>}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {!developmentUrl && <button type="button" className={action + ' gap-2'} disabled={busy || !studioReady || (!studioDirty && !!session.revision) || !canSaveStudio} onClick={requestStudioSave}>
          <Save aria-hidden="true" size={17}/> {templateSet && projectFiles ? 'حفظ المجموعة في مدار' : 'حفظ المشروع في مدار'}
        </button>}
        {(studioReady || !!session.revision) && <StudioDownloads key={session.nonce + ':' + session.revision} action={action} frame={frame} origin={origin}
          session={session} disabled={busy} dirty={studioDirty} templateSet={templateSet} packageReady={packageReady}
          projectFiles={projectFiles} largeProject={savedDraft?.fileType === 'project'} />}
        {typeof document !== 'undefined' && document.fullscreenEnabled && <button type="button" disabled={!studioReady && !fullScreen} className={action + ' gap-2'} onClick={() => void toggleFullScreen()}>
          {fullScreen ? <Minimize2 aria-hidden="true" size={17}/> : <Maximize2 aria-hidden="true" size={17}/>}
          {fullScreen ? 'العودة إلى مساحة العمل' : 'ملء شاشة التصميم'}
        </button>}
        {fullScreen && status && <span role="status">{status}</span>}
        {fullScreen && error && <span role="alert" className="text-rose-700">{error}</span>}
        {!developmentUrl && connection === 'ready' && canSaveStudio && !error && <small className="text-xs text-slate-600">
          {session.revision ? 'حفظ تلقائي بعد توقّف التعديل لخمس ثوانٍ' : 'يبدأ الحفظ التلقائي بعد أول حفظ يدوي'}
        </small>}
        <a className="ms-auto text-xs underline" href={new URL('/madar-source.tar.gz', session.studioUrl).href} target="_blank" rel="noopener noreferrer">مصدر OGraf Studio · AGPL-3.0</a>
      </div>
      {(connection === 'legacy-wait' || connection === 'legacy') && <p role="status" className="text-sm font-semibold">
        وضع التوافق · {connection === 'legacy-wait' ? 'يُتاح الحفظ بعد تأكيد أول تعديل من المحرّر.' : 'احفظ يدويًا بعد التعديل.'} مشروع منفرد حتى ١ ميغابايت.
        {connection === 'legacy-wait' && <button type="button" className={action} onClick={retryConnection}>إعادة الاتصال بالاستوديو</button>}
      </p>}
      {!showFrame && <div className="grid min-h-40 place-items-center gap-2 rounded-lg border border-slate-200 p-4 text-center text-sm">
        {connection === 'connecting' ? <p role="status" className="flex items-center gap-2">
          <LoaderCircle size={18} aria-hidden className="motion-safe:animate-spin" />جارٍ الاتصال بمحرّر OGraf Studio…
        </p> : <>
          <p role="alert" className="text-rose-700">{connection === 'failed'
            ? 'تعذّر فتح هذا التصميم في إصدار OGraf Studio المتصل. لم تُعدّل المسودة الأصلية.'
            : loaded?.nonce !== session.nonce ? 'طال تحميل الاستوديو. تحقّق من الاتصال ثم أعد المحاولة.'
            : 'لم يؤكّد محرّر OGraf Studio جاهزيته. إذا تكرّر ذلك، اطلب تحديث خدمة المحرّر لتطابق إصدار مدار.'}</p>
          {connection === 'timeout' && loaded?.nonce === session.nonce && studioUrl === session.studioUrl &&
            acceptsLegacy(session) && <button type="button" className={action} disabled={busy} onClick={() => {
              if (handshaken.current || active.current !== session) return;
              legacy.current = true;
              setConnection('legacy-wait');
            }}>فتح وضع التوافق</button>}
          {studioUrl === session.studioUrl && <button type="button" className={action + ' gap-2'} disabled={busy} onClick={retryConnection}>
            <RefreshCw size={16} aria-hidden />إعادة الاتصال بالاستوديو
          </button>}
        </>}
      </div>}
      {packageReady && <div className="max-h-[42dvh] shrink-0 overflow-auto text-sm">
        {mediaReady && studioReady && !developmentUrl && origin && <StudioLibraryImport
          key={session.nonce + ':' + session.revision} frame={frame} origin={origin} nonce={session.nonce}
          revision={session.revision} busy={busy} />}
        <GraphicsMaterial key={session.nonce} onColor={busy ? undefined : color => {
          setError('');
          frame.current?.contentWindow?.postMessage({ type: 'madar.ograf.color.v1',
            nonce: session.nonce, revision: session.revision, color }, origin);
        }} textureNotice="نزّل الصورة لإضافتها كطبقة في المحرّر. للفيديو المتحرّك حدّد العنصر ثم اختر Media من التعبئة، واختر Clip لاستيراد المقطع." />
      </div>}
      <iframe key={session.nonce} ref={frame} src={session.studioUrl} title="محرر OGraf Studio"
        sandbox="allow-same-origin allow-scripts" referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'"
        className={!showFrame ? "invisible absolute inset-0 h-full w-full" : fullScreen ? "w-full min-h-0 flex-1" : "h-[78dvh] min-h-96 w-full rounded-lg border border-slate-200"} onLoad={connect} />
      {studioReady && <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={action} disabled={busy || studioDirty || templateSet || !session.source || !session.revision}
          aria-describedby="graphics-conversion-hint" onClick={() => void convertSaved()}>تحويل إلى قالب مدار</button>
        <span id="graphics-conversion-hint" className="text-sm text-slate-700">{templateSet ? 'استخرج قالبًا منفردًا للتحويل.' : studioDirty || !session.source || !session.revision
          ? 'احفظ المشروع أولًا لتحويله.' : 'راجع الطبقات قبل فتح نسخة مستقلة. يبقى المشروع الأصلي محفوظًا.'}</span>
      </div>}
      {studioUrl && !fullScreen && <details className="text-sm text-slate-700">
        <summary className="w-fit cursor-pointer py-3 font-bold">القوالب السابقة</summary>
        <div className="flex flex-wrap items-center gap-2">
          <p>تُفتح قوالب مدار السابقة من «مسوداتي» بصيغتها الأصلية. يمكنك أيضًا بدء مسودة مستقلة بالمحرّر السابق.</p>
          <button type="button" className={action} disabled={busy} onClick={() => void select()}>مسودة بالمحرّر السابق</button>
        </div>
      </details>}
    </div>}
    </section>
    </div>
    <p className="text-sm text-slate-700">الحفظ خاص بك. لا يُتاح القالب للمحرّر إلا بعد التصديق والاعتماد، ولا يُرسل إلى البث.</p>
    <GraphicsStudioWorkflow action={action} reviewer={reviewer} drafts={drafts} reviewSlot={reviewSlot}
      onDuplicate={busy || !ready ? undefined : document => void select(undefined, document)}
      onRefresh={() => setRefresh(value => value + 1)}
      draft={busy || dirty || savedDraft?.fileType || (!template && (!studioReady || (!developmentUrl && !isolatedCertification))) ? undefined : savedDraft} />
    {isMidone && <MidoneCgPreviewStage template={template} />}
  </section>;
}
