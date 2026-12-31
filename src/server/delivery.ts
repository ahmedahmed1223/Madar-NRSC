/**
 * Delivers bell notifications by e-mail (SMTP) and Web Push to phones/desktops, following each
 * colleague's preferences. Runs on a timer: new notification rows since the last run are read
 * from the database, so nothing is lost across restarts and nothing old is re-sent.
 */
import * as webpush from 'web-push';
import { Agent } from 'node:https';
import { createHash } from 'node:crypto';
import { canonicalMessageChannel, parseChannel } from '../shared/chat';
import { taskAssignedTo } from '../shared/assignedWork';
import { isTaskClosed } from '../shared/taskWorkflow';
import { isTaskEscalationRecipient, taskEscalationContext, taskEscalationNoticeId, taskEscalationNoticeKey } from './taskEscalation';
import { ENTITY_ID_PATTERN, type CollectionName } from '../shared/collections';
import { departmentsOf } from '../shared/departments';
import type { User } from '../types';
import { buildAuthContext } from './auth';
import { canRead } from './policy';
import { handoverRosterMembers, handoverVisible } from './shiftHandovers';
import nodemailer, { type Transporter } from 'nodemailer';
import type { NewsroomDatabase } from './db';
import type { AppConfig } from './config';
import { logger } from './logger';
import { prefsOf, writeNotification } from './notifications';
import { categoryName, inQuietHours, wantsDelivery } from '../shared/notifications';
import { validZone } from '../shared/dateFormat';
import { moduleForLink } from '../shared/moduleAccess';
import { moduleAllowedForUser } from './moduleAccess';
import { allowedPushEndpoint, lookupPublicAddress } from './networkDestinations';

const CURSOR_KEY = 'notify_delivery_rev';
const ACCEPTED_KEY = 'notify_delivery_accepted';
const RETRY_PREFIX = 'notify_delivery_retry/';
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');
type Retry = { dbId: string; rev: number; channel: string; attempt: number; due: number };
type Progress = { base: number; rev: number; channels: string[] };
const retryKey = ({ due, rev, channel }: Retry) => RETRY_PREFIX + due + '/' + rev + '/' + channel;
/** Notifications older than this when the worker sees them (e.g. after downtime) stay in the bell only. */
const MAX_AGE_MS = 60 * 60 * 1000;
const BATCH = 200;
const NEW_SCAN_LIMIT = 4 * BATCH;
const NEW_SCAN_SLICE_MS = 10_000;
const DIGEST_RETENTION_MS = 24 * 60 * 60 * 1000;
const DIGEST_DELIVERY_MS = 5 * 60 * 1000;
const pushAgent = new Agent({ lookup: lookupPublicAddress });

export interface DeliveryStats {
  push: number;
  email: number;
  skipped: number;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

/** Keys from the environment, or generated once and kept in the database. */
export function vapidKeys(db: NewsroomDatabase, config: AppConfig): VapidKeys {
  if (config.vapid.publicKey && config.vapid.privateKey) return { publicKey: config.vapid.publicKey, privateKey: config.vapid.privateKey };
  const stored = db.getMeta('vapid_keys');
  if (stored) return JSON.parse(stored) as VapidKeys;
  const keys = webpush.generateVAPIDKeys();
  db.setMeta('vapid_keys', JSON.stringify(keys));
  return keys;
}

let transporter: Transporter | null = null;
function mailer(config: AppConfig): Transporter | null {
  if (!config.mail) return null;
  transporter ??= nodemailer.createTransport({
    host: config.mail.host,
    port: config.mail.port,
    secure: config.mail.secure,
    // Bound transport setup and idle waits; losing a response is not an explicit SMTP rejection.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    dnsTimeout: 10_000,
    socketTimeout: 30_000,
    auth: config.mail.user ? { user: config.mail.user, pass: config.mail.pass } : undefined,
    // Never read local files or URLs while building a message.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return transporter;
}

export const mailEnabled = (config: AppConfig) => !!config.mail;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Absolute link that opens the app on the notification's target. */
export function openUrl(config: AppConfig, linkUrl: string | undefined): string {
  const base = (config.appUrl || '').replace(/\/+$/, '');
  const path = linkUrl ? `/?open=${encodeURIComponent(linkUrl)}` : '/';
  return `${base}${path}`;
}

export function notificationEmail(n: { title: string; message: string; category?: string; linkUrl?: string }, config: AppConfig) {
  const link = openUrl(config, n.linkUrl);
  const absolute = /^https?:\/\//.test(link);
  const html = `<!doctype html><html lang="ar" dir="rtl"><body style="margin:0;background:#f1f5f9;font-family:'IBM Plex Sans Arabic',Tahoma,Arial,sans-serif">
<div style="max-width:560px;margin:24px auto;background:#fff;border-radius:12px;border:1px solid #e2e8f0;overflow:hidden;text-align:right">
<div style="background:#1e3a8a;color:#fff;padding:14px 20px;font-weight:bold">مدار — ${escapeHtml(categoryName(n.category))}</div>
<div style="padding:20px">
<h2 style="margin:0 0 10px;font-size:18px;color:#0f172a">${escapeHtml(n.title)}</h2>
<p style="margin:0 0 18px;font-size:14px;line-height:1.8;color:#334155;white-space:pre-line">${escapeHtml(n.message)}</p>
${absolute ? `<a href="${escapeHtml(link)}" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-size:14px">فتح في مدار</a>` : ''}
</div>
<div style="padding:12px 20px;font-size:11px;color:#94a3b8;border-top:1px solid #f1f5f9">تصلك هذه الرسالة حسب إعدادات «تنبيهاتي» في مدار، ويمكنك تغييرها من هناك.</div>
</div></body></html>`;
  const text = `${n.title}\n\n${n.message}${absolute ? `\n\n${link}` : ''}`;
  return { subject: `مدار: ${n.title}`, html, text };
}

export async function sendEmail(config: AppConfig, to: string, content: { subject: string; html: string; text: string }) {
  const t = mailer(config);
  if (!t || !config.mail) throw new Error('البريد غير مهيأ (SMTP_HOST)');
  await t.sendMail({ from: config.mail.from, to, subject: content.subject, html: content.html, text: content.text });
}

/**
 * Apple's push service rejects a contact that is not an https address or a mailto with a real domain
 * (for example `mailto:admin@localhost`, the fallback when no mail settings exist), so Safari and
 * iPhone alerts fail while Chrome still works. Prefer the station's https address in that case.
 */
export function vapidContact(subject: string, appUrl?: string): string {
  const usable = /^https:\/\//i.test(subject) ||
    /^mailto:[^@\s]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(subject) && !/\.(local|localhost|internal|lan)$/i.test(subject);
  if (usable) return subject;
  try {
    const url = new URL(appUrl || '');
    if (url.protocol === 'https:') return url.origin;
  } catch { /* keep the configured value */ }
  return subject;
}

type PushOptions = {
  endpoint?: string; expiresAt?: number; stillAllowed?: () => boolean;
  include?: (channel: string) => boolean;
  settle?: (channel: string, temporary: boolean) => void;
};
/** Sends to the user's devices, or only an exact subscription when requested. */
export function sendPush(db: NewsroomDatabase, config: AppConfig, userId: string, payload: Record<string, unknown>, options?: PushOptions & { endpoint?: undefined }): Promise<number>;
export function sendPush(db: NewsroomDatabase, config: AppConfig, userId: string, payload: Record<string, unknown>, options: PushOptions & { endpoint: string }): Promise<number | null>;
export async function sendPush(db: NewsroomDatabase, config: AppConfig, userId: string, payload: Record<string, unknown>, options: PushOptions = {}): Promise<number | null> {
  const subs = db.listPushSubscriptions(userId).filter(s => options.endpoint === undefined || s.endpoint === options.endpoint);
  if (!subs.length) return options.endpoint === undefined ? 0 : null;
  const keys = vapidKeys(db, config);
  const expiresAt = options.expiresAt ?? Date.now() + MAX_AGE_MS;
  let sent = 0;
  for (const s of subs) {
    const channel = 'push-' + fingerprint(s.endpoint);
    if (options.include && !options.include(channel)) continue;
    const ttl = Math.min(3600, Math.floor((expiresAt - Date.now()) / 1000));
    if (ttl <= 0 || options.stillAllowed?.() === false) break;
    // Do not use a snapshot if a device changed account or rotated its keys while this send was waiting.
    if (!db.listPushSubscriptions(userId).some(current => current.endpoint === s.endpoint && current.auth === s.auth && current.p256dh === s.p256dh)) continue;
    // Old subscriptions may predate the endpoint policy.
    if (!allowedPushEndpoint(s.endpoint)) {
      db.deletePushSubscription(s.endpoint, userId, s);
      continue;
    }
    let temporary = false;
    try {
      await webpush.sendNotification({ endpoint: new URL(s.endpoint).href, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ ...payload, expiresAt }), {
        vapidDetails: { subject: vapidContact(config.vapid.subject, config.appUrl), publicKey: keys.publicKey, privateKey: keys.privateKey },
        TTL: ttl,
        urgency: payload.urgent ? 'high' : 'normal',
        timeout: 10_000,
        agent: pushAgent,
      });
      sent++;
    } catch (err: any) {
      if (err?.statusCode === 404 || err?.statusCode === 410) db.deletePushSubscription(s.endpoint, userId, s);
      else {
        const status = Number(err?.statusCode);
        temporary = status === 429 || (status >= 500 && status < 600);
        logger.warn('push delivery failed', { status: Number.isInteger(status) ? status : undefined, temporary });
      }
    }
    // Storage errors are not a provider rejection. Stop rather than skipping the device.
    options.settle?.(channel, temporary);
  }
  return sent;
}

let running: Promise<DeliveryStats> | null = null;

/** Establish the first cursor before new startup notifications are written. */
export function initializeNotificationDelivery(db: NewsroomDatabase): boolean {
  const cursor = db.getMeta(CURSOR_KEY);
  if (cursor !== null && Number.isFinite(Number(cursor))) return false;
  db.setMeta(CURSOR_KEY, String(db.currentRev()));
  return true;
}

/**
 * Minutes since midnight on the station clock (settings.defaultTimezone): quiet hours are the
 * colleague's evening at the station, whatever time zone the server process runs in.
 */
export function stationMinutes(db: NewsroomDatabase, now = Date.now()): number {
  const zone = validZone((db.getRow('settings', 'singleton')?.d as any)?.defaultTimezone);
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now));
    const value = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const minutes = value('hour') * 60 + value('minute');
    if (Number.isFinite(minutes)) return minutes;
  } catch {
    // An unknown zone falls back to the server clock.
  }
  const local = new Date(now);
  return local.getHours() * 60 + local.getMinutes();
}

/** Protected links are checked again immediately before delivery, not just when the inbox row was written. */
function protectedPushAllowed(
  db: NewsroomDatabase,
  user: User,
  n: { linkUrl?: string; category?: string; senderId?: string },
): boolean {
  if (!n.linkUrl || !/^\/(messages|tasks)(?:[/?#]|$)/.test(n.linkUrl)) return true;
  const path = n.linkUrl.split(/[?#]/, 1)[0];
  if (path === '/tasks' || path === '/messages') return true;
  const match = /^\/(messages|tasks)\/([^/]+)(?:\/entry\/([^/]+))?$/.exec(path);
  if (!match) return false;
  let id: string;
  let entry: string | undefined;
  try {
    id = decodeURIComponent(match[2]);
    entry = match[3] === undefined ? undefined : decodeURIComponent(match[3]);
  } catch { return false; }
  if (id === '.' || id === '..') return false;
  const lookup = (collection: CollectionName, key: string) => db.getRow(collection, key)?.d;
  const auth = buildAuthContext(db, user, 'push-delivery');
  if (match[1] === 'tasks') {
    if (entry !== undefined || !ENTITY_ID_PATTERN.test(id)) return false;
    const task = lookup('tasks', id);
    if (!task || task.deletedAt || !canRead(auth, 'tasks', task, lookup)) return false;
    return n.category !== 'assignment' || task.creatorId === user.id || taskAssignedTo(task, user.id);
  }
  const channel = parseChannel(id, departmentsOf(lookup('settings', 'singleton')));
  if (!channel) return false;
  if (channel.kind === 'dm' && !channel.userIds.includes(user.id)) return false;
  if (channel.kind === 'group') {
    const group = lookup('conversations', channel.id);
    if (!group || group.deletedAt || !canRead(auth, 'conversations', group, lookup)) return false;
  }
  if (entry !== undefined) {
    if (!ENTITY_ID_PATTERN.test(entry)) return false;
    const msg = lookup('messages', entry);
    return !!msg && !msg.deletedAt && canonicalMessageChannel(msg.channel) === canonicalMessageChannel(id) && canRead(auth, 'messages', msg, lookup);
  }
  if (channel.kind === 'dm' || channel.kind === 'group') return true;
  return canRead(auth, 'messages', { channel: id }, lookup);
}

/** Only an exact, currently accessible conversation or task may replace another device alert. */
function pushGroupLabel(
  db: NewsroomDatabase,
  user: User,
  n: { linkUrl?: string; category?: string; urgent?: boolean; senderId?: string; priority?: string },
): string | undefined {
  if (n.urgent || /^(urgent|critical|high)$/i.test(n.priority || '') || !n.linkUrl) return undefined;
  const match = /^\/(messages|tasks)\/([^/?#]+)(?:\/entry\/([^/?#]+))?$/.exec(n.linkUrl);
  if (!match) return undefined;
  let id: string;
  try { id = decodeURIComponent(match[2]); } catch { return undefined; }
  if (id === '.' || id === '..' || (match[2] !== id && match[2] !== encodeURIComponent(id))) return undefined;

  if (match[1] === 'messages' && (n.category === 'message' || n.category === 'channel-message')) {
    const channel = parseChannel(id, departmentsOf(db.getRow('settings', 'singleton')?.d));
    if (!channel || !n.senderId || n.senderId === user.id) return undefined;
    if (channel.kind === 'dm' && n.category === 'message') {
      return channel.userIds.includes(user.id) && channel.userIds.includes(n.senderId) ? 'رسالة في مدار' : undefined;
    }
    if (channel.kind === 'group' && n.category === 'message') {
      const group = db.getRow('conversations', channel.id)?.d;
      return group && !group.deletedAt && Array.isArray(group.memberIds) && group.memberIds.includes(user.id) &&
        group.memberIds.includes(n.senderId) ? 'رسالة في مدار' : undefined;
    }
    if (channel.kind !== 'dm' && channel.kind !== 'group' && n.category === 'channel-message') {
      const seen = db.getRow('chatReads', user.id)?.d?.seen;
      if (seen && Object.hasOwn(seen, id) && canRead(buildAuthContext(db, user, 'push-delivery'), 'messages', { channel: id })) {
        return 'رسالة في مدار';
      }
    }
  }
  if (match[1] === 'tasks' && !match[3] && ENTITY_ID_PATTERN.test(id) &&
      (n.category === 'assignment' || n.category === 'assignment-reminder' || n.category === 'mention')) {
    const task = db.getRow('tasks', id)?.d;
    if (!task || task.deletedAt || !/^(normal|medium|low)$/i.test(task.priority || '')) return undefined;
    if (canRead(buildAuthContext(db, user, 'push-delivery'), 'tasks', task, (collection: CollectionName, key) => db.getRow(collection, key)?.d)) {
      return 'تحديث مهمة في مدار';
    }
  }
  return undefined;
}

const digestRecordPaths = new Map<string, CollectionName>([
  ['announcements', 'announcements'], ['news', 'news'], ['wires', 'wires'], ['episodes', 'episodes'],
  ['cards', 'productionCards'], ['bulletins', 'bulletins'], ['diary', 'diary'], ['bookings', 'bookings'],
  ['requests', 'requests'], ['personal-tasks', 'personalTasks'],
]);

function quietDigestTargetAllowed(db: NewsroomDatabase, user: User, notice: { linkUrl?: string; category?: string; senderId?: string }) {
  if (!notice.linkUrl) return true;
  const path = notice.linkUrl.split(/[?#]/, 1)[0];
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return false;
  if (/^\/(tasks|messages)(?:\/|$)/.test(path)) return protectedPushAllowed(db, user, notice);
  if (/^\/[a-z-]+$/.test(path)) return true; // Top-level inbox notifications contain no record reference.
  const match = /^\/([a-z-]+)\/([^/]+)$/.exec(path);
  const handover = /^\/roster\/handover\/([^/]+)$/.exec(path);
  const rawId = match?.[2] || handover?.[1];
  if (!rawId) return false;
  let id: string;
  try { id = decodeURIComponent(rawId); } catch { return false; }
  if (id === '.' || id === '..' || !ENTITY_ID_PATTERN.test(id)) return false;
  const lookup = (collection: CollectionName, key: string) => db.getRow(collection, key)?.d;
  const auth = buildAuthContext(db, user, 'push-digest');
  if (handover) {
    const row = lookup('shiftHandovers', id);
    return !!row && !row.deletedAt && row.state === 'PUBLISHED' &&
      handoverVisible(db, auth, row) && handoverRosterMembers(db, row).includes(user.id);
  }
  const collection = digestRecordPaths.get(match![1]);
  const row = collection && lookup(collection, id);
  return !!collection && !!row && !row.deletedAt && canRead(auth, collection, row, lookup);
}

/** Restrict only notices backed by the scheduler's durable SLA marker. */
function staleSlaAllowed(db: NewsroomDatabase, id: string, recipientId: string, now: number): boolean {
  if (!/^sla-[a-f0-9]{32}$/.test(id) || !db.getMeta(taskEscalationNoticeKey(id))) return true;
  const n = db.getRow('notifications', id)?.d;
  const user = db.getRow('users', recipientId)?.d as User | undefined;
  if (!n || n.userId !== recipientId || n.isRead || n.inAppOnly || n.category !== 'assignment-reminder' || n.type !== 'TASK' ||
      !user || user.deletedAt || user.isActive === false || !moduleAllowedForUser(db, 'tasks', recipientId)) return false;
  const match = /^\/tasks\/([^/?#]+)$/.exec(n.linkUrl || '');
  if (!match) return false;
  let taskId: string;
  try { taskId = decodeURIComponent(match[1]); } catch { return false; }
  if (!ENTITY_ID_PATTERN.test(taskId)) return false;
  const task = db.getRow('tasks', taskId)?.d;
  const settings = db.getRow('settings', 'singleton')?.d;
  const due = Date.parse(task?.dueDate || '');
  const delay = settings?.taskWorkflow?.escalationMinutes;
  if (!task || task.deletedAt || isTaskClosed(task.status) || !['URGENT', 'CRITICAL'].includes(task.priority) ||
      !Number.isFinite(due) || !Number.isSafeInteger(delay) || delay < 1 || now < due + delay * 60_000 ||
      taskEscalationNoticeId(taskId, task.dueDate, recipientId) !== id) return false;
  const scope = taskEscalationContext(task, departmentsOf(settings), key => {
    const candidate = db.getRow('users', key)?.d;
    return candidate && !candidate.deletedAt && candidate.isActive !== false ? candidate : undefined;
  });
  return scope.override === undefined && isTaskEscalationRecipient(user, scope) && protectedPushAllowed(db, user, n);
}

/** Recheck original recipient, unread state, permissions and current preferences at release time. */
async function deliverQuietPushDigests(db: NewsroomDatabase, config: AppConfig, now: number): Promise<number> {
  const timestamp = new Date(now).toISOString();
  const minutes = stationMinutes(db, now);
  let sent = 0;
  db.cleanupQuietPush(timestamp);
  for (const userId of db.pendingQuietPushUsers(timestamp)) {
    const user = db.getRow('users', userId)?.d;
    const prefs = prefsOf(db, userId);
    const allowed = user && user.isActive !== false && !user.deletedAt && prefs?.quietPushMode === 'digest';
    if (allowed && inQuietHours(prefs, minutes)) continue;
    const noticeIds = db.claimQuietPush(userId, timestamp);
    if (!allowed || !noticeIds.length || !db.listPushSubscriptions(userId).length) continue;
    const eligible = noticeIds.filter(id => {
      const n = db.getRow('notifications', id)?.d;
      if (!n || n.userId !== userId || n.resolvedAt || n.isRead || n.urgent || n.inAppOnly === true || !wantsDelivery(prefs, n.category, 'push')) return false;
      const module = moduleForLink(n.linkUrl);
      return (!module || moduleAllowedForUser(db, module, userId)) && quietDigestTargetAllowed(db, user, n) && staleSlaAllowed(db, id, userId, now);
    });
    if (!eligible.length) continue;
    const eventId = 'madar-digest-' + createHash('sha256').update(JSON.stringify([userId, eligible.sort()])).digest('hex');
    sent += await sendPush(db, config, userId, {
      title: 'تنبيهات مدار المؤجّلة',
      body: 'عدد التنبيهات المؤجّلة: ' + new Intl.NumberFormat('ar').format(eligible.length) + '. افتح «تنبيهاتي» للتفاصيل.',
      url: openUrl(config, '/alerts').replace(/^https?:\/\/[^/]+/, ''),
      tag: eventId,
      eventId,
    }, { expiresAt: Date.now() + DIGEST_DELIVERY_MS }).catch(() => 0);
  }
  return sent;
}

type NoticeChange = ReturnType<NewsroomDatabase['collectionChangesSince']>[number];

/** One delivery pass; concurrent calls share the run. */
export function deliverPending(db: NewsroomDatabase, config: AppConfig, now = Date.now()): Promise<DeliveryStats> {
  if (running) return running;
  running = scanNotifications(db, config, now).finally(() => { running = null; });
  return running;
}

async function scanNotifications(db: NewsroomDatabase, config: AppConfig, now: number): Promise<DeliveryStats> {
  const stats: DeliveryStats = { push: 0, email: 0, skipped: 0 };
  if (initializeNotificationDelivery(db)) return stats; // Never replay history on first start.
  let cursor = Number(db.getMeta(CURSOR_KEY));
  const dbId = db.dbId;
  // The ordered scan needs only one partial row. Do not save addresses or notification text.
  const progress: Progress = JSON.parse(db.getMeta(ACCEPTED_KEY) || 'null') ?? { base: cursor, rev: cursor, channels: [] };
  async function deliver({ rev, row }: NoticeChange, retry?: Retry) {
    if (!retry) {
      if (progress.base === cursor && rev < progress.rev) return;
      if (progress.base !== cursor || rev !== progress.rev) Object.assign(progress, { base: cursor, rev, channels: [] });
    }
    const include = (channel: string) => retry ? retry.channel === channel : !progress.channels.includes(channel);
    // A provider acceptance and a local write cannot be atomic. Persist each result immediately.
    // Only explicit temporary rejection receives another attempt, with a bounded backoff.
    function settle(channel: string, temporary: boolean) {
      const attempt = (retry?.attempt ?? 0) + 1;
      const defer = temporary && attempt <= 5;
      const checkpoint = () => {
        if (retry) db.deleteMeta(retryKey(retry));
        else {
          progress.channels.push(channel);
          db.setMeta(ACCEPTED_KEY, JSON.stringify(progress));
        }
      };
      if (defer) db.transaction(() => {
        // Move rejected deliveries atomically, including when the cursor write fails.
        const next = { dbId, rev, channel, attempt, due: now + 60_000 * 2 ** (attempt - 1) };
        db.setMeta(retryKey(next), JSON.stringify(next));
        checkpoint();
      });
      else checkpoint();
      return defer;
    }
    const n = row.d;
    // Only brand-new, unread notifications addressed to one person.
    const created = n ? Date.parse(n.createdAt) : NaN;
    if (!n || row.v !== 1 || n.resolvedAt || n.isRead || n.inAppOnly === true || !n.userId || n.userId === 'all' || !Number.isFinite(created) || now - created >= MAX_AGE_MS) {
      stats.skipped++;
      return;
    }
    const user = db.getRow('users', n.userId)?.d;
    if (!user || user.isActive === false || user.deletedAt) return;
    const module = moduleForLink(n.linkUrl);
    const stillAllowed = () => staleSlaAllowed(db, row.id, n.userId, now);
    if ((module && !moduleAllowedForUser(db, module, n.userId)) || !protectedPushAllowed(db, user, n) || !stillAllowed()) {
      stats.skipped++;
      return;
    }
    const prefs = prefsOf(db, n.userId);
    if (!n.urgent && inQuietHours(prefs, stationMinutes(db, now))) {
      if (!retry && prefs?.quietPushMode === 'digest' && wantsDelivery(prefs, n.category, 'push') && db.listPushSubscriptions(n.userId).length) {
        // Insert before checkpointing the scan. Uniqueness makes an interrupted scan replay harmless.
        db.deferQuietPush(n.userId, row.id, new Date(Math.min(created, now) + DIGEST_RETENTION_MS).toISOString());
      } else stats.skipped++;
      return;
    }
    const failed: string[] = [];
    if ((!retry || retry.channel.startsWith('push-')) && wantsDelivery(prefs, n.category, 'push') && db.listPushSubscriptions(n.userId).length) {
      let deferred = false;
      let attempted = false;
      const group = pushGroupLabel(db, user, n);
      const sent = await sendPush(db, config, n.userId, {
        title: group || n.title,
        // Group display is not the inbox: do not expose an excerpt or claim an unread count.
        body: group ? 'افتح مدار للاطلاع على التفاصيل.' : n.message,
        url: openUrl(config, n.linkUrl).replace(/^https?:\/\/[^/]+/, ''),
        tag: group ? 'madar-group-' + createHash('sha256').update(JSON.stringify([n.userId, n.linkUrl?.split('/entry/', 1)[0]])).digest('hex') : n.id,
        ...(group ? { grouped: true } : {}),
        urgent: !!n.urgent,
        eventId: n.id,
      }, {
        expiresAt: Math.min(created, now) + MAX_AGE_MS, stillAllowed, include,
        settle(channel, temporary) {
          attempted = true;
          if (settle(channel, temporary)) deferred = true;
        },
      });
      stats.push += sent;
      if (attempted && !sent && !deferred) failed.push('إشعار الجهاز');
    }
    if (config.mail && user.email && wantsDelivery(prefs, n.category, 'email') && stillAllowed()) {
      const channel = 'email-' + fingerprint(user.email);
      if (include(channel)) {
        let status: number | undefined;
        try {
          await sendEmail(config, user.email, notificationEmail(n, config));
          stats.email++;
        } catch (error: any) {
          status = Number(error?.responseCode) || 0;
          logger.warn('e-mail delivery failed', { status });
        }
        const deferred = settle(channel, status !== undefined && status >= 400 && status < 500);
        if (status !== undefined && !deferred) failed.push('البريد الإلكتروني');
      }
    }
    if (failed.length && typeof n.senderId === 'string' && n.senderId !== n.userId) {
      const id = `delivery-${row.id}`;
      const sender = db.getRow('users', n.senderId)?.d;
      if (sender && sender.isActive !== false && !sender.deletedAt && !db.getRow('notifications', id, true)) {
        writeNotification(db, {
          userId: n.senderId, title: 'تعذّر توصيل أحد تنبيهاتك',
          message: `${n.title} — ${user.fullName} (${failed.join('، ')})`,
          linkUrl: n.linkUrl, category: 'system',
        }, { id, createdAt: new Date(now).toISOString() });
      }
    }
  }

  // A growing backlog must not indefinitely postpone digest delivery or
  // retries. Stop only between complete rows, preserving the per-channel
  // checkpoint and the ordered cursor if processing stops partway through a batch.
  const scanStarted = performance.now();
  let remaining = NEW_SCAN_LIMIT;
  while (remaining > 0) {
    const batch = db.collectionChangesSince('notifications', cursor, Math.min(BATCH, remaining));
    if (!batch.length) break;
    let processed = 0;
    for (const change of batch) {
      await deliver(change);
      processed++;
      if (performance.now() - scanStarted >= NEW_SCAN_SLICE_MS) break;
    }
    cursor = batch[processed - 1].rev;
    db.setMeta(CURSOR_KEY, String(cursor));
    remaining -= processed;
    if (processed < BATCH || performance.now() - scanStarted >= NEW_SCAN_SLICE_MS) break;
  }
  stats.push += await deliverQuietPushDigests(db, config, now);
  // Serve new alerts first. Re-check permissions and the exact revision before retrying.
  for (const { key, value } of db.listMetadataWithPrefix(RETRY_PREFIX, 25)) {
    const retry: Retry = JSON.parse(value);
    if (retry.dbId === dbId && key === retryKey(retry)) {
      if (retry.due > now) break;
      const [change] = db.collectionChangesSince('notifications', retry.rev - 1, 1);
      if (change?.rev === retry.rev) await deliver(change, retry);
    }
    // Also expire retries for notices that were read, replaced or are no longer allowed.
    if (db.getMeta(key) !== null) db.deleteMeta(key);
  }
  return stats;
}
