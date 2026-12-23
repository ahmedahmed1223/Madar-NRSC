import { EyeOff, LogOut, Pencil } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiFetch } from '../../services/http';
import { Modal } from '../common/Modal';
import { CgError, CgFields, CgIconButton, cgAir, cgPrimary, cgRow } from './CgControls';
import { bridgePath, cgCommand, type CgField, useCgCommand } from './cgApi';
import { CgUrgentExitTimer } from './CgUrgentExitTimer';
import { timerClock, timerTimestamp, staleScene } from './cgUrgentTimer';

type Scene = { layer: number; key: string; name: string; at: number; hideAt: number; source: string; by: string; text?: string | null };
export type CgUrgentAir = { layer: number; templateKey: string; tracked: Scene | null; lastReadAt: number; freshUntil: number; bridgeNowMs?: number };

export const airReadingIsFresh = (data?: CgUrgentAir, now = data?.bridgeNowMs ?? Date.now()) =>
  Boolean(data && data.lastReadAt > 0 && data.freshUntil > now);

const matchesTemplate = (plan: { layer: number; templateKey: string } | undefined | null, scene: Pick<Scene, 'layer' | 'key'>) =>
  plan?.layer === scene.layer && plan.templateKey?.toLowerCase() === scene.key.toLowerCase();

const actions = [
  { id: 'text', label: 'تصحيح النص على الهواء', icon: Pencil, confirm: 'تأكيد تصحيح النص' },
  { id: 'hide', label: 'إخفاء العاجل', icon: EyeOff, confirm: 'تأكيد الإخفاء' },
  { id: 'exit', label: 'إنهاء العاجل بحركة القالب', icon: LogOut, confirm: 'تأكيد الإنهاء' },
] as const;
type Action = typeof actions[number]['id'];
type Values = Record<string, string>;
type TextField = Omit<CgField, 'maxLength'> & { maxLength: number | null; lastKnownValue: string };
type TextChange = { name: string; label: string; value: string };
type TextPlan = { layer: number; templateKey: string; fields: TextField[]; changes?: TextChange[] | null; review?: string | null };
type TextResult = { plan?: TextPlan | null; accepted?: boolean | null };
type RemovalResult = { preview?: { layer: number; templateKey: string; operation: string; review: string; expiresAt: number } | null; sent?: boolean | null };
type Review = { values: Values; changes: TextChange[]; token: string } | { token: string; expiresAt: number };

// Cinegy's Get-WebAirTextField returns a 160-character prefix plus "..." for long values.
// It must never be copied into the editable form as a complete replacement.
const excerpt = (text: string) => text.length === 163 && text.endsWith('...');
const initialValue = (field: TextField) => excerpt(field.lastKnownValue) ? '' : field.lastKnownValue;
const readbackUnavailable = 'قَبِل الجسر التصحيح، لكن تعذّرت قراءة النص بعد التصحيح. حدّث حالة العرض.';

const sceneChanged = 'تغيّر العرض. أعد المراجعة.';
const uncertain = 'جارٍ التحقق من النتيجة.';
function controlError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'cg_uncertain') return uncertain;
    if (error.code === 'cg_verify_first') return 'حدّث حالة العرض قبل إصدار مراجعة جديدة.';
    if (error.status === 403) return 'لا يسمح الجسر بهذا الإجراء للمشغّل الحالي أو للطبقة الحالية.';
    if (error.code === 'cg_clock_stale' || error.code === 'integration_expiry_invalid') return error.message;
    if (error.code === 'integration_expired') return 'انتهت مهلة أمر البث. حدّث الحالة وافتح مراجعة جديدة.';
    if (error.code === 'live_text_managed') return 'الجسر يدير هذا المشهد ضمن تشغيل آخر. تصحيح النص غير متاح حاليًا.';
    if (error.code === 'live_text_no_fields') return 'لا توجد حقول نصية قابلة للتصحيح في المشهد الحالي.';
    if (error.code?.startsWith('live_text_') && !error.code.endsWith('_unverified')) return error.message;
    if (error.code?.endsWith('_unverified') || error.code === 'layer_removal_ambiguous') return 'تعذّر التحقق من هوية المشهد الحالي في الجسر.';
    if (error.code?.endsWith('_stale') || error.status === 409) return sceneChanged;
  }
  return error instanceof Error ? error.message : 'تعذّر إتمام العملية.';
}

export const trackedSceneKey = (scene: Scene) => JSON.stringify([scene.layer, scene.key.toLowerCase(), scene.at]);
export const getTrackedUrgent = (data?: CgUrgentAir) => data?.tracked && data.tracked.layer === data.layer
  && data.tracked.key?.toLowerCase() === data.templateKey?.toLowerCase() ? data.tracked : undefined;

const elapsedClock = (milliseconds: number) => {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
};

export function CgUrgentOnAir({ stationId, stationName, scene, fresh, now, clockOffset, canEdit, canAir, activeRun, blocked, refresh, textRefresh, verifyManual, fallbackTitle, fallbackLabel }: {
  stationName: string;
  clockOffset: number;
  textRefresh?: number;
  stationId: string; scene: Scene; fresh: boolean; now: number; canEdit: boolean; canAir: boolean;
  fallbackTitle?: string; fallbackLabel?: string;
  verifyManual?: (signal?: AbortSignal) => Promise<void>;
  activeRun: boolean; blocked: boolean; refresh: () => Promise<unknown>;
}) {
  // Only the bridge can associate a screen excerpt with an observed scene.
  // A correction may change this copy without replacing the layer or its start time.
  const copy = typeof scene.text === 'string' ? scene.text.trim() : '';
  const [inspection, setInspection] = useState<{ copy: string; fields: TextField[] }>();
  const setAirFields = useCallback((fields: TextField[]) => setInspection({ copy, fields }), [copy]);
  const airFields = canEdit && inspection?.copy === copy ? inspection.fields : [];
  const [readingText, setReadingText] = useState(false);
  const [textNotice, setTextNotice] = useState('');
  const [action, setAction] = useState<Action>();
  const [fields, setFields] = useState<TextField[]>([]);
  const [values, setValues] = useState<Values>({});
  const [review, setReview] = useState<Review>();
  const [timerDeadline, setTimerDeadline] = useState<number>();
  const operation = useCgCommand();
  const ready = canEdit && canAir && !activeRun && !blocked;
  const active = actions.find(item => item.id === action);
  const expiresAt = review && 'expiresAt' in review ? review.expiresAt : undefined;
  const reviewExpired = expiresAt !== undefined && expiresAt <= now;
  const target = trackedSceneKey(scene);
  const verify = useCallback(async (signal?: AbortSignal) => {
    if (verifyManual) return verifyManual(signal);
    const data = await apiFetch<CgUrgentAir>(bridgePath(stationId, '/urgent/on-air'), { cache: 'no-store', signal });
    const latest = getTrackedUrgent(data);
    // A stale reading may still identify the intended layer. The bridge's inspect/preview
    // operation supplies the fresh, action-specific proof for that scene.
    if ((latest && trackedSceneKey(latest) !== target) || (!latest && (data?.tracked || airReadingIsFresh(data)))) {
      throw staleScene();
    }
  }, [stationId, target, verifyManual]);
  const valid = useRef(false);
  const tokenGeneration = useRef(0);
  const applyInFlight = useRef(false);
  valid.current = ready;
  useEffect(() => () => { valid.current = false; tokenGeneration.current++; }, []);
  useEffect(() => {
    if (!canEdit || !canAir || activeRun || reviewExpired) {
      tokenGeneration.current++;
      setAction(undefined);
      setReview(undefined);
    }
  }, [activeRun, canAir, canEdit, reviewExpired]);

  const request = (work: (current: () => boolean) => Promise<void>, applying = false) => operation.run(async () => {
    const generation = ++tokenGeneration.current;
    applyInFlight.current = applying;
    const current = () => valid.current && generation === tokenGeneration.current;
    try {
      await verify();
      if (current()) await work(current);
    } catch (error) {
      if (current()) {
        // The bridge checks isolation before writing, including on apply. Keep the
        // operator's edits on that explicit refusal, but never reuse the review.
        const retainDraft = action === 'text' && fields.length && error instanceof ApiError &&
          (error.code === 'live_text_conflict' || (!applying &&
            ['live_text_invalid', 'live_text_required', 'live_text_too_long', 'live_text_busy'].includes(error.code ?? '')));
        if (!retainDraft) setAction(undefined);
        setReview(undefined);
        throw new Error(applying && (!(error instanceof ApiError) || error.code === 'cg_uncertain') ? uncertain : controlError(error));
      }
    } finally {
      try { await refresh(); } finally { applyInFlight.current = false; }
    }
  });
  const path = '/urgent/layers/' + scene.layer;

  useEffect(() => {
    setInspection(undefined);
    setReadingText(false);
    // The public excerpt is already filtered by the bridge. A viewer must
    // never need the edit-only inspect endpoint to read the current headline.
    if (!canEdit || activeRun || copy) {
      setTextNotice('');
      return;
    }
    const controller = new AbortController();
    const generation = tokenGeneration.current;
    const expected = { key: scene.key, layer: scene.layer };
    const current = () => !controller.signal.aborted && generation === tokenGeneration.current;
    let retry: number | undefined;
    let attempts = 0;
    const inspect = async () => {
      if (!current()) return;
      if (document.hidden) {
        document.addEventListener('visibilitychange', inspect, { once: true });
        return;
      }
      setReadingText(true);
      try {
        const { plan } = await apiFetch<TextResult>(bridgePath(stationId, path + '/text'), {
          method: 'POST', json: { action: 'inspect' }, signal: controller.signal,
        });
        if (!current() || !matchesTemplate(plan, expected)) return;
        if (plan?.fields?.some(field => field.lastKnownValue?.trim())) {
          setAirFields(plan.fields);
          setTextNotice('');
          return;
        }
      } catch (error) {
        if (error instanceof ApiError && error.status < 500 && error.status !== 429 &&
          !['live_text_unverified', 'live_text_busy', 'bridge_busy'].includes(error.code ?? '')) return;
      } finally {
        if (!controller.signal.aborted) setReadingText(false);
      }
      // Retry this read alone. Never replay a preview, correction, or command.
      const delay = [5000, 15000, 30000][attempts++];
      if (current() && delay) retry = window.setTimeout(inspect, delay);
    };
    void inspect();
    return () => {
      controller.abort();
      window.clearTimeout(retry);
      document.removeEventListener('visibilitychange', inspect);
    };
  }, [activeRun, canEdit, copy, path, scene.key, scene.layer, stationId, setAirFields, textRefresh]);

  function open(next: Action) {
    setAction(next);
    setFields([]);
    setReview(undefined);
    if (next === 'text') {
      void request(async current => {
        const result = await cgCommand<TextResult>(stationId, path + '/text', { action: 'inspect' });
        const plan = result?.plan;
        if (!matchesTemplate(plan, scene) || !plan?.fields.length) throw staleScene();
        await verify();
        if (!current()) return;
        setAirFields(plan.fields);
        setTextNotice('');
        setFields(plan.fields);
        setValues(Object.fromEntries(plan.fields.map(field => [field.name, initialValue(field)])));
      });
      return;
    }
    void request(async current => {
      const result = await cgCommand<RemovalResult>(stationId, path + '/removal', { action: 'preview', operation: next });
      const plan = result?.preview;
      if (!matchesTemplate(plan, scene) || plan?.operation !== next || !plan.review || plan.expiresAt <= Date.now() + clockOffset) throw staleScene();
      await verify();
      if (current()) setReview({ token: plan.review, expiresAt: plan.expiresAt });
    });
  }

  const changed = Object.fromEntries(fields.filter(field => values[field.name] !== initialValue(field))
    .map(field => [field.name, values[field.name] ?? '']));
  function previewText() {
    if (!ready || operation.busy || !Object.keys(changed).length) return;
    setReview(undefined);
    void request(async current => {
      const result = await cgCommand<TextResult>(stationId, path + '/text', { action: 'preview', values: changed });
      const plan = result?.plan;
      if (!matchesTemplate(plan, scene) || !plan?.review || !plan.changes?.length ||
          plan.changes.length !== Object.keys(changed).length ||
          Object.entries(changed).some(([name, value]) => !plan.changes?.some(change => change.name === name && change.value === value)
            || plan.fields.find(field => field.name === name)?.lastKnownValue !== fields.find(field => field.name === name)?.lastKnownValue)) {
        throw staleScene();
      }
      await verify();
      if (current()) setReview({ token: plan.review, values: changed, changes: plan.changes });
    });
  }

  function apply() {
    if (!ready || !canAir || !review || !action || (expiresAt !== undefined && expiresAt <= Date.now() + clockOffset)) return;
    setReview(undefined);
    void request(async current => {
      if (expiresAt !== undefined && expiresAt <= Date.now() + clockOffset) throw staleScene();
      if (action === 'text' && 'values' in review) {
        const result = await cgCommand<TextResult>(stationId, path + '/text', { action: 'apply', values: review.values, review: review.token });
        if (result?.accepted !== true) throw new ApiError(502, uncertain, 'cg_uncertain');
        // Acceptance is not proof of the current text. Re-read the same layer,
        // without replaying apply, and never substitute the operator's proposal.
        if (!current()) return;
        try {
          const { plan } = await cgCommand<TextResult>(stationId, path + '/text', { action: 'inspect' });
          if (!matchesTemplate(plan, scene) || !plan?.fields.length) throw staleScene();
          await verify();
          if (!current()) return;
          setAirFields(plan.fields);
          const differs = review.changes.some(change => {
            const read = plan.fields.find(field => field.name === change.name)?.lastKnownValue;
            return read === undefined || (excerpt(read) ? !change.value.startsWith(read.slice(0, 160)) : read !== change.value);
          });
          setTextNotice(differs ? 'النص الذي أعاده الجسر يختلف عن التصحيح. راجع المعروض قبل أي إجراء آخر.'
            : 'قَبِل الجسر التصحيح. تحقّق من ظهوره على الهواء.');
        } catch {
          if (!current()) return;
          setAirFields([]);
          setTextNotice(readbackUnavailable);
        }
      } else {
        const result = await cgCommand<RemovalResult>(stationId, path + '/removal', { action: 'apply', operation: action, review: review.token });
        if (result?.sent !== true) throw new ApiError(502, uncertain, 'cg_uncertain');
      }
      setAction(undefined);
    }, true);
  }

  const shownAt = timerTimestamp(scene.at);
  const scheduledAt = timerDeadline ?? timerTimestamp(scene.hideAt);
  const elapsed = scheduledAt !== undefined && scheduledAt <= now;
  useEffect(() => {
    if (elapsed && (!timerDeadline || !fresh)) void refresh();
  }, [elapsed, refresh, timerDeadline, fresh]);

  const visibleFields = !activeRun ? airFields.filter(field => field.lastKnownValue?.trim()) : [];
  const reviewTitle = visibleFields.find(field => field.name.toLowerCase() === 'title')?.lastKnownValue
    || visibleFields[0]?.lastKnownValue || copy || fallbackTitle;
  return <div className="space-y-2">
    {visibleFields.length > 0 ? <dl aria-label="نص العاجل المعروض" className="space-y-1">
      {visibleFields.map(field => <div key={field.name}>
        <dt className="text-xs text-slate-600">{field.label || field.name}</dt>
        <dd dir="auto" className="whitespace-pre-wrap break-words font-semibold">{field.lastKnownValue}</dd>
      </div>)}
    </dl> : !activeRun && copy && textNotice !== readbackUnavailable ? <dl aria-label="نص العاجل المعروض">
      <dt className="text-xs text-slate-600">{fresh ? 'نص العاجل من الجسر' : 'آخر نص رصده الجسر'}</dt>
      <dd dir="auto" className="whitespace-pre-wrap break-words font-semibold [unicode-bidi:plaintext]">{copy}</dd>
    </dl> : !textNotice && fallbackTitle ? <div>
      <p className="text-xs text-slate-600">{fallbackLabel}</p>
      <p dir="auto" className="break-words font-semibold">{fallbackTitle}</p>
    </div> : !activeRun && !textNotice && <p className="text-sm text-slate-600">
      {readingText ? 'جارٍ قراءة نص العاجل…' : 'لم يُرجع الجسر نص العاجل. حدّث حالة العرض.'}
    </p>}
    <dl className="flex min-w-0 flex-wrap items-start gap-x-5 gap-y-2 border-t border-slate-200 pt-2">
      <div>
        <dt className="text-xs text-slate-600">الطبقة</dt>
        <dd className="text-sm font-semibold tabular-nums"><bdi>{scene.layer}</bdi></dd>
      </div>
      <div className="min-w-0 flex-1">
        <dt className="text-xs text-slate-600">القالب المتتبّع</dt>
        <dd className="text-sm font-semibold [overflow-wrap:anywhere]"><bdi>{scene.name || scene.key}</bdi></dd>
      </div>
    </dl>
    {shownAt && <div className="flex flex-wrap items-baseline gap-x-3 text-sm">
      <p>وقت العرض <time dateTime={new Date(shownAt).toISOString()}><bdi>{timerClock(shownAt)}</bdi></time></p>
      {fresh && <p role="timer" aria-label="مدة عرض العاجل">مدة العرض <bdi dir="ltr">{elapsedClock(now - shownAt)}</bdi></p>}
    </div>}
    {scheduledAt && !timerDeadline && <p className="text-sm">
      {elapsed ? 'بانتظار التحقق من الخروج' : <>الموعد المجدول <time dateTime={new Date(scheduledAt).toISOString()}><bdi>{timerClock(scheduledAt)}</bdi></time>
        {fresh && <> · <bdi role="timer" aria-label="الوقت المتبقي للعاجل" dir="ltr">{elapsedClock(scheduledAt - now + 999)}</bdi></>}</>}
    </p>}
    {!activeRun && <div className={cgRow} role="group" aria-label="التحكم في العاجل المعروض">
      {canEdit && <CgUrgentExitTimer stationId={stationId} stationName={stationName} layer={scene.layer} templateKey={scene.key} shownAt={shownAt} fresh={fresh} clockOffset={clockOffset}
        verifyTarget={verify} statusKnown canAir={canAir} blocked={blocked || operation.busy || !!action} refresh={refresh}
        onDeadline={setTimerDeadline} />}
      {actions.map(item => <CgIconButton key={item.id} icon={item.icon} label={item.label}
        tone={item.id === 'text' ? 'signal' : 'danger'} disabled={!ready || operation.busy} onClick={() => open(item.id)} />)}
    </div>}
    {textNotice && <p role="status" className="text-sm font-semibold">{textNotice}</p>}
    {!action && <CgError error={operation.error} />}
    <Modal isOpen={Boolean(active && canEdit && canAir && !activeRun && !reviewExpired)} maxWidth="lg"
      title={active?.label ?? 'التحكم بالعاجل'} subtitle={'الطبقة ' + scene.layer + ' · ' + (scene.name || scene.key)}
      onClose={() => {
        if (applyInFlight.current) return;
        tokenGeneration.current++;
        setAction(undefined);
        setReview(undefined);
      }}>
      <div className="space-y-3 text-sm">
        <p><strong>المحطة المستهدفة · <bdi>{stationName}</bdi></strong> · القالب <bdi>{scene.key}</bdi>
          {shownAt && <> · بدأ العرض <time dateTime={new Date(shownAt).toISOString()}>{timerClock(shownAt)}</time></>}
          {scheduledAt && <> · موعد الخروج <time dateTime={new Date(scheduledAt).toISOString()}>{timerClock(scheduledAt)}</time>
            {(!fresh || elapsed) && ' · بانتظار التحقق من الخروج'}</>}
        </p>
        {reviewTitle && <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
          <p className="text-xs text-slate-600">{visibleFields.length || copy ? 'آخر نص أبلغ عنه الجسر' : fallbackLabel || 'العاجل المستهدف'}</p>
          <p dir="auto" className="wrap-anywhere font-semibold">{reviewTitle}</p>
        </div>}
        {operation.busy && <p role="status">جارٍ التحقق من المشهد…</p>}
        <CgError error={operation.error} />
        {action === 'text' && !!fields.length && <form className="space-y-3" onSubmit={event => { event.preventDefault(); previewText(); }}>
          <p>تظهر القيم الأخيرة المعروفة للجسر. سيُرسل الجسر الحقول التي تغيّرها فقط.</p>
          <fieldset disabled={operation.busy}>
            {fields.filter(field => excerpt(field.lastKnownValue)).map(field => <p key={field.name} className="mb-2 text-amber-800">
              {field.label || field.name} · معاينة مختصرة. اكتب النص البديل كاملًا أو اترك الحقل فارغًا للإبقاء عليه.
            </p>)}
            <CgFields expanded fields={fields.map(field => ({ ...field, label: field.label || field.name,
              required: field.required && Object.hasOwn(changed, field.name), maxLength: field.maxLength || undefined }))}
              values={values} onChange={next => { setValues(next); setReview(undefined); operation.clearError(); }} />
          </fieldset>
          <button type="submit" className={cgPrimary} disabled={!ready || operation.busy || !Object.keys(changed).length}>مراجعة التصحيح</button>
        </form>}
        {review && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
          {'changes' in review ? <dl>{review.changes.map(change => <div className="break-words" key={change.name}>
            <dt className="font-semibold">{change.label}</dt><dd dir="auto">{change.value || 'حقل فارغ'}</dd>
          </div>)}</dl> : <p>{action === 'exit' ? 'سينهي الجسر العرض بحركة خروج القالب.' : 'سيخفي الجسر المشهد من الطبقة.'}</p>}
          <button type="button" className={cgAir} disabled={!ready || !canAir || operation.busy} onClick={apply}>{active?.confirm}</button>
        </div>}
      </div>
    </Modal>
  </div>;
}
