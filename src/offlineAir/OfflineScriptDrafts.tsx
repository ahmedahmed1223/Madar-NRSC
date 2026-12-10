import { useEffect, useState } from 'react';
import { OFFLINE_EPISODE_DRAFT_LIMIT, type OfflineAirPacket } from '../shared/offlineAir';
import type { EntityRow } from '../shared/collections';
import { OfflineLocalStateConflict } from '../services/offlineAirStore';
import { plainText } from '../shared/bulletins';
import { acquireOfflineDraftLease, OfflineDraftHttpError, readOfflineDraftTarget, releaseOfflineDraftLease, submitOfflineDraft, type RemoteDraftRow } from './offlineDraftTransport';
export interface OfflineScriptDraft { segmentId: string; baseline: string; script: string; baseV: number; collection: 'episodes' | 'bulletinStories'; id: string; }
export function episodeScript(row: RemoteDraftRow, segmentId: string): string | undefined {
  const segment = row.d.rundown?.find(segment => segment.id === segmentId);
  return segment && (segment.scriptText ?? segment.script ?? '');
}

export function matchesReviewedEpisodeScripts(row: RemoteDraftRow, drafts: readonly OfflineScriptDraft[]) {
  return row.c === 'episodes' && drafts.every(draft =>
    row.v > draft.baseV && episodeScript(row, draft.segmentId) === draft.script);
}

export function reviewedEpisodeDrafts(packet: OfflineAirPacket, segmentId: string, drafts: Readonly<Record<string, OfflineScriptDraft>>) {
  const base = packet.baseRows.find(row => row.segmentId === segmentId);
  return base?.collection === 'episodes' ? episodeScriptsAtVersion(packet, base.v, drafts) : [];
}

export function episodeScriptsAtVersion(packet: OfflineAirPacket, version: number, drafts: Readonly<Record<string, OfflineScriptDraft>>) {
  return packet.baseRows.flatMap(source => {
    if (!source.segmentId || source.collection !== 'episodes' || source.id !== packet.show.id || source.v !== version) return [];
    const local = drafts[source.segmentId];
    return local?.collection === 'episodes' && local.segmentId === source.segmentId &&
      local.id === source.id && local.baseV === version ? [local] : [];
  });
}

export function sameEpisodeScriptDrafts(first: readonly OfflineScriptDraft[], second: readonly OfflineScriptDraft[]) {
  return first.length === second.length && first.every((draft, index) => draft === second[index]);
}

export function OfflineScriptDrafts({ packet, segmentId, drafts, beginEpisodeApply, reviewWithBrief, onSave }: {
  packet: OfflineAirPacket;
  segmentId: string;
  drafts: Readonly<Record<string, OfflineScriptDraft>>;
  beginEpisodeApply: (reviewed: readonly OfflineScriptDraft[]) => { assertCurrent: () => Promise<void>; finish: () => void };
  onSave: (value: OfflineScriptDraft | null) => Promise<void>;
  reviewWithBrief?: () => void;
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
  async function compare() {
    if (!base || base.collection === 'bulletins' || !candidates.length || oversized) return;
    setBusy(true); setError(''); invalidateComparison();
    try {
      const row = await readOfflineDraftTarget(packet, base.collection, base.id);
      if (matchesReviewedEpisodeScripts(row, candidates)) {
        setApplied('verified');
        setSaved(false);
      } else {
        setComparison({ current: row, reviewed: candidates });
      }
    } catch (error: any) { setError(error.message); } finally { setBusy(false); }
  }
  async function apply() {
    if (!comparison || !consent || conflict || oversized || reviewWithBrief) return;
    const [first] = comparison.reviewed;
    const grouped = comparison.reviewed.length > 1;
    const isEpisode = first.collection === 'episodes';
    const syncScope = { userId: packet.userId, dbId: packet.dbId };
    setBusy(true); setError('');
    let lease: EntityRow | undefined;
    let local: ReturnType<typeof beginEpisodeApply> | undefined;
    try {
      if (isEpisode) local = beginEpisodeApply(comparison.reviewed);
      lease = await acquireOfflineDraftLease(syncScope, first.collection, first.id, local?.assertCurrent);
      await local?.assertCurrent();
      const change = isEpisode ? {
        collection: first.collection, id: first.id, baseV: first.baseV, lockV: lease!.v,
        segments: comparison.reviewed.map(({ segmentId, script }) => ({ segmentId, script })),
      } : first;
      try {
        await submitOfflineDraft(syncScope, change);
      } catch (error) {
        if (!isEpisode || (error instanceof OfflineDraftHttpError && error.status < 500)) throw error;
        // A connection failure can occur after commit. Verify by reading, without repeating the write.
        invalidateComparison();
        try {
          await local?.assertCurrent();
          const row = await readOfflineDraftTarget(packet, first.collection, first.id);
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
        if (lease) await releaseOfflineDraftLease(syncScope, lease);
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
    {candidates.length > 0 && (reviewWithBrief
      ? <button type="button" onClick={reviewWithBrief}>مراجعة الموجز والنصوص معًا</button>
      : <button disabled={busy || oversized || (draft ? text !== draft.script : text !== plainText(segment.script))} onClick={() => void compare()}>
        {batch ? 'مقارنة مسودات الحلقة' : 'مقارنة نسخة الخادم'}
      </button>)}
    {!reviewWithBrief && comparison && (comparison.reviewed.length > 1 ? <section aria-label="مقارنة مسودات الحلقة">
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
