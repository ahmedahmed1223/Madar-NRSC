import { createHash, randomUUID } from 'node:crypto';
import { socialChannelUrl } from '../shared/socialSources';
import type { NewsroomDatabase } from './db';
import { TELEGRAM_SOURCE_CREDENTIAL } from './storedSecrets';
import type { ParsedFeed } from './wires';

interface Channel {
  id: number;
  type: string;
  username?: string;
  title?: string;
}

interface ChannelPost {
  chat: Channel;
  message_id: number;
  date: number;
  text?: string;
  caption?: string;
}

interface Update {
  update_id: number;
  channel_post?: ChannelPost;
  edited_channel_post?: ChannelPost;
}

type Feeds = Map<string, ParsedFeed>;
type Cursor = { bot: string; offset: number };
const pending = new WeakMap<Feeds, Cursor>();
let committed: Cursor | undefined;

// Only this server-side key participates in source ingestion. Notification integrations are unrelated.
const tokenFormat = /^\d{1,20}:[A-Za-z0-9_-]{1,160}$/;
export const validTelegramSourceToken = (value: string) => tokenFormat.test(value);
function environmentToken() {
  const token = process.env.MADAR_SOURCE_TELEGRAM_BOT_TOKEN?.trim();
  return token && validTelegramSourceToken(token) ? token : undefined;
}
function savedCredential(db?: NewsroomDatabase, lock = false): { token: string; revision: string } | undefined {
  const raw = lock ? db?.lockMeta(TELEGRAM_SOURCE_CREDENTIAL, '') : db?.getMeta(TELEGRAM_SOURCE_CREDENTIAL);
  if (!raw) return;
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error('تعذّر قراءة إعداد بوت المصادر'); }
  if (!value || typeof value.token !== 'string' || !validTelegramSourceToken(value.token) || typeof value.revision !== 'string') {
    throw new Error('تعذّر قراءة إعداد بوت المصادر');
  }
  return value;
}
export const telegramSourceConfigured = (db?: NewsroomDatabase) => !!(savedCredential(db) || environmentToken());
export function telegramSourceSettings(db: NewsroomDatabase) {
  const saved = savedCredential(db);
  return {
    source: saved ? 'settings' as const : environmentToken() ? 'server' as const : 'none' as const,
    serverFallback: !!environmentToken(), canSave: db.hasStoredSecretsEncryption(), revision: saved?.revision ?? null,
  };
}
export function updateTelegramSourceToken(db: NewsroomDatabase, expected: string | null, token: string | null) {
  if (!db.hasStoredSecretsEncryption()) return 'vault-required';
  if (token !== null && !validTelegramSourceToken(token)) return 'invalid';
  return db.transaction(() => {
    if ((savedCredential(db, true)?.revision ?? null) !== expected) return 'changed' as const;
    db.setMeta(TELEGRAM_SOURCE_CREDENTIAL, token ? JSON.stringify({ token, revision: randomUUID() }) : '');
    return 'ok' as const;
  });
}
function botToken(db?: NewsroomDatabase): string {
  const token = savedCredential(db)?.token ?? environmentToken();
  if (!token) throw new Error('أضف بوت تيليجرام من إعدادات مدار ← المصادر ← بوت مصادر تيليجرام');
  return token;
}

function channelName(raw: string): string {
  const url = socialChannelUrl('telegram', raw);
  if (!url) throw new Error('أدخل رابط قناة تيليجرام عامة على t.me');
  return new URL(url).pathname.slice(1).toLowerCase();
}

async function request<T>(token: string, method: 'getChat' | 'getMe' | 'getChatMember' | 'getUpdates' | 'getWebhookInfo', body: object): Promise<T> {
  let response: Response;
  let payload: { ok: boolean; result?: T; error_code?: number } | null;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000), redirect: 'error',
    });
    payload = await response.json().catch(() => null);
  } catch {
    // Transport errors may include the complete request URL, which contains the token.
    throw new Error('تعذّر الاتصال بتيليجرام، أعد المحاولة لاحقًا');
  }
  if (response.ok && payload?.ok && payload.result != null) return payload.result;
  switch (payload?.error_code ?? response.status) {
    case 401:
    case 404: throw new Error('تحقّق من رمز البوت في إعدادات مدار ← المصادر');
    case 400:
    case 403: throw new Error('تعذّر الوصول إلى قناة تيليجرام، تحقّق من الرابط وعضوية البوت');
    case 409: throw new Error('البوت مستخدم باتصال آخر أو Webhook. خصّص بوتًا مستقلًا لمصادر مدار');
    case 429: throw new Error('بلغت طلبات تيليجرام الحد المسموح، أعد المحاولة لاحقًا');
    default: throw new Error('تعذّرت قراءة استجابة تيليجرام');
  }
}

/** Credential check only: never reads updates, changes the webhook, or accepts an API origin from the browser. */
export async function checkTelegramSourceBot(db: NewsroomDatabase, replacement?: string) {
  const token = replacement ?? botToken(db);
  if (!validTelegramSourceToken(token)) throw new Error('صيغة رمز البوت غير صالحة');
  const bot = await request<{ id: number; is_bot: boolean; username?: string }>(token, 'getMe', {});
  if (bot.is_bot !== true || !Number.isSafeInteger(bot.id) || String(bot.id) !== token.split(':')[0] ||
      !bot.username || !/^[A-Za-z0-9_]{1,32}$/.test(bot.username)) throw new Error('تعذّر التحقق من هوية بوت المصادر');
  const hook = await request<{ url: string }>(token, 'getWebhookInfo', {});
  if (typeof hook.url !== 'string') throw new Error('تعذّر التحقق من حالة اتصال البوت');
  if (hook.url) throw new Error('البوت مرتبط بـ Webhook. أنشئ بوتًا مستقلًا للمصادر؛ لم يُغيّر مدار الربط الحالي.');
  return { username: bot.username };
}

/** Test membership without consuming updates or changing a bot's webhook. */
export async function readTelegramProfile(url: string, db?: NewsroomDatabase): Promise<ParsedFeed> {
  const name = channelName(url);
  const token = botToken(db);
  const chat = await request<Channel>(token, 'getChat', { chat_id: '@' + name });
  if (chat.type !== 'channel' || chat.username?.toLowerCase() !== name || !Number.isSafeInteger(chat.id)) {
    throw new Error('الرابط لا يطابق قناة تيليجرام عامة');
  }
  const bot = await request<{ id: number }>(token, 'getMe', {});
  const member = await request<{ status: string }>(token, 'getChatMember', { chat_id: chat.id, user_id: bot.id });
  if (!['member', 'administrator', 'creator'].includes(member.status)) {
    throw new Error('البوت ليس عضوًا في القناة. أضفه لتلقّي منشوراتها');
  }
  return { title: chat.title || '@' + name, items: [] };
}

function clip(text: string, limit: number) {
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

/** One shared Bot API queue. Wire IDs survive retries and process restarts. */
export async function readTelegramSources(urls: string[], db?: NewsroomDatabase): Promise<Feeds> {
  const feeds: Feeds = new Map();
  if (!urls.length) return feeds;
  const channels = new Map<string, ParsedFeed>();
  for (const url of urls) {
    const name = channelName(url);
    const feed = channels.get(name) ?? { title: '@' + name, items: [] };
    channels.set(name, feed);
    feeds.set(url, feed);
  }

  const token = botToken(db);
  const bot = createHash('sha256').update(token).digest('hex');
  const offset = committed?.bot === bot ? committed.offset : undefined;
  const updates = await request<Update[]>(token, 'getUpdates', {
    offset, limit: 100, timeout: 2, allowed_updates: ['channel_post', 'edited_channel_post'],
  });
  if (!Array.isArray(updates) || updates.some(u => !Number.isSafeInteger(u?.update_id) || u.update_id < 0)) {
    throw new Error('استجابة تحديثات تيليجرام غير صالحة');
  }
  // Telegram has now confirmed the previous batch. Do not keep sending an old
  // offset indefinitely, as Telegram may restart numbering after a week of silence.
  if (offset !== undefined) committed = undefined;
  const latest = new Map<string, { post: ChannelPost; name: string; feed: ParsedFeed }>();
  for (const update of updates) {
    const post = update.edited_channel_post ?? update.channel_post;
    if (post?.chat?.type !== 'channel' || typeof post.chat.username !== 'string' || !Number.isSafeInteger(post.chat.id) ||
        !Number.isSafeInteger(post.message_id) || post.message_id <= 0) continue;
    const name = post.chat.username.toLowerCase();
    const feed = channels.get(name);
    if (feed) latest.set(`telegram:${post.chat.id}:${post.message_id}`, { post, name, feed });
  }
  for (const [guid, { post, name, feed }] of latest) {
    feed.title = post.chat.title || feed.title;
    const text = (post.text || post.caption || '').trim();
    const date = new Date(post.date * 1000);
    if (!text || !Number.isFinite(date.getTime())) continue;
    feed.items.push({
      guid, title: clip(text.split(/\r?\n/, 1)[0], 300), summary: clip(text, 4000), feedTextKind: 'content',
      ...(text.length > 4000 && { feedTextTruncated: true }),
      link: `https://t.me/${name}/${post.message_id}`, publishedAt: date.toISOString(), categories: ['تيليجرام'],
    });
  }
  if (updates.length) pending.set(feeds, { bot, offset: Math.max(...updates.map(u => u.update_id)) + 1 });
  return feeds;
}

/** Call only after every Telegram feed in this batch has been stored. */
export function acknowledgeTelegramSources(feeds: Feeds): void {
  const batch = pending.get(feeds);
  if (!batch) return;
  committed = batch;
  pending.delete(feeds);
}
