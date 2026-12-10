import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, ChevronLeft, ChevronRight, Lock, Download } from 'lucide-react';
import { listPacketMetadata, unlockPacket, saveLocalState, exportEncryptedPacket, readLocalStateRevision, OfflineLocalStateConflict, type OfflinePacketMetadata } from '../services/offlineAirStore';
import { createLocalSession, reduceLocalSession, localTiming, offlineClockJump, type OfflineAirSession, type OfflineAirAction } from '../shared/offlineAirSession';
import { offlineEpisodeBriefSchema, type OfflineAirPacket, type OfflineEpisodeBrief } from '../shared/offlineAir';
import { OfflineEpisodeBriefEditor } from './OfflineEpisodeBriefEditor';
import { plainText } from '../shared/bulletins';
import { OfflineReconnectPanel } from './OfflineReconnectPanel';
import { PronunciationPanel } from '../components/rundown/PronunciationPanel';
import { OfflineViewerControls } from './OfflineViewerControls';
import { AirSourceStatus } from '../components/onair/AirSourceStatus';
import { episodeScriptsAtVersion, OfflineScriptDrafts, reviewedEpisodeDrafts, sameEpisodeScriptDrafts, type OfflineScriptDraft } from './OfflineScriptDrafts';
import { useReadingPreferences } from '../hooks/useReadingPreferences';
import { READING_FONT_MIN, READING_FONT_MAX, type ReadingPreferences } from '../services/readingPreferences';

const textColors = { yellow: '#fcd34d', white: '#fafafa', cyan: '#67e8f9' };

export function OfflineAirApp() {
  const [metadata, setMetadata] = useState<OfflinePacketMetadata[]>([]);
  const [id, setId] = useState(new URLSearchParams(location.search).get('packet') || '');
  const [secret, setSecret] = useState('');
  const [unlocked, setUnlocked] = useState<{ packet: OfflineAirPacket; key: CryptoKey } | null>(null);
  const generation = useRef(0);
  const guard = useRef(false);
  const localRevision = useRef<string | null>(null);
  const briefDetails = useRef<HTMLDetailsElement>(null);
  const [episodeApplying, setEpisodeApplying] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, OfflineScriptDraft>>({});
  const [briefDraft, setBriefDraft] = useState<OfflineEpisodeBrief | null>(null);
  const [session, setSession] = useState<OfflineAirSession | null>(null);
  const [readingIndex, setReadingIndex] = useState(0);
  const { preferences, update, storageFailed } = useReadingPreferences(unlocked?.packet.userId ?? null);
  const clock = useRef({ wall: Date.now(), monotonic: performance.now() });
  const [clockHeld, setClockHeld] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  async function persist(state: { session: OfflineAirSession; drafts: Record<string, OfflineScriptDraft>; readingIndex: number; clockHeld: boolean; briefDraft?: OfflineEpisodeBrief | null }, token: number) {
    if (!unlocked || token !== generation.current) throw new Error('تغيّرت جلسة النسخة المحلية');
    const rev = await saveLocalState(unlocked.packet.packetId, unlocked.key, { briefDraft, ...state }, localRevision.current);
    if (token === generation.current) localRevision.current = rev;
  }

  function beginEpisodeApply(reviewed: readonly OfflineScriptDraft[]) {
    if (!unlocked || guard.current || !reviewed[0]) throw new Error('هناك عملية محلية أخرى قيد التنفيذ');
    const { packet } = unlocked;
    const current = reviewedEpisodeDrafts(packet, reviewed[0].segmentId, drafts);
    if (briefDraft || !sameEpisodeScriptDrafts(current, reviewed)) {
      throw new Error('تغيّرت المسودات المحلية. أعد المقارنة قبل التطبيق.');
    }
    return beginDraftReview();
  }

  function beginDraftReview() {
    if (!unlocked || guard.current) throw new Error('هناك عملية محلية أخرى قيد التنفيذ');
    const { packet } = unlocked;
    const token = generation.current;
    const revision = localRevision.current;
    guard.current = true;
    setEpisodeApplying(true);
    return {
      async assertCurrent() {
        if (token !== generation.current) throw new Error('تغيّرت جلسة النسخة المحلية');
        const durable = await readLocalStateRevision(packet.packetId);
        if (token !== generation.current) throw new Error('تغيّرت جلسة النسخة المحلية');
        if (durable !== revision || localRevision.current !== revision) throw new OfflineLocalStateConflict();
      },
      finish() { guard.current = false; setEpisodeApplying(false); },
    };
  }

  useEffect(() => {
    const invalidate = () => { generation.current++; };
    window.addEventListener('pagehide', invalidate);
    return () => { window.removeEventListener('pagehide', invalidate); invalidate(); };
  }, []);

  useEffect(() => { void listPacketMetadata().then(setMetadata).catch(() => setError('تعذر فتح التخزين المحلي')); }, []);
  useEffect(() => {
    const timer = setInterval(() => {
      const wall = Date.now(), monotonic = performance.now();
      const expected = Math.round(clock.current.wall + monotonic - clock.current.monotonic);
      const jumped = offlineClockJump(clock.current.wall, clock.current.monotonic, wall, monotonic);
      clock.current = { wall, monotonic };
      if (jumped && session?.status === 'RUNNING' && unlocked && !clockHeld && !guard.current) {
        setClockHeld(true); setNow(expected); guard.current = true;
        const paused = reduceLocalSession(session, 'PAUSE', Math.max(session.checkpointAt, expected));
        const token = generation.current;
        void persist({ session: paused, drafts, readingIndex, clockHeld: true }, token)
          .then(() => { if (token === generation.current) setSession(paused); })
          .catch(() => setError('تغير وقت الجهاز وتعذر حفظ الإيقاف؛ أبق الشاشة مفتوحة وراجع التخزين'))
          .finally(() => { guard.current = false; });
      } else if (!clockHeld) setNow(wall);
    }, 250);
    return () => clearInterval(timer);
  }, [session, unlocked, clockHeld, drafts, briefDraft, readingIndex]);
  useEffect(() => {
    const channel = new BroadcastChannel('madar-offline-air');
    channel.onmessage = event => { if (event.data?.type === 'logout') { generation.current++; setUnlocked(null); setSession(null); setDrafts({}); setBriefDraft(null); setSecret(''); setId(''); setMetadata(rows => rows.filter(row => row.userId !== event.data.userId)); } };
    return () => channel.close();
  }, [unlocked?.packet.userId]);
  async function unlock(event: React.FormEvent) {
    event.preventDefault(); if (episodeApplying) return; const token = generation.current; setBusy(true); setError('');
    try {
      const result = await unlockPacket(id, secret);
      if (token !== generation.current) return;
      localRevision.current = result.localRevision;
      setDrafts(result.local?.drafts || {});
      const brief = offlineEpisodeBriefSchema.strict().safeParse(result.local?.briefDraft);
      setBriefDraft(result.packet.episodeBrief && brief.success && Object.keys(brief.data).length ? brief.data : null);
      const restored = result.local?.session as OfflineAirSession | undefined;
      if (restored && (restored.packetId !== result.packet.packetId || restored.version !== 1)) throw new Error();
      if (restored && (restored.index < 0 || restored.index >= result.packet.show.segments.length || !Array.isArray(restored.events) || restored.events.length > 2000 || JSON.stringify(restored.segments) !== JSON.stringify(createLocalSession(result.packet, Date.now()).segments))) throw new Error('سجل محلي غير صالح');
      setSession(restored ? { ...restored, canOperate: result.packet.canOperate } : createLocalSession(result.packet, Date.now()));
      setClockHeld(!!result.local?.clockHeld || !!restored && Date.now() < restored.checkpointAt);
      clock.current = { wall: Date.now(), monotonic: performance.now() };
      const savedReading = result.local?.readingIndex;
      setReadingIndex(Number.isInteger(savedReading) && savedReading >= 0 && savedReading < result.packet.show.segments.length ? savedReading : restored?.index || 0); setUnlocked(result); setSecret('');
    } catch { setError('تعذر فتح النسخة؛ تحقق من كلمة الفتح أو اختر نسخة أخرى'); }
    finally { setBusy(false); }
  }
  async function operate(action: OfflineAirAction) {
    if (!session || !unlocked || busy || guard.current || clockHeld) return;
    guard.current = true;
    setBusy(true); setError('');
    try {
      const next = reduceLocalSession(session, action, Date.now());
      if (next === session) return;
      const token = generation.current;
      await persist({ session: next, drafts, readingIndex: next.index, clockHeld }, token);
      if (token === generation.current) { setSession(next); setReadingIndex(next.index); }
    } catch { setError('لم تُحفظ العملية؛ لم يتغير التشغيل المحلي. تحقق من مساحة الجهاز'); }
    finally { guard.current = false; setBusy(false); }
  }
  async function selectReading(index: number) {
    if (!unlocked || !session || guard.current) return;
    const next = Math.max(0, Math.min(unlocked.packet.show.segments.length - 1, index));
    const token = generation.current;
    guard.current = true;
    try {
      await persist({ session, drafts, readingIndex: next, clockHeld }, token);
      if (token === generation.current) setReadingIndex(next);
    } catch (error) {
      setError(error instanceof OfflineLocalStateConflict ? error.message : 'تعذر حفظ موضع القراءة؛ تحقق من مساحة الجهاز');
    }
    finally { guard.current = false; }
  }
  async function exportLocal() {
    if (!unlocked || guard.current) return;
    try {
      const url = URL.createObjectURL(await exportEncryptedPacket(unlocked.packet.packetId));
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = `offline-air-${unlocked.packet.packetId}.json`; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError('تعذر تصدير النسخة المحلية'); }
  }
  if (!unlocked || !session) return <main className="unlock" aria-busy={episodeApplying}><h1>الهواء المحلي</h1><form onSubmit={unlock}><label>النسخة المحفوظة<select aria-label="النسخة المحفوظة" value={id} onChange={event => setId(event.target.value)}><option value="">اختر النسخة</option>{metadata.map(row => <option key={row.packetId} value={row.packetId}>{new Date(row.preparedAt).toLocaleString('ar', { dateStyle: 'medium', timeStyle: 'short' })} · {row.showId}</option>)}</select></label><label>كلمة فتح النسخة<input aria-label="كلمة فتح النسخة" type="password" autoComplete="off" minLength={8} required value={secret} onChange={event => setSecret(event.target.value)}/></label><button type="submit" disabled={busy || episodeApplying || !id}>فتح النسخة</button>{error && <p role="alert">{error}</p>}</form></main>;
  const OFFLINE_STATUS_AR: Record<string, string> = {
    READY: 'جاهز للتشغيل المحلي',
    RUNNING: 'قيد البث المحلي',
    PAUSED: 'متوقف مؤقتًا',
    ENDED: 'انتهى البث المحلي',
  };
  const segment = unlocked.packet.show.segments[readingIndex];
  const timing = localTiming(session, now);
  const preparedAt = unlocked.packet.preparedAt;
  const nextReading = unlocked.packet.show.segments[readingIndex + 1];
  const freshness = <>
    <AirSourceStatus local control={unlocked.packet.canOperate} />
    <p>جُهزت هذه النسخة في <time dateTime={preparedAt}>{new Date(preparedAt).toLocaleString('ar', { dateStyle: 'medium', timeStyle: 'short' })}</time>. تحقق من حداثتها من شاشة تجهيز النسخة عند الاتصال.</p>
    {nextReading && <p>التالي للقراءة · {nextReading.title}</p>}
  </>;
  const viewerControls = <OfflineViewerControls onMove={delta => void selectReading(readingIndex + delta)} onFont={delta => update({ fontSize: Math.max(READING_FONT_MIN, Math.min(READING_FONT_MAX, preferences.fontSize + delta)) })}/>;
  const readingControls = <>
    <label>حجم الخط<input aria-label="حجم الخط" type="range" min={READING_FONT_MIN} max={READING_FONT_MAX} value={preferences.fontSize} onChange={event => update({ fontSize: Number(event.target.value) })}/></label>
    <label>لون النص<select aria-label="لون النص" value={preferences.color} onChange={event => update({ color: event.target.value as ReadingPreferences['color'] })}><option value="yellow">أصفر</option><option value="white">أبيض</option><option value="cyan">سماوي</option></select></label>
    <button type="button" aria-pressed={preferences.mirrored} onClick={() => update({ mirrored: !preferences.mirrored })}>المرآة</button>
  </>;
  const briefBaseline = unlocked.packet.episodeBrief;
  const episodeVersion = unlocked.packet.baseRows.find(row => row.collection === 'episodes' && row.id === unlocked.packet.show.id && !row.segmentId)?.v;
  const scriptDrafts = briefDraft && episodeVersion ? episodeScriptsAtVersion(unlocked.packet, episodeVersion, drafts) : [];
  function reviewTogether() {
    const panel = briefDetails.current;
    if (!panel) return;
    panel.open = true;
    panel.querySelector('summary')?.focus();
  }
  const prepareBrief = briefBaseline && episodeVersion && <OfflineEpisodeBriefEditor
    key={unlocked.packet.packetId}
    packet={unlocked.packet}
    baseline={briefBaseline}
    baseV={episodeVersion}
    draft={briefDraft}
    scriptDrafts={scriptDrafts}
    detailsRef={briefDetails}
    beginReview={(reviewed, scripts) => {
      if (!briefDraft || reviewed !== briefDraft || !sameEpisodeScriptDrafts(scriptDrafts, scripts)) {
        throw new Error('تغيّرت المسودات المحلية. أعد المقارنة قبل التطبيق.');
      }
      return beginDraftReview();
    }}
    onSave={async value => {
      if (guard.current) throw new Error('عملية حفظ أخرى قيد التنفيذ');
      guard.current = true;
      try {
        const token = generation.current;
        await persist({ session, drafts, readingIndex, clockHeld, briefDraft: value }, token);
        if (token === generation.current) setBriefDraft(value);
      } finally { guard.current = false; }
    }}
  />;
  const reconnect = <><PronunciationPanel notes={unlocked.packet.pronunciationNotes ?? []} preparedAt={unlocked.packet.preparedAt}/><OfflineReconnectPanel packet={unlocked.packet} session={session}/></>;
  return <main><header><h1>{unlocked.packet.show.title}</h1><span>تشغيل محلي منفصل عن بث الفريق</span>{viewerControls}<button type="button" aria-label="تصدير النسخة المشفرة" title="تصدير النسخة المشفرة" disabled={episodeApplying} onClick={() => void exportLocal()}><Download size={18}/></button><button type="button" disabled={episodeApplying} onClick={() => {
      if (guard.current) return;
      generation.current++; setUnlocked(null); setSession(null); setDrafts({}); setBriefDraft(null);
    }}><Lock size={18}/> قفل النسخة</button></header>{freshness}{storageFailed && <p role="status">تعذر حفظ إعدادات القراءة على الجهاز. ستطبق في هذه النافذة.</p>}{error && <p role="alert">{error}</p>}{(clockHeld || timing.clockReview) && <section role="alert"><p>تغير وقت الجهاز؛ راجع الساعة قبل استئناف التوقيت المحلي</p><button type="button" onClick={async () => {
      if (Date.now() < session.checkpointAt) { setError('صحح الساعة أولاً للحفاظ على ترتيب السجل'); return; }
      if (guard.current) return; guard.current = true;
      try {
        const paused = reduceLocalSession(session, 'PAUSE', session.checkpointAt);
        const next = { ...paused, checkpointAt: Date.now() };
        const token = generation.current;
        await persist({ session: next, drafts, readingIndex, clockHeld: false }, token);
        if (token === generation.current) { setSession(next); setClockHeld(false); }
      } catch { setError('تعذر حفظ مراجعة الساعة'); } finally { guard.current = false; }
    }}>راجعت ساعة الجهاز</button></section>}<nav aria-label="فقرات الحلقة"><button type="button" aria-label="الفقرة السابقة" disabled={episodeApplying || !readingIndex} onClick={() => void selectReading(readingIndex - 1)}><ChevronRight/></button><select aria-label="الفقرة المعروضة" disabled={episodeApplying} value={readingIndex} onChange={event => void selectReading(Number(event.target.value))}>{unlocked.packet.show.segments.map((row, index) => <option key={row.id} value={index}>{index + 1}. {row.title}</option>)}</select><button type="button" aria-label="الفقرة التالية" disabled={episodeApplying || readingIndex >= unlocked.packet.show.segments.length - 1} onClick={() => void selectReading(readingIndex + 1)}><ChevronLeft/></button>{readingControls}</nav><h2>{segment?.title}</h2><article tabIndex={0} aria-label="نص الحلقة المحلي" style={{ fontSize: preferences.fontSize, color: textColors[preferences.color], transform: preferences.mirrored ? 'scaleX(-1)' : undefined }}>{(drafts[segment?.id]?.script ?? segment?.script) ? plainText(drafts[segment?.id]?.script ?? segment.script) : 'لا يوجد نص معتمد لهذه الفقرة'}</article>{segment?.notes && <aside>{segment.notes}</aside>}{unlocked.packet.canOperate && <footer><output data-status={session.status}>{OFFLINE_STATUS_AR[session.status] || session.status} · {Math.floor(timing.elapsed)} ثانية</output><button type="button" disabled={busy || episodeApplying || !['READY','PAUSED'].includes(session.status)} onClick={() => void operate(session.status === 'READY' ? 'START' : 'RESUME')}><Play size={18}/> تشغيل محلي</button><button type="button" disabled={busy || episodeApplying || session.status !== 'RUNNING'} onClick={() => void operate('PAUSE')}><Pause size={18}/> إيقاف مؤقت</button><button type="button" disabled={busy || episodeApplying || session.index >= session.segments.length - 1} onClick={() => void operate('NEXT')}>الفقرة التالية محلياً</button><button type="button" disabled={busy || episodeApplying || session.status === 'READY' || session.status === 'ENDED'} onClick={() => void operate('END')}>إنهاء محلي</button></footer>}<OfflineScriptDrafts key={segment.id} packet={unlocked.packet} segmentId={segment.id} drafts={drafts} beginEpisodeApply={beginEpisodeApply} reviewWithBrief={scriptDrafts.length ? reviewTogether : undefined} onSave={async value => {
      if (guard.current) throw new Error('عملية حفظ أخرى قيد التنفيذ');
      guard.current = true;
      try {
        const next = { ...drafts }; if (value) next[segment.id] = value; else delete next[segment.id];
        const token = generation.current;
        await persist({ session, drafts: next, readingIndex, clockHeld }, token);
        if (token === generation.current) setDrafts(next);
      } finally { guard.current = false; }
    }}/>{prepareBrief}{reconnect}</main>;
}
