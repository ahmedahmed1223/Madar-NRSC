import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { NewsroomDatabase } from './db';
import { X_SOURCE_CREDENTIAL } from './storedSecrets';
import { socialChannelUrl } from '../shared/socialSources';
import type { ParsedFeed } from './wires';

const maxPosts = 10;
const maxBytes = 2 * 1024 * 1024;
const environmentToken = () => process.env.MADAR_X_BEARER_TOKEN?.trim();
const bearerToken = z.string().trim().min(16).max(2048).regex(/^[A-Za-z0-9._~+/%=-]+$/);
const revision = z.uuid();
const stored = z.object({ token: bearerToken, revision });
export const xSourceSettingsInput = z.strictObject({ token: bearerToken.nullable(), expectedRevision: revision.nullable() });
type SettingsInput = z.infer<typeof xSourceSettingsInput>;

function savedCredential(db?: NewsroomDatabase, lock = false) {
  if (!db) return null;
  try {
    const raw = lock ? db.lockMeta(X_SOURCE_CREDENTIAL, '') : db.getMeta(X_SOURCE_CREDENTIAL);
    if (!raw) return null;
    if (!db.hasStoredSecretsEncryption()) throw new Error();
    return stored.parse(JSON.parse(raw));
  } catch {
    throw new Error('تعذّرت قراءة إعداد ربط X المحفوظ. تحقّق من تشفير أسرار مدار.');
  }
}

const credential = (db?: NewsroomDatabase) => savedCredential(db)?.token || environmentToken();

export function xSourceSettings(db: NewsroomDatabase) {
  const saved = savedCredential(db);
  return {
    source: saved ? 'saved' as const : environmentToken() ? 'environment' as const : 'not-configured' as const,
    canSave: db.hasStoredSecretsEncryption(), revision: saved?.revision ?? null,
  };
}

export function writeXSourceSettings(db: NewsroomDatabase, input: SettingsInput) {
  if (!db.hasStoredSecretsEncryption()) return 'unavailable';
  // The router runs inside the authorized transaction; the lock prevents lost updates.
  if ((savedCredential(db, true)?.revision ?? null) !== input.expectedRevision) return 'changed';
  if (input.token === null) db.deleteMeta(X_SOURCE_CREDENTIAL);
  else db.setMeta(X_SOURCE_CREDENTIAL, JSON.stringify({ token: input.token, revision: randomUUID() }));
  return 'saved';
}
const validId = (value: unknown): value is string => typeof value === 'string' && /^\d{1,19}$/.test(value);

/** Server readiness only. The caller must also have explicit permission to poll this paid source. */
export function xSourceConfigured(db?: NewsroomDatabase): boolean {
  try { return !!credential(db); } catch { return false; }
}

const statusMessages: Record<number, string> = {
  401: 'تعذّر توثيق الاتصال بمنصة X',
  402: 'تحقّق من رصيد استخدام واجهة X',
  403: 'لا يملك التطبيق صلاحية قراءة هذا الحساب على X',
  404: 'تعذّر العثور على الحساب على X',
  429: 'بلغت طلبات X الحد المسموح. جرّب لاحقًا',
};

async function requestX(path: string, token: string, signal: AbortSignal) {
  const response = await fetch('https://api.x.com/2/users/' + path, {
    method: 'GET', redirect: 'error', cache: 'no-store', signal,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
  }).catch(() => undefined);
  if (!response) throw new Error(signal.aborted ? 'انتهت مهلة الاتصال بمنصة X' : 'تعذّر الاتصال بمنصة X');
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    const message = statusMessages[response.status] || 'تعذّرت قراءة المصدر على X';
    throw new Error(message + ' (' + response.status + ')');
  }
  // Bound the decoded stream and never forward upstream text, including JSON parser errors.
  const reader = response.body?.getReader();
  if (!reader) throw new Error('استجابة X فارغة');
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error();
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as { data?: unknown; meta?: { result_count?: number }; errors?: unknown[] } | null;
  } catch {
    throw new Error(signal.aborted ? 'انتهت مهلة الاتصال بمنصة X' : 'تعذّرت قراءة استجابة X');
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function clip(value: string, limit: number) {
  return value.length > limit ? value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…' : value;
}

export async function readXSource(url: string, db?: NewsroomDatabase): Promise<ParsedFeed> {
  const profile = socialChannelUrl('x', url);
  if (!profile) throw new Error('رابط حساب X غير صالح');
  const token = credential(db);
  if (!token) throw new Error('يتطلب جلب منشورات X ضبط رمز التطبيق في الإعدادات ← الوكالات والمصادر ← ربط X');
  const handle = profile.slice('https://x.com/'.length);
  const signal = AbortSignal.timeout(15_000);
  const lookup = await requestX('by/username/' + handle, token, signal);
  const user = lookup?.data as { id?: unknown; username?: unknown } | undefined;
  if (!validId(user?.id) || (user.username != null && (typeof user.username !== 'string' ||
      user.username.toLowerCase() !== handle.toLowerCase()))) {
    throw new Error('تعذّر التحقق من الحساب على X');
  }
  const timeline = await requestX(user.id + '/tweets?max_results=' + maxPosts + '&tweet.fields=created_at,note_tweet', token, signal);
  const feed: ParsedFeed = { title: '@' + handle, items: [] };
  if (!Array.isArray(timeline?.data)) {
    if (timeline?.meta?.result_count === 0 && !timeline.errors?.length) return feed;
    throw new Error('تعذّر جلب المنشورات من X');
  }
  const seen = new Set<string>();
  for (const post of timeline.data.slice(0, maxPosts)) {
    if (!validId(post?.id) || seen.has(post.id)) continue;
    const raw = post.note_tweet?.text || post.note_post?.text || post.text;
    if (typeof raw !== 'string') continue;
    const text = raw.replace(/\r\n?/g, '\n').trim();
    if (!text) continue;
    seen.add(post.id);
    const date = typeof post.created_at === 'string' ? Date.parse(post.created_at) : NaN;
    feed.items.push({
      guid: post.id, link: profile + '/status/' + post.id, categories: ['X'],
      title: clip(text.split('\n', 1)[0].trim(), 300), summary: clip(text, 4000), feedTextKind: 'content',
      ...(text.length > 4000 && { feedTextTruncated: true }),
      ...(Number.isFinite(date) && { publishedAt: new Date(date).toISOString() }),
    });
  }
  return feed;
}
