import { useEffect, useState } from 'react';
import { OFFLINE_EPISODE_DRAFT_LIMIT, type OfflineAirPacket } from '../shared/offlineAir';
import { isLockActive, type EntityRow } from '../shared/collections';
import { OfflineLocalStateConflict } from '../services/offlineAirStore';
import { plainText } from '../shared/bulletins';
export interface OfflineScriptDraft { segmentId: string; baseline: string; script: string; baseV: number; collection: 'episodes' | 'bulletinStories'; id: string; }
type RemoteDraftRow = {
  c: OfflineScriptDraft['collection'];
  id: string;
  v: number;
  d: { script?: string; rundown?: { id: string; scriptText?: string; script?: string }[] };
};

class OfflineDraftHttpError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function episodeScript(row: RemoteDraftRow, segmentId: string): string | undefined {
  const segment = row.d.rundown?.find(segment => segment.id === segmentId);
  return segment && (segment.scriptText ?? segment.script ?? '');
}

function matchesReviewedEpisodeScripts(row: RemoteDraftRow, drafts: readonly OfflineScriptDraft[]) {
  return row.c === 'episodes' && drafts.every(draft =>
    row.v > draft.baseV && episodeScript(row, draft.segmentId) === draft.script);
}

export function reviewedEpisodeDrafts(packet: OfflineAirPacket, segmentId: string, drafts: Readonly<Record<string, OfflineScriptDraft>>) {
  const base = packet.baseRows.find(row => row.segmentId === segmentId);
  return base?.collection === 'episodes' ? packet.baseRows.flatMap(source => {
    const local = source.segmentId ? drafts[source.segmentId] : undefined;
    return local?.collection === 'episodes' && source.collection === 'episodes' &&
      local.segmentId === source.segmentId && local.id === source.id && local.id === base.id &&
      local.baseV === source.v && source.v === base.v ? [local] : [];
  }) : [];
}

export function OfflineScriptDrafts({ packet, segmentId, drafts, beginEpisodeApply, onSave }: {
  packet: OfflineAirPacket;
  segmentId: string;
  drafts: Readonly<Record<string, OfflineScriptDraft>>;
  beginEpisodeApply: (reviewed: readonly OfflineScriptDraft[]) => { assertCurrent: () => Promise<void>; finish: () => void };
  onSave: (value: OfflineScriptDraft | null) => Promise<void>;
}) {
  const draft = drafts[segmentId];
  const segment = packet.show.segments.find(row => row.id === segmentId)!;
  const base = packet.baseRows.find(row => row.segmentId === segmentId);
  const [text, setText] = useState(draft?.script ?? plainText(segment.script));
  const episodeDrafts = reviewedEpisodeDrafts(packet, segmentId, drafts);
  const batch = episodeDrafts.length > 1;
  const oversized = episodeDrafts.length > OFFLINE_EPISODE_DRAFT_LIMIT;
  const candidates = batch ? episodeDrafts : draft ? [draft] : [];
  const [comparison, setComparison] = useState<{ current: RemoteDraftRow; reviewed: OfflineScriptDraft[] } | null>(null);
  const current = comparison?.current;
  const conflict = !!comparison && comparison.reviewed.some(local => local.baseV !== comparison.current.v);
  const [applied, setApplied] = useState<'single' | 'batch' | 'verified' | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => { setText(draft?.script ?? plainText(segment.script)); setComparison(null); setConsent(false); setError(''); setSaved(false); setApplied(null); }, [segmentId]);
  function invalidateComparison() {
    setComparison(null);
    setConsent(false);
    setApplied(null);
  }
  async function request(url: string, body?: unknown) {
    const response = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NRCS-Client': 'web' }, body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    if (!response.ok) throw new OfflineDraftHttpError(result.error || 'تعذر الاتصال بالخادم', response.status);
    return result;
  }

  async function readRemoteDraft(collection: OfflineScriptDraft['collection'], id: string): Promise<RemoteDraftRow> {
    const scope = new URLSearchParams({ userId: packet.userId, dbId: packet.dbId });
    const result = await request('/api/v1/air-offline/draft-target/' + collection + '/' + encodeURIComponent(id) + '?' + scope);
    const row = result.row;
    if (result.dbId !== packet.dbId || result.userId !== packet.userId) throw new Error('تغير المستخدم أو قاعدة البيانات');
    if (!row || row.c !== collection || row.id !== id || !Number.isSafeInteger(row.v) || !row.d) {
      throw new Error('تعذر التحقق من نسخة الخادم');
    }
    return row;
  }

  async function compare() {
    if (!base || base.collection === 'bulletins' || !candidates.length || oversized) return;
    setBusy(true); setError(''); invalidateComparison();
    try {
      const row = await readRemoteDraft(base.collection, base.id);
      if (matchesReviewedEpisodeScripts(row, candidates)) {
        setApplied('verified');
        setSaved(false);
      } else {
        setComparison({ current: row, reviewed: candidates });
      }
    } catch (error: any) { setError(error.message); } finally { setBusy(false); }
  }
  async function apply() {
    if (!comparison || !consent || conflict || oversized) return;
    const [first] = comparison.reviewed;
    const grouped = comparison.reviewed.length > 1;
    const isEpisode = first.collection === 'episodes';
    const syncScope = { userId: packet.userId, dbId: packet.dbId };
    setBusy(true); setError('');
    let lease: EntityRow | undefined;
    let local: ReturnType<typeof beginEpisodeApply> | undefined;
    try {
      if (isEpisode) local = beginEpisodeApply(comparison.reviewed);
      await local?.assertCurrent();
      const lockId = `${first.collection}:${first.id}`;
      const me = await request('/api/v1/auth/me');
      if (me.user?.id !== packet.userId) throw new Error('تغير المستخدم أثناء المقارنة؛ لم تطبق المسودة');
      await local?.assertCurrent();
      const bootstrap = await request('/api/v1/data');
      await local?.assertCurrent();
      if (bootstrap.dbId !== packet.dbId) throw new Error('تغيرت قاعدة البيانات');
      const existing = bootstrap.collections.editLocks.find((row: any) => row.id === lockId);
      if (isEpisode && isLockActive(existing?.d)) {
        throw new Error('الحلقة مفتوحة للتحرير في نافذة أو لدى زميل. أغلق التحرير هناك ثم أعد المقارنة.');
      }
      if (!isEpisode && existing?.d.userId !== packet.userId && Date.parse(existing?.d.expiresAt || '') > Date.now()) throw new Error('المادة قيد التحرير لدى زميل؛ لم يتم الاستيلاء على قفله');
      const locks = await request('/api/v1/data/sync', { syncScope, ops: [{
        c: 'editLocks', op: 'upsert', id: lockId,
        ...(isEpisode ? { baseV: existing?.v ?? 0 } : existing ? { baseV: existing.v } : {}),
        d: { id: lockId, collection: first.collection, entityId: first.id, heartbeat: Date.now() },
      }] });
      const acquired = locks.results?.[0];
      if (!acquired?.ok) throw new Error(acquired?.message || 'تعذر الحصول على قفل التحرير');
      const returned = acquired.row;
      if (locks.dbId !== packet.dbId || !returned || returned.id !== lockId || returned.d?.userId !== packet.userId || !Number.isSafeInteger(returned.v)) {
        throw new Error('لم يؤكد الخادم قفل التحرير');
      }
      lease = returned;
      await local?.assertCurrent();
      const change = isEpisode ? {
        collection: first.collection, id: first.id, baseV: first.baseV, lockV: lease!.v,
        segments: comparison.reviewed.map(({ segmentId, script }) => ({ segmentId, script })),
      } : first;
      try {
        const acknowledgement = await request('/api/v1/air-offline/apply-draft', { ...change, ...syncScope });
        if (acknowledgement?.success !== true || acknowledgement.result?.ok !== true) throw new Error('تعذر تأكيد نتيجة التطبيق');
      } catch (error) {
        if (!isEpisode || (error instanceof OfflineDraftHttpError && error.status < 500)) throw error;
        // A connection failure can occur after commit. Verify by reading, without repeating the write.
        invalidateComparison();
        try {
          await local?.assertCurrent();
          const row = await readRemoteDraft(first.collection, first.id);
          await local?.assertCurrent();
          if (matchesReviewedEpisodeScripts(row, comparison.reviewed)) {
            setApplied('verified');
            setSaved(false);
            return;
          }
        } catch {
          // Keep the encrypted drafts available for a new comparison.
        }
        setError('تعذر تأكيد نتيجة التطبيق. بقيت المسودات محفوظة على هذا الجهاز. أعد المقارنة مع الخادم.');
        return;
      }
      invalidateComparison();
      setApplied(grouped ? 'batch' : 'single');
      setSaved(false);
    } catch (error: any) { setError(error.message); if (isEpisode) setConsent(false); }
    finally {
      try {
        if (lease) {
          const release = await request('/api/v1/data/sync', { syncScope, ops: [{ c: 'editLocks', op: 'delete', id: lease.id, baseV: lease.v }] });
          if (!release.results?.[0]?.ok) throw new Error();
        }
      } catch {
        setError(previous => [previous, 'لم يُؤكد رفع القفل. راجع حالة التحرير قبل المحاولة مجددًا.'].filter(Boolean).join(' '));
      } finally {
        local?.finish();
        setBusy(false);
      }
    }
  }
  if (!packet.canEdit || !base || base.collection === 'bulletins') return null;
  const remoteScript = (id: string) => {
    if (current?.c !== 'episodes') return current?.d.script || '';
    return episodeScript(current, id) ?? '';
  };
  return <section aria-label="مسودة النص المحلية">
    <h2>مسودة محلية منفصلة</h2>
    <label>النص المحلي<textarea aria-label="النص المحلي" value={text} maxLength={20000} disabled={busy} onChange={event => {
      setText(event.target.value); setSaved(false); invalidateComparison();
    }}/></label>
    <button disabled={busy} onClick={async () => {
      setBusy(true); setError(''); invalidateComparison();
      try { await onSave({ segmentId, baseline: segment.script, script: text, baseV: base.v, collection: base.collection as 'episodes' | 'bulletinStories', id: base.id }); setSaved(true); }
      catch (error) { setError(error instanceof OfflineLocalStateConflict ? error.message : 'تعذر حفظ المسودة على الجهاز'); }
      finally { setBusy(false); }
    }}>حفظ محلي</button>
    <button disabled={busy} onClick={async () => {
      setBusy(true); invalidateComparison();
      try { await onSave(null); setText(plainText(segment.script)); setSaved(false); }
      catch (error) { setError(error instanceof OfflineLocalStateConflict ? error.message : 'تعذر التراجع عن المسودة'); }
      finally { setBusy(false); }
    }}>استعادة النص المنزّل</button>
    {saved && <p role="status">حُفظ النص دون نشره تلقائياً</p>}
    {applied === 'verified' && <p role="status">{batch ? 'النصوص المراجعة موجودة على الخادم.' : 'النص المراجع موجود على الخادم.'}</p>}
    {applied === 'single' && <p role="status">طُبقت المسودة على الخادم.</p>}
    {applied === 'batch' && <p role="status">طُبقت مسودات الحلقة على الخادم دون اعتماد أو بث.</p>}
    {oversized && <p role="alert">هناك أكثر من {OFFLINE_EPISODE_DRAFT_LIMIT} مسودة. لن يُطبّق جزء منها وحده. صدّر نسخة مشفرة لحفظها قبل متابعة المراجعة.</p>}
    {candidates.length > 0 && <button disabled={busy || oversized || (draft ? text !== draft.script : text !== plainText(segment.script))} onClick={() => void compare()}>
      {batch ? 'مقارنة مسودات الحلقة' : 'مقارنة نسخة الخادم'}
    </button>}
    {comparison && (comparison.reviewed.length > 1 ? <section aria-label="مقارنة مسودات الحلقة">
      <h3>مقارنة مسودات الحلقة ({comparison.reviewed.length})</h3>
      {comparison.reviewed.map(local => <article key={local.segmentId}>
        <h4>{packet.show.segments.find(row => row.id === local.segmentId)?.title}</h4>
        <p>المسودة المحلية</p>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{plainText(local.script)}</pre>
        <p>النص الحالي على الخادم</p>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{plainText(remoteScript(local.segmentId))}</pre>
      </article>)}
      {conflict ? <p role="alert">تغيّرت نسخة الخادم منذ التنزيل. بقيت مسودات الحلقة محفوظة على الجهاز ولم يُطبّق أي منها.</p> : <>
        <label><input type="checkbox" checked={consent} disabled={busy} onChange={event => setConsent(event.target.checked)}/>أوافق على تطبيق مسودات الحلقة بعد المقارنة</label>
        <button disabled={busy || !consent} onClick={() => void apply()}>تطبيق مسودات الحلقة</button>
      </>}
    </section> : <>
      <h3>النص الحالي على الخادم</h3>
      <pre>{plainText(remoteScript(segmentId))}</pre>
      {conflict ? <p role="alert">تغيرت نسخة الخادم؛ احتفظ بالمسودة وراجع تعديل الزميل</p> : <>
        <label><input type="checkbox" checked={consent} disabled={busy} onChange={event => setConsent(event.target.checked)}/>أوافق على تطبيق المسودة بعد المقارنة</label>
        <button disabled={busy || !consent} onClick={() => void apply()}>تطبيق على الخادم</button>
      </>}
    </>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}
