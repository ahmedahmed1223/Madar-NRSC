/** Live broadcast coordination shared by the server (authority) and every screen. */
import { departmentIdOf } from './departments';
import type { PresenterReading } from './presenterTiming';

export interface OnAirLogEntry {
  operatorName?: string;
  segmentId: string;
  title: string;
  startedAt: string;
  endedAt?: string;
  /** Captured when the director takes the segment. Null means it is not a whole-segment read. */
  reading?: PresenterReading | null;
}

/** One row per episode (id = episodeId). Times are stamped by the server. */
export interface OnAirState {
  id: string;
  episodeId: string;
  episodeTitle: string;
  programName?: string;
  status: 'LIVE' | 'ENDED';
  startedAt: string;
  endedAt?: string;
  currentSegmentId: string;
  segmentStartedAt: string;
  operatorId?: string;
  operatorName?: string;
  controlRequest?: { userId: string; name: string; at: string };
  transferredAt?: string;
  log: OnAirLogEntry[];
}

export type AirControlAction = 'request' | 'accept' | 'decline' | 'cancel' | 'recover' | 'takeover';

/** A quiet rundown is not proof that a director has left. Never transfer automatically. */
export function airRecoveryWait(state: OnAirState, now: number): number | null {
  if (state.status !== 'LIVE' || !state.controlRequest?.userId || !state.operatorId) return null;
  const last = Math.max(Date.parse(state.controlRequest.at), Date.parse(state.startedAt),
    Date.parse(state.segmentStartedAt), state.transferredAt == null ? 0 : Date.parse(state.transferredAt));
  return Number.isFinite(last) ? Math.max(0, Math.ceil((last + 120_000 - now) / 1000)) : null;
}

export function recoveryReasonError(reason: unknown): string | null {
  return typeof reason === 'string' && reason.trim().replace(/\s+/g, ' ').length >= 10 && reason.trim().length <= 300
    ? null : 'اكتب سبب استلام التحكم في 10 إلى 300 حرف.';
}

export function canControlOnAir(user: { id: string } | null | undefined, can: (p: string) => boolean): boolean {
  return !!user && can('onair.control');
}

const playable = (rundown: any[]) => (rundown || []).filter((s) => s && s.id);

export interface LiveTiming {
  index: number;
  current: any | null;
  next: any | null;
  /** Seconds since the current segment started. */
  elapsed: number;
  /** Planned seconds left in the current segment (negative = overrunning). */
  remaining: number;
  /** Seconds the show is behind (+) or ahead (-) of the rundown plan. */
  drift: number;
  /** Seconds on air since the show started. */
  onAirSeconds: number;
}

export function liveTiming(state: OnAirState | null | undefined, episode: any, now = Date.now()): LiveTiming | null {
  if (!state || !episode) return null;
  const rundown = playable(episode.rundown);
  const index = rundown.findIndex((s) => s.id === state.currentSegmentId);
  const current = index >= 0 ? rundown[index] : null;
  const end = state.status === 'ENDED' && state.endedAt ? new Date(state.endedAt).getTime() : now;
  const segStart = new Date(state.segmentStartedAt).getTime();
  const showStart = new Date(state.startedAt).getTime();
  const elapsed = Math.max(0, Math.round((end - segStart) / 1000));
  const planned = Number(current?.durationSeconds) || 0;
  const plannedStart = rundown.slice(0, Math.max(index, 0)).reduce((sum, s) => sum + (Number(s.durationSeconds) || 0), 0);
  const actualStart = Math.round((segStart - showStart) / 1000);
  const overrun = Math.max(0, elapsed - planned);
  return {
    index,
    current,
    next: index >= 0 ? rundown[index + 1] || null : null,
    elapsed,
    remaining: planned - elapsed,
    drift: actualStart - plannedStart + overrun,
    onAirSeconds: Math.max(0, Math.round((end - showStart) / 1000)),
  };
}

export const formatClock = (seconds: number) => {
  const sign = seconds < 0 ? '-' : '';
  const s = Math.abs(Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${sign}${h ? `${h}:` : ''}${pad(m)}:${pad(sec)}`;
};

// ---------------------------------------------------------------------------
// On-air alerts (cues)
// ---------------------------------------------------------------------------

export interface Cue {
  id: string;
  episodeId?: string;
  purpose?: 'PROMPTER_CORRECTION';
  /** Empty = everyone. */
  targetDepartmentIds: string[];
  targetUserId?: string;
  /** Presenter instructions expire promptly even when delivery was delayed by a disconnection. */
  expiresAt?: string;
  message: string;
  level: 'info' | 'standby' | 'urgent';
  fromId: string;
  fromName: string;
  createdAt: string;
  acks: { userId: string; userName: string; at: string }[];
}

export const PRESENTER_INSTRUCTION_MS = 60_000;

export const PRESENTER_INSTRUCTIONS: { message: string; level: Cue['level'] }[] = [
  { message: 'اختصر خلال 30 ث', level: 'urgent' },
  { message: 'انتقل للضيف', level: 'info' },
  { message: 'التجهيز للفاصل', level: 'standby' },
];

export const CUE_PRESETS: { message: string; level: Cue['level'] }[] = [
  { message: 'استعداد — الفقرة التالية بعد دقيقة', level: 'standby' },
  { message: 'دقيقة واحدة متبقية', level: 'standby' },
  { message: '30 ثانية', level: 'urgent' },
  { message: 'اختصر الفقرة', level: 'urgent' },
  { message: 'مدّ الفقرة', level: 'info' },
  { message: 'الضيف جاهز على الخط؟', level: 'info' },
  { message: 'تحقق من الصوت', level: 'urgent' },
  { message: 'الشارة جاهزة؟', level: 'standby' },
];

/** Alerts stay prominent for a few minutes; older ones are history. */
export const CUE_ACTIVE_MS = 10 * 60 * 1000;

export function isCueActive(cue: Cue, now = Date.now()): boolean {
  const created = Date.parse(cue.createdAt);
  const expires = cue.expiresAt ? Date.parse(cue.expiresAt) : created + CUE_ACTIVE_MS;
  return Number.isFinite(created) && now < expires;
}

type CueRecipient = { id: string; role?: string; departmentId?: string; department?: string };

export function isPresenterAccount(user: CueRecipient): boolean {
  return user.role === 'PRESENTER' || departmentIdOf(user) === 'presenters';
}

export function isPresenterInstructionRecipient(cue: Cue, user: CueRecipient): boolean {
  if (!cue.expiresAt || cue.purpose === 'PROMPTER_CORRECTION' || cue.fromId === user.id) return false;
  if (cue.targetUserId) return cue.targetUserId === user.id;
  return cue.targetDepartmentIds.includes('presenters') && isPresenterAccount(user);
}

export function isCueForUser(cue: Cue, user: CueRecipient): boolean {
  if (cue.fromId === user.id) return false;
  if (cue.targetUserId === user.id || isPresenterInstructionRecipient(cue, user)) return true;
  return cue.targetDepartmentIds.length === 0 || cue.targetDepartmentIds.includes(departmentIdOf(user));
}
