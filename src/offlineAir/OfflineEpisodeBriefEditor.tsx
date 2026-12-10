import { useState, type Ref } from 'react';
import { OFFLINE_EPISODE_BRIEF_FIELD_LIMIT, OFFLINE_EPISODE_DRAFT_LIMIT, offlineEpisodeBriefSchema, type OfflineAirPacket, type OfflineEpisodeBrief } from '../shared/offlineAir';
import type { EntityRow } from '../shared/collections';
import { plainText } from '../shared/bulletins';
import { episodeScript, matchesReviewedEpisodeScripts, sameEpisodeScriptDrafts, type OfflineScriptDraft } from './OfflineScriptDrafts';
import {
  acquireOfflineDraftLease, OfflineDraftHttpError, readOfflineDraftTarget, releaseOfflineDraftLease, submitOfflineDraft, type RemoteDraftRow,
} from './offlineDraftTransport';

const fields = [
  { key: 'idea', label: 'فكرة الحلقة' },
  { key: 'angle', label: 'الزاوية' },
  { key: 'message', label: 'الرسالة الأساسية' },
  { key: 'audience', label: 'الجمهور المستهدف' },
  { key: 'sources', label: 'مصادر البحث' },
] as const;
type ReviewGuard = { assertCurrent: () => Promise<void>; finish: () => void };

export function OfflineEpisodeBriefEditor({ packet, baseline, baseV, draft, scriptDrafts, detailsRef, onSave, beginReview }: {
  packet: OfflineAirPacket;
  baseline: OfflineEpisodeBrief;
  baseV: number;
  draft: OfflineEpisodeBrief | null;
  scriptDrafts: readonly OfflineScriptDraft[];
  detailsRef: Ref<HTMLDetailsElement>;
  onSave: (brief: OfflineEpisodeBrief | null) => Promise<void>;
  beginReview: (reviewed: OfflineEpisodeBrief, scripts: readonly OfflineScriptDraft[]) => ReviewGuard;
}) {
  const [values, setValues] = useState({ ...baseline, ...draft });
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<{ current: OfflineEpisodeBrief; row: RemoteDraftRow; patch: OfflineEpisodeBrief; scripts: readonly OfflineScriptDraft[] } | null>(null);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const changedSinceSave = fields.some(({ key }) => (values[key] ?? '') !== (draft?.[key] ?? baseline[key] ?? ''));
  const localChanged = !!review && (review.patch !== draft || !sameEpisodeScriptDrafts(review.scripts, scriptDrafts));
  const oversized = scriptDrafts.length > OFFLINE_EPISODE_DRAFT_LIMIT;
  const combined = scriptDrafts.length > 0;
  const id = packet.show.id;
  const scope = { userId: packet.userId, dbId: packet.dbId };

  function invalidateReview() {
    setReview(null);
    setConsent(false);
    setError('');
    setNotice('');
  }

  async function readCurrent() {
    const row = await readOfflineDraftTarget(scope, 'episodes', id);
    const brief = offlineEpisodeBriefSchema.safeParse(row.d.brief ?? {});
    if (!brief.success) throw new Error('تعذّر التحقق من موجز الخادم. افتح الحلقة لمراجعته.');
    return { current: brief.data, row };
  }

  function matchesSaved(data: Awaited<ReturnType<typeof readCurrent>>, patch: OfflineEpisodeBrief, scripts: readonly OfflineScriptDraft[]) {
    return data.row.v > baseV && fields.every(({ key }) => patch[key] === undefined || data.current[key] === patch[key]) &&
      matchesReviewedEpisodeScripts(data.row, scripts);
  }

  function showVerified(scripts: readonly OfflineScriptDraft[]) {
    setNotice(scripts.length ? 'الموجز والنصوص المراجعة موجودة على الخادم.' : 'حقول الموجز المراجعة موجودة على الخادم.');
  }

  async function save() {
    if (!changedSinceSave || busy) return;
    const patch: OfflineEpisodeBrief = {};
    for (const { key } of fields) {
      if ((values[key] ?? '') !== (baseline[key] ?? '')) patch[key] = values[key] ?? '';
    }
    invalidateReview();
    setBusy(true);
    try {
      await onSave(Object.keys(patch).length ? patch : null);
      setNotice('حُفظ موجز الإعداد على هذا الجهاز.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذّر حفظ الموجز على الجهاز.');
    } finally { setBusy(false); }
  }

  async function compare() {
    if (!draft || changedSinceSave || busy || oversized) return;
    invalidateReview();
    setBusy(true);
    try {
      const row = await readCurrent();
      if (matchesSaved(row, draft, scriptDrafts)) showVerified(scriptDrafts);
      else setReview({ ...row, patch: draft, scripts: scriptDrafts });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذّرت مقارنة موجز الخادم.');
    } finally { setBusy(false); }
  }

  async function apply() {
    if (!review || !consent || review.row.v !== baseV || busy || changedSinceSave || localChanged || oversized) return;
    let local: ReviewGuard | undefined;
    let lease: EntityRow | undefined;
    setBusy(true);
    setError('');
    setConsent(false);
    try {
      local = beginReview(review.patch, review.scripts);
      lease = await acquireOfflineDraftLease(scope, 'episodes', id, local.assertCurrent);
      await local.assertCurrent();
      try {
        await submitOfflineDraft(scope, {
          collection: 'episodes', id, baseV, lockV: lease.v, brief: review.patch,
          ...(review.scripts.length ? { segments: review.scripts.map(({ segmentId, script }) => ({ segmentId, script })) } : {}),
        });
        setNotice(review.scripts.length ? 'حُفظ الموجز والنصوص معًا على الخادم.' : 'حُفظ موجز الإعداد على الخادم.');
      } catch (cause) {
        if (cause instanceof OfflineDraftHttpError && cause.status < 500) throw cause;
        await local.assertCurrent();
        const row = await readCurrent().catch(() => null);
        await local.assertCurrent();
        if (!row || !matchesSaved(row, review.patch, review.scripts)) throw new Error('تعذّر تأكيد الحفظ. أعد المقارنة مع الخادم.');
        showVerified(review.scripts);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذّر تطبيق موجز الإعداد.');
    } finally {
      setReview(null);
      try {
        if (lease) await releaseOfflineDraftLease(scope, lease);
      } catch {
        setError(previous => [previous, 'لم يُؤكد رفع القفل. راجع حالة التحرير قبل المحاولة مجددًا.'].filter(Boolean).join(' '));
      } finally {
        local?.finish();
        setBusy(false);
      }
    }
  }

  return <details ref={detailsRef} className="offline-episode-brief">
    <summary>موجز إعداد الحلقة</summary>
    <section aria-label="موجز إعداد الحلقة">
      <p>احفظ تعديلات الموجز على هذا الجهاز، ثم قارنها بنسخة الخادم عند عودة الاتصال.</p>
      {fields.map(({ key, label }) => <label key={key}>
        {label}
        <textarea value={values[key] ?? ''} onChange={event => {
          const value = event.currentTarget.value;
          setValues(current => ({ ...current, [key]: value }));
          invalidateReview();
        }} rows={2} maxLength={OFFLINE_EPISODE_BRIEF_FIELD_LIMIT} disabled={busy} />
      </label>)}
      <button type="button" disabled={busy || !changedSinceSave} onClick={() => void save()}>حفظ الموجز على الجهاز</button>
      <button type="button" disabled={busy || !draft || changedSinceSave || oversized} onClick={() => void compare()}>
        {combined ? 'مقارنة الموجز والنصوص مع الخادم' : 'مقارنة موجز الخادم'}
      </button>
      {oversized && <p role="alert">يتجاوز عدد النصوص {OFFLINE_EPISODE_DRAFT_LIMIT} فقرة في المراجعة الواحدة. تبقى المسودات على الجهاز.</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {review && <section aria-label="مقارنة موجز إعداد الحلقة">
        <h2>{review.scripts.length ? 'مراجعة الموجز والنصوص' : 'مراجعة التعديلات'}</h2>
        {fields.filter(({ key }) => review.patch[key] !== undefined).map(({ key, label }) => <div className="offline-brief-change" key={key}>
          <h3>{label}</h3>
          <div><p>الموجز على الخادم</p><pre>{review.current[key] || 'فارغ'}</pre></div>
          <div><p>المسودة على الجهاز</p><pre>{review.patch[key] || 'فارغ'}</pre></div>
        </div>)}
        {review.scripts.map(({ segmentId, script }) => <div className="offline-brief-change" key={segmentId}>
          <h3>{packet.show.segments.find(segment => segment.id === segmentId)?.title || 'نص الفقرة'}</h3>
          <div><p>النص على الخادم</p><pre>{plainText(episodeScript(review.row, segmentId) ?? '') || 'فارغ'}</pre></div>
          <div><p>النص على الجهاز</p><pre>{plainText(script) || 'فارغ'}</pre></div>
        </div>)}
        {localChanged ? <p role="alert">تغيّرت المسودات المحلية. أعد المقارنة قبل التطبيق.</p>
          : review.row.v !== baseV ? <p role="alert">تغيّرت نسخة الحلقة منذ التنزيل. بقيت المسودات محفوظة على الجهاز.</p> : <>
            <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} disabled={busy} />
              {review.scripts.length ? 'راجعت الموجز والنصوص وأوافق على حفظها معًا' : 'راجعت الحقول المعدّلة وأوافق على حفظها'}
            </label>
            <button type="button" disabled={busy || !consent} onClick={() => void apply()}>
              {review.scripts.length ? 'تطبيق الموجز والنصوص على الخادم' : 'تطبيق موجز الإعداد على الخادم'}
            </button>
          </>}
      </section>}
    </section>
  </details>;
}
