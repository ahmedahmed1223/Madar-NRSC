import { useLiveData } from '../../hooks/useLiveData';
import { useAirConnection } from '../../hooks/useAirConnection';
import { autocueDoc } from '../../services/documents/productionScripts';
import { docContext } from '../../services/documents/context';
import { exportDocument } from '../../services/documents/exportDoc';
import { AirSourceStatus } from '../onair/AirSourceStatus';
import { apiService } from '../../services/api';
import { PresenterInstruction, PresenterInstructionSound } from '../onair/PresenterInstruction';
import { usePresenterPaces } from '../../hooks/usePresenterPaces';
import { anchorScriptWords, presenterKey } from '../../shared/presenterTiming';
import { readingSeconds } from '../../shared/readTime';
import { PronunciationPanel } from './PronunciationPanel';
import { PrompterControl, spokenText } from './PrompterControl';
import { matchingPronunciations } from '../../shared/pronunciation';
import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import {
  X,
  Play,
  Pause,
  RotateCcw,
  Maximize2,
  Minimize2,
  Type,
  ChevronRight,
  ChevronLeft,
  Clock,
  Printer,
  FlipHorizontal,
} from 'lucide-react';
import { RundownSegment } from '../../types';
import { segmentClock } from '../../shared/durations';
import { segmentTypeName } from '../../shared/episodeNouns';
import { sanitizeHtml } from '../../utils/sanitizeHtml';
import { prompterCorrectionPreview, prompterScriptRevision, prompterScrollDelta, prompterShortcut, remapPrompterReadingPosition } from '../../shared/prompterControls';
import { isPresenterAccount } from '../../shared/onair';
import { prompterAnchorAtLine, prompterGlyphTop, prompterTextMap } from './prompterPosition';
import { useReadingPreferences } from '../../hooks/useReadingPreferences';
import { READING_FONT_MIN, READING_FONT_MAX } from '../../services/readingPreferences';

interface TeleprompterModalProps {
  isOpen: boolean;
  onClose: () => void;
  segments: (RundownSegment & { presenterNote?: string })[];
  userId: string;
  episodeTitle?: string;
  /** While this episode is on air, the prompter follows the director's current segment. */
  episodeId?: string;
  /** A bulletin's prompter says «النشرة» and «القصص»; detected from the segments when not given. */
  kind?: 'episode' | 'bulletin';
}

export const TeleprompterModal: React.FC<TeleprompterModalProps> = (props) =>
  props.isOpen ? <OpenTeleprompter key={JSON.stringify([props.userId, props.episodeId])} {...props} /> : null;

const OpenTeleprompter: React.FC<TeleprompterModalProps> = ({
  isOpen,
  onClose,
  segments,
  userId,
  episodeTitle = 'الرانداون المباشر',
  episodeId,
  kind,
}) => {
  const isBulletin = kind
    ? kind === 'bulletin'
    : segments.some((s) => !!(s as any).storyType) || (!!episodeId && apiService.getBulletins().some((b) => b.id === episodeId));
  const [currentSegmentIndex, setCurrentSegmentIndex] = useState(0);
  const [followDirector, setFollowDirector] = useState(true);
  const liveVersion = useLiveData(['onAir', 'pronunciationTerms'], 0);
  const connected = useAirConnection();
  const liveSegmentId = episodeId ? apiService.getOnAir(episodeId) : null;
  const followId = liveSegmentId?.status === 'LIVE' ? liveSegmentId.currentSegmentId : null;
  useEffect(() => {
    if (!isOpen || !followId || !followDirector) return;
    const idx = segments.findIndex((s) => s.id === followId);
    if (idx >= 0) setCurrentSegmentIndex(idx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followId, isOpen, liveVersion, followDirector, segments]);
  const [isPlaying, setIsPlaying] = useState(false);
  const { preferences, update, storageFailed } = useReadingPreferences(userId);
  const { speed: scrollSpeed, fontSize, mirrored: isMirrored, color: colorTheme } = preferences;
  const changeFont = (delta: number) => update({ fontSize: Math.max(READING_FONT_MIN, Math.min(READING_FONT_MAX, fontSize + delta)) });
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [displayError, setDisplayError] = useState('');
  const [scriptNotice, setScriptNotice] = useState('');
  const [showingLastApproved, setShowingLastApproved] = useState(false);
  const [directorReport, setDirectorReport] = useState<{ showId: string; segmentId: string; revision: string } | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const scriptRef = useRef<HTMLDivElement>(null);
  const readingLineRef = useRef<HTMLDivElement>(null);
  const renderedScript = useRef<{ segmentId: string; source: string; approved: boolean } | null>(null);
  const animationFrameRef = useRef<number | null>(null);

  const activeSegment = (followDirector && followId ? segments.find(segment => segment.id === followId) : undefined) ||
    segments[currentSegmentIndex] || segments[0];
  const scriptSource = activeSegment?.scriptText || activeSegment?.script || '';
  const pronunciationText = React.useMemo(() => isBulletin ? spokenText(scriptSource) : scriptSource, [isBulletin, scriptSource]);
  const notApproved = !!(activeSegment as { notApproved?: boolean } | undefined)?.notApproved;
  const cue = isBulletin && !notApproved && activeSegment?.presenterNote;
  const [openCue, setOpenCue] = useState(false);
  useLayoutEffect(() => { setOpenCue(false); }, [activeSegment?.id, cue, fullscreen]);
  const currentUser = apiService.getCurrentUser();
  const paces = usePresenterPaces();
  const pace = paces.get(presenterKey(activeSegment?.presenterName || (episodeId ? apiService.getEpisodes().find(episode => episode.id === episodeId)?.presenterName : undefined)));
  const scriptWords = anchorScriptWords(activeSegment?.scriptText || activeSegment?.script);
  const estimatedRead = scriptWords && pace && !notApproved ? readingSeconds(scriptWords, pace.wpm) : null;
  useEffect(() => {
    if (currentSegmentIndex >= segments.length) setCurrentSegmentIndex(Math.max(0, segments.length - 1));
  }, [currentSegmentIndex, segments.length]);

  // Timer for elapsed reading time
  useEffect(() => {
    let timer: any = null;
    if (isPlaying && isOpen) {
      timer = setInterval(() => {
        setElapsedSeconds((prev) => prev + 1);
      }, 1000);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [isPlaying, isOpen]);

  // Smooth auto-scroll loop
  useEffect(() => {
    let previous: number | null = null;
    const scrollStep = (now: number) => {
      if (isPlaying && isOpen && scrollContainerRef.current) {
        const el = scrollContainerRef.current;
        el.scrollTop += prompterScrollDelta(scrollSpeed, previous === null ? 0 : now - previous);
        previous = now;
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 1) { setIsPlaying(false); return; }
      }
      animationFrameRef.current = requestAnimationFrame(scrollStep);
    };

    if (isPlaying && isOpen) {
      animationFrameRef.current = requestAnimationFrame(scrollStep);
    } else if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
    }

    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, [isPlaying, scrollSpeed, isOpen]);

  // Closing the prompter must stop the scroll loop (it would otherwise keep running hidden).
  useEffect(() => {
    if (!isOpen) setIsPlaying(false);
  }, [isOpen]);

  // Reset scroll and timer on segment change
  const handleSelectSegment = (idx: number) => {
    if (idx < 0 || idx >= segments.length) return;
    setFollowDirector(false);
    setIsPlaying(false);
    setCurrentSegmentIndex(idx);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    setElapsedSeconds(0);
  };

  const handleResetScroll = () => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    setElapsedSeconds(0);
    setIsPlaying(false);
  };

  const handleTogglePlay = () => {
    setIsPlaying((prev) => !prev);
  };
  const handleClose = () => {
    if (document.fullscreenElement === modalRef.current) void document.exitFullscreen().catch(() => {});
    onClose();
  };
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement === modalRef.current) await document.exitFullscreen();
      else if (modalRef.current?.requestFullscreen) await modalRef.current.requestFullscreen();
      else throw new Error();
      setDisplayError('');
    } catch { setDisplayError('تعذر ملء الشاشة في هذا المتصفح'); }
  };
  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === modalRef.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);
  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    scrollContainerRef.current?.focus();
    const hidden = () => { if (document.hidden) setIsPlaying(false); };
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.body.style.overflow = overflow;
      previous?.focus();
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [isOpen]);
  useEffect(() => {
    setIsPlaying(false);
    setElapsedSeconds(0);
    setScriptNotice('');
    setDirectorReport(null);
    if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
  }, [activeSegment?.id]);

  useLayoutEffect(() => {
    const script = scriptRef.current;
    const reader = scrollContainerRef.current;
    const segmentId = activeSegment?.id;
    if (!script || !reader || !segmentId) {
      renderedScript.current = null;
      setShowingLastApproved(false);
      return;
    }
    const previous = renderedScript.current;
    const sameSegment = previous?.segmentId === segmentId;
    // Revising an approved bulletin story temporarily replaces its public copy with an approval
    // placeholder. Keep the current reading copy and cursor until the corrected copy is approved.
    if (sameSegment && notApproved && previous.approved && previous.source) {
      setShowingLastApproved(true);
      return;
    }
    setShowingLastApproved(false);
    if (sameSegment && previous.source === scriptSource && previous.approved === !notApproved) return;
    const before = sameSegment ? prompterTextMap(script) : null;
    const lineTop = readingLineRef.current?.getBoundingClientRect().top;
    const anchor = before && lineTop !== undefined ? prompterAnchorAtLine(before.nodes, lineTop) : null;
    const next = document.createElement('div');
    next.innerHTML = sanitizeHtml(scriptSource.replace(/\n/g, '<br />'));
    if (isBulletin && next.textContent?.includes('[')) {
      // Strip even directions spanning formatting nodes. Keep the raw version
      // above for the director's revision check, never for the reading surface.
      next.replaceChildren();
      pronunciationText.split('\n').forEach((line, i) => {
        if (i) next.append(document.createElement('br'));
        next.append(line);
      });
    }
    const after = prompterTextMap(next);
    const preview = before && before.text !== after.text
      ? prompterCorrectionPreview(before.text, after.text, anchor?.top, offset => prompterGlyphTop(before.nodes, offset))
      : '';
    script.replaceChildren(...next.childNodes);
    renderedScript.current = { segmentId, source: scriptSource, approved: !notApproved };
    if (!before) return;
    if (preview) {
      setScriptNotice('حُدّث نص الملقّن · ' + preview);
      setDirectorReport(null);
    }
    if (!anchor || reader.scrollTop <= 0) return;
    const revision = remapPrompterReadingPosition(before.text, after.text, anchor.offset);
    const nextTop = prompterGlyphTop(after.nodes, revision.offset);
    if (nextTop !== undefined) reader.scrollTop += nextTop - anchor.top;
    if (revision.amendedPastSentence && episodeId && followId === segmentId && currentUser.id === userId && isPresenterAccount(currentUser)) {
      setDirectorReport({ showId: episodeId, segmentId, revision: prompterScriptRevision(scriptSource) });
    }
  }, [activeSegment?.id, scriptSource, notApproved, episodeId, followId, currentUser, userId, isBulletin, pronunciationText]);

  useEffect(() => {
    if (!scriptNotice) return;
    const timer = setTimeout(() => setScriptNotice(''), 8500);
    return () => clearTimeout(timer);
  }, [scriptNotice, scriptSource]);

  useEffect(() => {
    if (!connected || !directorReport) return;
    let active = true;
    void apiService.reportPrompterCorrection(directorReport.showId, directorReport.segmentId, directorReport.revision)
      .then(() => {
        if (!active) return;
        setScriptNotice(notice => notice + ' · أُبلغ المخرج بالتصحيح في النص المقروء');
        setDirectorReport(null);
      })
      .catch(() => {
        if (active) setScriptNotice(notice => notice + ' · تعذّر تأكيد تنبيه المخرج');
      });
    return () => { active = false; };
  }, [connected, directorReport]);

  // Keyboard controls: Space to play/pause, Arrows to switch segment
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Tab') {
          const items = Array.from(modalRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input, select, summary, [tabindex="0"]') || []).filter(el => el.getClientRects().length);
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
        return;
      }
      const target = e.target as HTMLElement;
      const action = prompterShortcut({ key: e.key, tagName: target.tagName, editable: target.isContentEditable, composing: e.isComposing, modified: e.ctrlKey || e.metaKey || e.altKey });
      if (!action) return;
      e.preventDefault(); e.stopPropagation();
      if (e.repeat && ['PLAY', 'FULLSCREEN', 'MIRROR', 'CLOSE'].includes(action)) return;
      if (action === 'FASTER') update({ speed: Math.min(180, scrollSpeed + 6) });
      if (action === 'SLOWER') update({ speed: Math.max(6, scrollSpeed - 6) });
      if (action === 'LARGER') changeFont(2);
      if (action === 'SMALLER') changeFont(-2);
      if (action === 'RESET') handleResetScroll();
      if (action === 'FULLSCREEN') void toggleFullscreen();
      if (action === 'MIRROR') update({ mirrored: !isMirrored });
      if (action === 'PAGE_UP' || action === 'PAGE_DOWN') {
        setIsPlaying(false);
        const el = scrollContainerRef.current;
        if (el) el.scrollBy({ top: el.clientHeight * 0.75 * (action === 'PAGE_DOWN' ? 1 : -1) });
      }
      if (action === 'PLAY' && activeSegment) {
        e.preventDefault();
        setIsPlaying((prev) => !prev);
      } else if (action === 'PREVIOUS') {
        e.preventDefault();
        if (currentSegmentIndex > 0) {
          handleSelectSegment(currentSegmentIndex - 1);
        }
      } else if (action === 'NEXT') {
        e.preventDefault();
        if (currentSegmentIndex < segments.length - 1) {
          handleSelectSegment(currentSegmentIndex + 1);
        }
      } else if (action === 'CLOSE') {
        handleClose();
      }
    };

    const el = modalRef.current;
    el?.addEventListener('keydown', handleKeyDown);
    return () => el?.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, currentSegmentIndex, segments.length, onClose, update, scrollSpeed, changeFont, isMirrored]);

  if (!isOpen) return null;

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const themeTextColor = {
    yellow: 'text-amber-300',
    white: 'text-white',
    cyan: 'text-cyan-300',
  }[colorTheme];

  const pronNotes = matchingPronunciations(pronunciationText, apiService.getPronunciationTerms());

  return (
    <div ref={modalRef} role="dialog" aria-modal="true" aria-label="الملقّن" className="theme-fixed fixed inset-0 z-50 bg-black text-white flex flex-col overflow-hidden [&_button]:min-h-11 [&_button]:min-w-11 [&_button]:focus-visible:outline [&_button]:focus-visible:outline-2 [&_button]:focus-visible:outline-amber-300" dir="rtl">
      {currentUser.id === userId && <PresenterInstruction user={currentUser} showId={episodeId} mirror={isMirrored} />}
      <div className={`h-32 shrink-0 overflow-auto px-3 ${isMirrored ? 'scale-x-[-1]' : ''}`}>
        {cue && <div className="flex flex-wrap items-baseline gap-x-3">
          <button type="button" aria-expanded={openCue} className="text-sm font-semibold text-teal-300 underline underline-offset-4" onClick={() => setOpenCue(value => !value)}>ملاحظة للمذيع</button>
          {openCue && <p dir="auto" className="min-w-0 flex-1 break-words text-base text-teal-100">{cue}</p>}
        </div>}
        <PronunciationPanel notes={pronNotes} dark />
      </div>
      {storageFailed && <p role="status" className="px-3 text-sm text-amber-300">تعذر حفظ إعدادات القراءة على الجهاز. ستطبق في هذه النافذة.</p>}
      {/* Studio Prompter Top Bar */}
      <div className="p-3 bg-zinc-950 border-b border-zinc-700 flex flex-wrap gap-3 items-center justify-between shrink-0">
        <div className="flex items-center gap-3 min-w-0 flex-1 basis-full md:basis-auto">
          {currentUser.id === userId && <PrompterControl showId={episodeId} kind={isBulletin ? 'bulletin' : 'episode'}
            userId={userId} activeId={activeSegment?.id} />}
          <div className="min-w-0 truncate">
            <h2 className="text-sm font-bold text-slate-100">{episodeTitle}</h2>
            <div className="text-xs text-zinc-300">
              {isBulletin ? 'القصة' : 'الفقرة'} {currentSegmentIndex + 1} من {segments.length}: {activeSegment?.title || (isBulletin ? 'قصة بلا عنوان' : 'فقرة بلا عنوان')}
              {estimatedRead !== null && <span className="mr-2 text-amber-300">الإلقاء المقدّر {segmentClock(estimatedRead)}</span>}
            </div>
          </div>
        </div>

        {/* Prompter Controls */}
        <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
          <PresenterInstructionSound user={currentUser} />
          <button type="button" disabled={!segments.length} onClick={async () => {
            setIsPlaying(false);
            try {
              if (document.fullscreenElement === modalRef.current) await document.exitFullscreen();
              setDisplayError('');
              await exportDocument(autocueDoc(episodeTitle, segments, docContext()), 'print');
            } catch {
              setDisplayError('تعذّر فتح معاينة الطباعة. أعد المحاولة.');
            }
          }} className="inline-flex items-center gap-1.5 rounded-md border border-zinc-600 px-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50">
            <Printer className="size-4" aria-hidden /> طباعة نص الأوتوكيو
          </button>
          {/* Color theme switch */}
          <div className="flex items-center gap-1 bg-zinc-900 p-1 rounded-md border border-zinc-700">
            <button
              type="button"
              onClick={() => update({ color: 'yellow' })}
              className={`w-6 h-6 rounded-md bg-amber-400 ${colorTheme === 'yellow' ? 'ring-2 ring-white' : 'opacity-70'}`}
              title="أصفر استوديو كلاسيكي"
              aria-label="لون النص أصفر" aria-pressed={colorTheme === 'yellow'}
            />
            <button
              type="button"
              onClick={() => update({ color: 'white' })}
              className={`w-6 h-6 rounded-md bg-white ${colorTheme === 'white' ? 'ring-2 ring-blue-500' : 'opacity-70'}`}
              title="أبيض عالي التباين"
              aria-label="لون النص أبيض" aria-pressed={colorTheme === 'white'}
            />
            <button
              type="button"
              onClick={() => update({ color: 'cyan' })}
              className={`w-6 h-6 rounded-md bg-cyan-400 ${colorTheme === 'cyan' ? 'ring-2 ring-white' : 'opacity-70'}`}
              title="سماوي هادئ"
              aria-label="لون النص سماوي" aria-pressed={colorTheme === 'cyan'}
            />
          </div>

          {/* Mirror Toggle (for physical hardware prompters) */}
          <button
            type="button"
            onClick={() => update({ mirrored: !isMirrored })}
            className={`p-2 rounded-lg transition-colors ${
              isMirrored ? 'bg-amber-700 text-white' : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
            }`}
            title={isMirrored ? 'إلغاء وضع المرآة للزجاج' : 'تفعيل وضع المرآة لعاكس الكاميرا'}
            aria-label="المرآة (M)" aria-pressed={isMirrored}
          >
            <FlipHorizontal className="w-4 h-4" />
          </button>

          {/* Font Size Controls */}
          <div className="flex items-center gap-1 bg-slate-900 px-2 py-1 rounded-lg border border-slate-800 text-xs">
            <Type className="w-3.5 h-3.5 text-slate-400" aria-hidden />
            <button
              type="button"
              onClick={() => changeFont(-4)}
              className="px-1.5 py-0.5 hover:bg-slate-800 rounded font-bold"
              title="تصغير الخط"
              aria-label="تصغير الخط"
            >
              -
            </button>
            <output aria-label="حجم الخط" className="w-6 text-center font-mono">{fontSize}</output>
            <button
              type="button"
              onClick={() => changeFont(4)}
              className="px-1.5 py-0.5 hover:bg-slate-800 rounded font-bold"
              title="تكبير الخط"
              aria-label="تكبير الخط"
            >
              +
            </button>
          </div>

          {/* Speed Controls */}
          <label className="flex items-center gap-2 text-sm flex-1 min-w-48"><span className="whitespace-nowrap">سرعة التمرير</span><input aria-label="سرعة التمرير" type="range" min="6" max="180" step="6" value={scrollSpeed} onChange={e => update({ speed: Number(e.target.value) })} className="w-full min-w-16 h-11 accent-amber-400"/><output className="w-9 shrink-0 tabular-nums">{scrollSpeed}</output></label>
          <button type="button" aria-label="ملء الشاشة (F)" title="ملء الشاشة (F)" className="p-2 bg-zinc-800 rounded-md" onClick={() => void toggleFullscreen()}>{fullscreen ? <Minimize2 size={20}/> : <Maximize2 size={20}/>}</button>
          {followId && <label className="flex items-center gap-2 min-h-11 text-sm"><input type="checkbox" checked={followDirector} onChange={e => setFollowDirector(e.target.checked)}/>متابعة المخرج</label>}

          {/* Close Prompter */}
          <button
            type="button"
            onClick={handleClose}
            className="p-2 bg-slate-900 hover:bg-red-900/50 text-slate-300 hover:text-red-300 rounded-lg transition-colors"
            title="خروج من شاشة الملقن (Esc)"
            aria-label="إغلاق الملقّن"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>
      {displayError && <p role="alert" className="px-3 py-2 text-red-300">{displayError}</p>}

      {/* Prompter Main Content & Segments Rail */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Segments Navigation Rail */}
        <div className="w-64 bg-slate-950 border-l border-slate-900 flex flex-col shrink-0 hidden md:flex">
          <div className="p-3 border-b border-slate-900 text-xs font-bold text-zinc-300">
            {isBulletin ? 'تسلسل قصص النشرة' : 'تسلسل فقرات الحلقة'} ({segments.length})
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {segments.map((seg, idx) => {
              const isActive = idx === currentSegmentIndex;
              return (
                <button
                  key={seg.id || idx}
                  aria-current={isActive ? 'true' : undefined}
                  type="button"
                  onClick={() => handleSelectSegment(idx)}
                  className={`w-full text-right p-2.5 rounded-xl text-xs transition-all ${
                    isActive
                      ? 'bg-amber-400/20 text-amber-300 border border-amber-400/40 font-bold'
                      : 'text-zinc-300 hover:bg-slate-900 hover:text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-mono text-xs text-zinc-300">#{seg.orderIndex || idx + 1}</span>
                    <span className="tabular-nums text-xs text-zinc-300">{segmentClock(seg.durationSeconds || 0)}</span>
                  </div>
                  <div className="truncate text-xs">{seg.title}</div>
                  {seg.presenterName && (
                    <div className="text-xs text-zinc-300 mt-0.5 truncate">
                      المقدم: {seg.presenterName}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Center Prompter Reading View */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-black relative">
          {/* Eyeline Marker (Horizontal line across reading area) */}
          <div ref={readingLineRef} className="absolute top-1/3 left-0 right-0 h-14 border-y border-red-500/20 bg-red-500/5 pointer-events-none z-10 flex items-center justify-between px-4">
            <span aria-hidden="true" className="text-xs text-red-300">خط القراءة</span>
          </div>
          <p role="status" className={scriptNotice || showingLastApproved ? 'pointer-events-none absolute start-3 top-3 z-20 rounded-md bg-zinc-900 px-3 py-2 text-sm text-amber-300' : 'sr-only'}>
            {showingLastApproved ? 'النص المعتمد السابق · بانتظار اعتماد التصحيح' : scriptNotice}
          </p>

          {/* Reading Text Container */}
          <div
            ref={scrollContainerRef}
            tabIndex={0} role="region" aria-label="نص الملقّن"
            onWheel={() => setIsPlaying(false)} onTouchStart={() => setIsPlaying(false)} onPointerDown={() => setIsPlaying(false)}
            className={`flex-1 overflow-y-auto [overflow-anchor:none] px-6 sm:px-16 py-32 transition-transform duration-100 ${
              isMirrored ? 'scale-x-[-1]' : ''
            }`}
          >
            {activeSegment ? (
              <div className="max-w-4xl mx-auto space-y-8">
                {/* Segment Meta Info Header */}
                <div className="border-b border-slate-800 pb-4">
                  <div className="text-amber-400/80 tabular-nums text-sm mb-1">
                    {isBulletin ? 'القصة' : 'الفقرة'}: {activeSegment.orderIndex || currentSegmentIndex + 1} • النوع: {segmentTypeName(activeSegment as any)} • المدة: {segmentClock(activeSegment.durationSeconds || 0)}
                  </div>
                  <h1 className="text-2xl sm:text-4xl font-bold text-white">
                    {activeSegment.title}
                  </h1>
                  <div className="mt-2 space-y-1 text-slate-200">
                    <AirSourceStatus connected={connected} />
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm">{followDirector && followId ? 'القراءة تتابع اختيار المخرج' : 'موضع القراءة على هذا الجهاز'}</p>
                      {followId && !followDirector && (
                        <button
                          type="button"
                          onClick={() => setFollowDirector(true)}
                          className="min-h-9 rounded-lg border border-amber-400 bg-amber-500/20 px-3 py-1 text-xs font-bold text-amber-200 hover:bg-amber-500/30"
                        >
                          وضع يدوي — العودة لمتابعة المخرج
                        </button>
                      )}
                    </div>
                    {segments[currentSegmentIndex + 1] && <p className="text-sm break-words">التالي · {segments[currentSegmentIndex + 1].title} · {segmentClock(segments[currentSegmentIndex + 1].durationSeconds || 0)}</p>}
                  </div>
                  {activeSegment.presenterName && (
                    <div className="text-sm text-slate-500 mt-2">
                      مقدم الفقرة: <span className="text-slate-200 font-semibold">{activeSegment.presenterName}</span>
                    </div>
                  )}
                </div>

                {/* Script Body */}
                <div
                  style={{ fontSize: `${fontSize}px`, lineHeight: 1.7, overflowWrap: 'anywhere' }}
                  className={`font-sans font-medium text-right leading-relaxed ${themeTextColor}`}
                >
                  <div ref={scriptRef} />
                  {!scriptSource && !showingLastApproved && (
                    <div className="text-zinc-400 text-center py-20">
                      [لا يوجد نص أوتوكيو مكتوب {isBulletin ? 'لهذه القصة' : 'لهذه الفقرة'} - اعتمد على الملاحظات الإخراجية]
                    </div>
                  )}
                </div>

                {/* Segment Technical Notes */}
                {!isBulletin && activeSegment.notes && (
                  <div className="mt-12 p-4 bg-slate-900/80 rounded-xl border border-slate-800 text-sm text-amber-200/90">
                    <span className="font-bold block mb-1 text-amber-400">ملاحظات المخرج وغرفة التحكم:</span>
                    {activeSegment.notes}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-center h-full text-slate-600">
                {isBulletin ? 'لا توجد قصص للعرض في هذه النشرة' : 'لا توجد فقرات للعرض في هذا الرانداون'}
              </div>
            )}
          </div>

          {/* Bottom Playback Control Bar */}
          <div className="p-3 bg-zinc-950 border-t border-zinc-700 flex flex-wrap gap-2 items-center justify-between shrink-0 z-20">
            {/* Segment switch buttons */}
            <div className="flex items-center gap-2 w-full md:w-auto">
              <button
                type="button"
                disabled={currentSegmentIndex === 0}
                onClick={() => handleSelectSegment(currentSegmentIndex - 1)}
                className="flex items-center gap-1 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-30 rounded-lg text-xs text-slate-300 font-semibold transition-colors"
              >
                <ChevronRight className="w-4 h-4" />
                <span className="hidden sm:inline">الفقرة السابقة</span><span className="sr-only sm:hidden">الفقرة السابقة</span>
              </button>
              <select aria-label="الفقرة المعروضة" value={currentSegmentIndex} onChange={e => handleSelectSegment(Number(e.target.value))} disabled={!segments.length} className="bg-zinc-800 text-white min-h-11 min-w-0 flex-1 md:w-48 text-sm rounded-md px-2">{segments.map((seg, idx) => <option key={seg.id} value={idx}>{idx + 1}. {seg.title}</option>)}</select>

              <button
                type="button"
                disabled={currentSegmentIndex >= segments.length - 1}
                onClick={() => handleSelectSegment(currentSegmentIndex + 1)}
                className="flex items-center gap-1 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-30 rounded-lg text-xs text-slate-300 font-semibold transition-colors"
              >
                <span className="hidden sm:inline">الفقرة التالية</span><span className="sr-only sm:hidden">الفقرة التالية</span>
                <ChevronLeft className="w-4 h-4" />
              </button>
            </div>

            {/* Play/Pause & Reset */}
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleResetScroll}
                className="p-2.5 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-xl transition-colors"
                title="إعادة التمرير للبداية"
                aria-label="إعادة التمرير للبداية"
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={handleTogglePlay}
                disabled={!activeSegment}
                className={`flex items-center gap-2 px-6 py-2 rounded-xl text-sm font-bold shadow-md transition-all ${
                  isPlaying
                    ? 'bg-amber-400 hover:bg-amber-300 text-black'
                    : 'bg-blue-600 hover:bg-blue-700 text-white'
                }`}
              >
                {isPlaying ? (
                  <>
                    <Pause className="w-4 h-4 fill-current" />
                    إيقاف مؤقت
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4 fill-current" />
                    بدء التمرير
                  </>
                )}
              </button>
            </div>

            {/* Elapsed Timer */}
            <div className="flex items-center gap-2 font-mono text-sm text-slate-300 bg-slate-900 px-3 py-1.5 rounded-lg border border-slate-800">
              <Clock className="w-4 h-4 text-amber-400" />
              <span>{formatTimer(elapsedSeconds)}</span>
              <span className="text-2xs text-slate-500 font-sans">مدة الإلقاء</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
