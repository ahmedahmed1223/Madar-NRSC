/**
 * Delivers bell notifications by e-mail (SMTP) and Web Push to phones/desktops, following each
 * colleague's preferences. Runs on a timer: new notification rows since the last run are read
 * from the database, so nothing is lost across restarts and nothing old is re-sent.
 */
import webpush from 'web-push';
import { Agent } from 'node:https';
import { createHash } from 'node:crypto';
import { parseChannel } from '../shared/chat';
import { ENTITY_ID_PATTERN, type CollectionName } from '../shared/collections';
import { departmentsOf } from '../shared/departments';
import type { User } from '../types';
import { buildAuthContext } from './auth';
import { canRead } from './policy';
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
/** Notifications older than this when the worker sees them (e.g. after downtime) stay in the bell only. */
const MAX_AGE_MS = 60 * 60 * 1000;
const BATCH = 200;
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

/** Sends to every registered device of the user; dead subscriptions are removed. */
export async function sendPush(db: NewsroomDatabase, config: AppConfig, userId: string, payload: Record<string, unknown>): Promise<number> {
  const subs = db.listPushSubscriptions(userId);
  if (!subs.length) return 0;
  const keys = vapidKeys(db, config);
  let sent = 0;
  for (const s of subs) {
    // Old subscriptions may predate the endpoint policy.
    if (!allowedPushEndpoint(s.endpoint)) {
      db.deletePushSubscription(s.endpoint, userId);
      continue;
    }
    try {
      await webpush.sendNotification({ endpoint: new URL(s.endpoint).href, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), {
        vapidDetails: { subject: config.vapid.subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
        TTL: 60 * 60,
        urgency: payload.urgent ? 'high' : 'normal',
        timeout: 10_000,
        agent: pushAgent,
      });
      sent++;
    } catch (err: any) {
      if (err?.statusCode === 404 || err?.statusCode === 410) db.deletePushSubscription(s.endpoint);
      else logger.warn('push delivery failed', { userId, status: err?.statusCode, code: err?.code });
    }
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

/** Only an exact, currently accessible conversation or task may replace another device alert. */
function pushGroupLabel(
  db: NewsroomDatabase,
  user: User,
  n: { linkUrl?: string; category?: string; urgent?: boolean; senderId?: string; priority?: string },
): string | undefined {
  if (n.urgent || /^(urgent|critical|high)$/i.test(n.priority || '') || !n.linkUrl) return undefined;
  const match = /^\/(messages|tasks)\/([^/?#]+)$/.exec(n.linkUrl);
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
  if (match[1] === 'tasks' && ENTITY_ID_PATTERN.test(id) &&
      (n.category === 'assignment' || n.category === 'assignment-reminder' || n.category === 'mention')) {
    const task = db.getRow('tasks', id)?.d;
    if (!task || task.deletedAt || !/^(normal|medium|low)$/i.test(task.priority || '')) return undefined;
    if (canRead(buildAuthContext(db, user, 'push-delivery'), 'tasks', task, (collection: CollectionName, key) => db.getRow(collection, key)?.d)) {
      return 'تحديث مهمة في مدار';
    }
  }
  return undefined;
}

/** One delivery pass; concurrent calls share the run. */
export function deliverPending(db: NewsroomDatabase, config: AppConfig, now = Date.now()): Promise<DeliveryStats> {
  if (running) return running;
  running = (async () => {
    const stats: DeliveryStats = { push: 0, email: 0, skipped: 0 };
    let cursor = Number(db.getMeta(CURSOR_KEY));
    if (initializeNotificationDelivery(db)) {
      // First run: start from now, never replay history.
      return stats;
    }
    for (;;) {
      const batch = db.collectionChangesSince('notifications', cursor, BATCH);
      if (!batch.length) break;
      for (const { rev, row } of batch) {
        cursor = rev;
        const n = row.d;
        // Only brand-new, unread notifications addressed to one person.
        if (!n || row.v !== 1 || n.isRead || !n.userId || n.userId === 'all' || now - Date.parse(n.createdAt) > MAX_AGE_MS) {
          stats.skipped++;
          continue;
        }
        const user = db.getRow('users', n.userId)?.d;
        if (!user || user.isActive === false) continue;
        const module = moduleForLink(n.linkUrl);
        if (module && !moduleAllowedForUser(db, module, n.userId)) {
          stats.skipped++;
          continue;
        }
        const prefs = prefsOf(db, n.userId);
        if (!n.urgent && inQuietHours(prefs, stationMinutes(db, now))) {
          stats.skipped++;
          continue;
        }
        const failed: string[] = [];
        if (wantsDelivery(prefs, n.category, 'push') && db.listPushSubscriptions(n.userId).length) {
          const group = pushGroupLabel(db, user, n);
          const sent = await sendPush(db, config, n.userId, {
            title: group || n.title,
            // Group display is not the inbox: do not expose an excerpt or claim an unread count.
            body: group ? 'افتح مدار للاطلاع على التفاصيل.' : n.message,
            url: openUrl(config, n.linkUrl).replace(/^https?:\/\/[^/]+/, ''),
            tag: group ? 'madar-group-' + createHash('sha256').update(JSON.stringify([n.userId, n.linkUrl])).digest('hex') : n.id,
            ...(group ? { grouped: true } : {}),
            urgent: !!n.urgent,
          }).catch(() => 0);
          stats.push += sent;
          if (!sent) failed.push('إشعار الجهاز');
        }
        if (config.mail && user.email && wantsDelivery(prefs, n.category, 'email')) {
          try {
            await sendEmail(config, user.email, notificationEmail(n, config));
            stats.email++;
          } catch (err: any) {
            failed.push('البريد الإلكتروني');
            logger.warn('e-mail delivery failed', { userId: n.userId, error: String(err?.message || err).slice(0, 200) });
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
      db.setMeta(CURSOR_KEY, String(cursor));
      if (batch.length < BATCH) break;
    }
    return stats;
  })().finally(() => {
    running = null;
  });
  return running;
}
