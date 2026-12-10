import { useState } from 'react';
import { OFFLINE_EPISODE_BRIEF_FIELD_LIMIT, offlineEpisodeBriefSchema, type OfflineAirPacket, type OfflineEpisodeBrief } from '../shared/offlineAir';
import type { EntityRow } from '../shared/collections';
import {
  acquireOfflineDraftLease, OfflineDraftHttpError, readOfflineDraftTarget, releaseOfflineDraftLease, submitOfflineDraft,
} from './offlineDraftTransport';

const fields = [
  { key: 'idea', label: 'فكرة الحلقة' },
  { key: 'angle', label: 'الزاوية' },
  { key: 'message', label: 'الرسالة الأساسية' },
  { key: 'audience', label: 'الجمهور المستهدف' },
  { key: 'sources', label: 'مصادر البحث' },
] as const;
type ReviewGuard = { assertCurrent: () => Promise<void>; finish: () => void };

export function OfflineEpisodeBriefEditor({ packet, baseline, baseV, draft, onSave, beginReview }: {
  packet: OfflineAirPacket;
  baseline: OfflineEpisodeBrief;
  baseV: number;
  draft: OfflineEpisodeBrief | null;
  onSave: (brief: OfflineEpisodeBrief | null) => Promise<void>;
  beginReview: (reviewed: OfflineEpisodeBrief) => ReviewGuard;
}) {
  const [values, setValues] = useState({ ...baseline, ...draft });
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<{ current: OfflineEpisodeBrief; revision: number; patch: OfflineEpisodeBrief } | null>(null);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const changedSinceSave = fields.some(({ key }) => (values[key] ?? '') !== (draft?.[key] ?? baseline[key] ?? ''));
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
    return { current: brief.data, revision: row.v };
  }

  function matchesSaved(row: Awaited<ReturnType<typeof readCurrent>>, patch: OfflineEpisodeBrief) {
    return row.revision > baseV && fields.every(({ key }) => patch[key] === undefined || row.current[key] === patch[key]);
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
    if (!draft || changedSinceSave || busy) return;
    invalidateReview();
    setBusy(true);
    try {
      const row = await readCurrent();
      if (matchesSaved(row, draft)) setNotice('حقول الموجز المراجعة موجودة على الخادم.');
      else setReview({ ...row, patch: draft });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذّرت مقارنة موجز الخادم.');
    } finally { setBusy(false); }
  }

  async function apply() {
    if (!review || !consent || review.revision !== baseV || busy || changedSinceSave) return;
    let local: ReviewGuard | undefined;
    let lease: EntityRow | undefined;
    setBusy(true);
    setError('');
    setConsent(false);
    try {
      local = beginReview(review.patch);
      lease = await acquireOfflineDraftLease(scope, 'episodes', id, local.assertCurrent);
      await local.assertCurrent();
      try {
        await submitOfflineDraft(scope, { collection: 'episodes', id, baseV, lockV: lease.v, brief: review.patch });
        setNotice('حُفظ موجز الإعداد على الخادم.');
      } catch (cause) {
        if (cause instanceof OfflineDraftHttpError && cause.status < 500) throw cause;
        await local.assertCurrent();
        const row = await readCurrent().catch(() => null);
        await local.assertCurrent();
        if (!row || !matchesSaved(row, review.patch)) throw new Error('تعذّر تأكيد حفظ الموجز. أعد المقارنة مع الخادم.');
        setNotice('حقول الموجز المراجعة موجودة على الخادم.');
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

  return <details className="offline-episode-brief">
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
      <button type="button" disabled={busy || !draft || changedSinceSave} onClick={() => void compare()}>مقارنة موجز الخادم</button>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {review && <section aria-label="مقارنة موجز إعداد الحلقة">
        <h2>مراجعة التعديلات</h2>
        {fields.filter(({ key }) => review.patch[key] !== undefined).map(({ key, label }) => <div className="offline-brief-change" key={key}>
          <h3>{label}</h3>
          <div><p>الموجز على الخادم</p><pre>{review.current[key] || 'فارغ'}</pre></div>
          <div><p>المسودة على الجهاز</p><pre>{review.patch[key] || 'فارغ'}</pre></div>
        </div>)}
        {review.revision !== baseV ? <p role="alert">تغيّرت نسخة الحلقة منذ التنزيل. بقي الموجز محفوظًا على الجهاز.</p> : <>
          <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} disabled={busy} /> راجعت الحقول المعدّلة وأوافق على حفظها</label>
          <button type="button" disabled={busy || !consent} onClick={() => void apply()}>تطبيق موجز الإعداد على الخادم</button>
        </>}
      </section>}
    </section>
  </details>;
}
