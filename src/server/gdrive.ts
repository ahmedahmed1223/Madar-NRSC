import fs from 'fs';
import { createHash, createPrivateKey, sign } from 'node:crypto';

/**
 * Minimal Google Drive API v3 client (no SDK): OAuth refresh tokens, resumable uploads into dated
 * folders, streamed downloads with byte ranges, search and folder listing. Works with "My Drive"
 * and shared drives. Hosts can be overridden (GDRIVE_OAUTH_URL / GDRIVE_API_URL / GDRIVE_UPLOAD_URL)
 * so the tests can talk to a local fake.
 */

export interface DriveRefreshCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface DriveServiceAccount {
  clientEmail: string;
  privateKey: string;
  keyId?: string;
}

export type DriveCredentials = DriveRefreshCredentials | DriveServiceAccount;

export function parseDriveServiceAccount(json: string): DriveServiceAccount | null {
  try {
    const data = JSON.parse(json);
    if (data?.type !== 'service_account' || typeof data.client_email !== 'string' ||
        !/^[^\s@]+@[^\s@]+$/.test(data.client_email) || typeof data.private_key !== 'string' ||
        createPrivateKey(data.private_key).asymmetricKeyType !== 'rsa') return null;
    return {
      clientEmail: data.client_email,
      privateKey: data.private_key,
      keyId: typeof data.private_key_id === 'string' ? data.private_key_id : undefined,
    };
  } catch {
    return null;
  }
}

function serviceAssertion(creds: DriveServiceAccount, audience: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: 'RS256', typ: 'JWT', kid: creds.keyId });
  const claims = encode({ iss: creds.clientEmail, scope: DRIVE_SCOPE, aud: audience, iat: now, exp: now + 300 });
  const payload = header + '.' + claims;
  return payload + '.' + sign('sha256', Buffer.from(payload), creds.privateKey).toString('base64url');
}

export interface DriveEntry {
  version?: string;
  id: string;
  name: string;
  size: number;
  modifiedAt?: string;
  mimeType?: string;
  isFolder: boolean;
  driveId?: string;
  parents: string[];
  canAddChildren: boolean;
  trashed: boolean;
}

export class DriveError extends Error {
  constructor(public status: number, message: string, public detail?: string, public reason?: string) {
    super(message);
  }
}

const FOLDER = 'application/vnd.google-apps.folder';
const FILE_FIELDS = 'id,name,size,modifiedTime,mimeType,driveId,parents,trashed,capabilities(canAddChildren)';
/** Resumable chunks must be multiples of 256 KiB. */
const CHUNK = 32 * 256 * 1024;
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

export function driveHosts(env: NodeJS.ProcessEnv = process.env) {
  return {
    oauth: (env.GDRIVE_OAUTH_URL || 'https://oauth2.googleapis.com').replace(/\/+$/, ''),
    api: (env.GDRIVE_API_URL || 'https://www.googleapis.com/drive/v3').replace(/\/+$/, ''),
    upload: (env.GDRIVE_UPLOAD_URL || 'https://www.googleapis.com/upload/drive/v3').replace(/\/+$/, ''),
  };
}

export function driveAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: DRIVE_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  return `${GOOGLE_AUTHORIZE_URL}?${q}`;
}

export async function exchangeDriveCode(clientId: string, clientSecret: string, code: string, redirectUri: string, hosts = driveHosts()) {
  const res = await fetch(`${hosts.oauth}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || !body.refresh_token) {
    throw new DriveError(res.status || 400, 'رفض Google الرمز أو لم يمنح صلاحية دائمة: أعد الربط واقبل جميع الأذونات', body.error_description || body.error);
  }
  return { refreshToken: String(body.refresh_token) };
}

/** Drive query strings quote with single quotes; backslashes and quotes are escaped. */
const q = (value: string) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

function toEntry(f: any): DriveEntry {
  return {
    ...(f.version && { version: String(f.version) }),
    id: String(f.id || ''),
    name: String(f.name || ''),
    size: Number(f.size || 0),
    modifiedAt: f.modifiedTime,
    mimeType: f.mimeType,
    isFolder: f.mimeType === FOLDER,
    driveId: f.driveId,
    parents: Array.isArray(f.parents) ? f.parents : [],
    canAddChildren: f.capabilities?.canAddChildren === true,
    trashed: f.trashed === true,
  };
}

export class DriveClient {
  private accessToken: string | null = null;
  private expiresAt = 0;
  private pendingToken?: Promise<string>;
  private folderCache = new Map<string, string>();

  constructor(private creds: DriveCredentials, private hosts = driveHosts()) {}

  private async token(): Promise<string> {
    if (this.accessToken && Date.now() < this.expiresAt - 60_000) return this.accessToken;
    this.pendingToken ??= this.refreshToken().finally(() => { this.pendingToken = undefined; });
    return this.pendingToken;
  }

  private async refreshToken(): Promise<string> {
    const tokenUrl = this.hosts.oauth + '/token';
    const creds = this.creds;
    const service = 'clientEmail' in creds;
    const params = new URLSearchParams({ grant_type: service ? 'urn:ietf:params:oauth:grant-type:jwt-bearer' : 'refresh_token' });
    if (service) {
      params.set('assertion', serviceAssertion(creds, tokenUrl));
    } else {
      params.set('refresh_token', creds.refreshToken);
      params.set('client_id', creds.clientId);
      params.set('client_secret', creds.clientSecret);
    }
    const res = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: params,
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) {
      if (res.status === 429 || res.status >= 500) throw new DriveError(503, 'خدمة Google Drive غير متاحة الآن');
      throw new DriveError(401, service ? 'رفض Google Drive حساب الخدمة؛ تحقق من المفتاح وإعدادات Google Cloud' : 'انتهى تفويض Google Drive أو أُلغي؛ أعد الربط من الإعدادات');
    }
    this.accessToken = String(body.access_token);
    this.expiresAt = Date.now() + Number(body.expires_in || 3600) * 1000;
    return this.accessToken;
  }

  private async request(url: string, init: RequestInit & { okStatuses?: number[] } = {}, retry = true): Promise<Response> {
    const res = await fetch(url, { ...init, headers: { authorization: `Bearer ${await this.token()}`, ...((init.headers as Record<string, string>) || {}) } });
    if (res.status === 401 && retry) {
      this.accessToken = null;
      return this.request(url, init, false);
    }
    if ((init.okStatuses || []).includes(res.status)) return res;
    if (res.status === 429 || res.status >= 500 || (res.status === 403 && /rateLimit/i.test(res.headers.get('content-type') || ''))) {
      throw new DriveError(res.status, 'خدمة Google Drive مشغولة أو غير متاحة الآن؛ سيُعاد المحاولة تلقائياً');
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let detail = text;
      let reason: string | undefined;
      try {
        const report = JSON.parse(text)?.error;
        detail = report?.message || text;
        reason = report?.errors?.[0]?.reason;
      } catch {
        // plain text
      }
      if (res.status === 404) throw new DriveError(404, 'الملف غير موجود في Google Drive', detail);
      if (/storageQuotaExceeded|quota/i.test(detail)) throw new DriveError(507, 'مساحة Google Drive ممتلئة', detail);
      throw new DriveError(res.status, 'تعذر إكمال الطلب في Google Drive', detail, reason);
    }
    return res;
  }

  private async json(url: string, init: RequestInit = {}): Promise<any> {
    return (await this.request(url, init)).json();
  }

  private common = 'supportsAllDrives=true&includeItemsFromAllDrives=true';

  async account(): Promise<{ name: string; email?: string; id?: string }> {
    const body = await this.json(`${this.hosts.api}/about?fields=user(displayName,emailAddress,permissionId)`);
    return { name: String(body?.user?.displayName || body?.user?.emailAddress || 'Google Drive'), email: body?.user?.emailAddress, id: body?.user?.permissionId };
  }

  /** Finds or creates a folder under a parent ('root' is «My Drive»). */
  async folder(name: string, parentId: string): Promise<string> {
    const key = `${parentId}/${name}`;
    const useCache = !('clientEmail' in this.creds);
    const cached = useCache ? this.folderCache.get(key) : undefined;
    if (cached) return cached;
    const query = `name = ${q(name)} and ${q(parentId)} in parents and mimeType = '${FOLDER}' and trashed = false`;
    const found = await this.json(`${this.hosts.api}/files?${this.common}&fields=files(id)&pageSize=1&q=${encodeURIComponent(query)}`);
    let id = found?.files?.[0]?.id as string | undefined;
    if (!id) {
      id = await this.createFolder(name, parentId);
    }
    if (useCache) this.folderCache.set(key, id);
    return id;
  }

  async createFolder(name: string, parentId: string): Promise<string> {
    const created = await this.json(`${this.hosts.api}/files?supportsAllDrives=true&fields=id`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER, parents: [parentId] }),
    });
    return String(created.id);
  }

  async copyEntry(id: string, parent: string, name: string) {
    await this.json(`${this.hosts.api}/files/${encodeURIComponent(id)}/copy?supportsAllDrives=true&fields=id`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ name, parents: [parent] }),
    });
  }

  /** Folder chain such as ['2026', '11-19'] under the root; returns the last folder's id. */
  async folderPath(rootId: string, parts: string[]): Promise<string> {
    let parent = rootId;
    for (const part of parts) parent = await this.folder(part, parent);
    return parent;
  }

  /** Resumable upload (any size). Returns the new file. */
  async upload(localPath: string, parentId: string, name: string, size: number, mimeType: string): Promise<DriveEntry> {
    const handle = await fs.promises.open(localPath, 'r');
    try {
      if ((await handle.stat()).size !== size) throw new DriveError(500, 'تغيّر حجم الملف قبل اكتمال الرفع');
      const start = await this.request(`${this.hosts.upload}/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,size,modifiedTime,mimeType,md5Checksum`, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mimeType, 'x-upload-content-length': String(size) },
        body: JSON.stringify({ name, parents: [parentId] }),
      });
      const session = start.headers.get('location');
      if (!session || new URL(session).origin !== new URL(this.hosts.upload).origin) {
        throw new DriveError(502, 'لم يبدأ Google Drive جلسة رفع آمنة');
      }
      const buffer = Buffer.alloc(CHUNK);
      const digest = createHash('md5');
      let offset = 0;
      while (offset < size) {
        const length = Math.min(CHUNK, size - offset);
        let received = 0;
        while (received < length) {
          const { bytesRead } = await handle.read(buffer, received, length - received, offset + received);
          if (!bytesRead) throw new DriveError(500, 'انتهى الملف قبل اكتمال الرفع');
          received += bytesRead;
        }
        const end = offset + length - 1;
        const chunk = buffer.subarray(0, length);
        const res = await this.request(session, {
          method: 'PUT',
          headers: { 'content-range': `bytes ${offset}-${end}/${size}`, 'content-type': mimeType },
          body: chunk,
          okStatuses: [308],
        });
        if (res.status === 308) {
          const range = /^bytes=0-(\d+)$/.exec(res.headers.get('range') || '');
          const next = range ? Number(range[1]) + 1 : 0;
          if (next <= offset || next > end + 1 || next >= size) {
            throw new DriveError(502, 'لم يؤكد Google Drive استلام جزء الرفع');
          }
          digest.update(chunk.subarray(0, next - offset));
          offset = next;
          continue;
        }
        const metadata = await res.json();
        const entry = toEntry(metadata);
        if (end + 1 !== size || !entry.id || entry.size !== size || metadata.md5Checksum !== digest.update(chunk).digest('hex')) {
          throw new DriveError(502, 'لم يؤكد Google Drive سلامة محتوى الملف المرفوع');
        }
        return entry;
      }
      throw new DriveError(502, 'لم يؤكد Google Drive اكتمال الرفع');
    } finally {
      await handle.close();
    }
  }

  async updateEntry(id: string, change: { name?: string; trashed?: boolean; from?: string; to?: string }) {
    const params = new URLSearchParams({ supportsAllDrives: 'true' });
    if (change.from && change.to) {
      params.set('removeParents', change.from);
      params.set('addParents', change.to);
    }
    await this.json(this.hosts.api + '/files/' + encodeURIComponent(id) + '?' + params, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: change.name, trashed: change.trashed }),
      signal: AbortSignal.timeout(10_000),
    });
  }

  async download(id: string, range?: string, signal?: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = {};
    if (range) headers.range = range;
    return this.request(`${this.hosts.api}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { headers, signal });
  }

  /** Keep Drive's expiring thumbnailLink off the wire to browsers and out of logs. */
  async thumbnail(id: string): Promise<Response | null> {
    const signal = AbortSignal.timeout(10_000);
    const file = await this.json(`${this.hosts.api}/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=thumbnailLink,trashed`, { signal });
    if (file.trashed || typeof file.thumbnailLink !== 'string') return null;
    const url = new URL(file.thumbnailLink);
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !/^lh\d+\.googleusercontent\.com$/.test(url.hostname)) return null;
    // Never send a bearer token to an arbitrary origin or follow a redirect.
    return this.request(url.href, { signal, redirect: 'error' });
  }

  async get(id: string, signal = AbortSignal.timeout(10_000)): Promise<DriveEntry> {
    return toEntry(await this.json(`${this.hosts.api}/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=${FILE_FIELDS}`, { signal }));
  }

  async sharedFolder(id: string, signal?: AbortSignal): Promise<DriveEntry> {
    const entry = await this.get(id, signal);
    if (!entry.isFolder || !entry.driveId || entry.trashed) {
      throw new DriveError(422, 'اختر مجلدًا قائمًا في مساحة Google Drive مشتركة للمؤسسة');
    }
    return entry;
  }

  async assertInFolder(entry: DriveEntry, root: DriveEntry, cache = new Map<string, Promise<DriveEntry>>(), signal = AbortSignal.timeout(10_000)): Promise<void> {
    let current = entry;
    const visited = new Set<string>();
    // Resolve the single-parent chain from Drive for each request.
    while (current.driveId === root.driveId && !current.trashed && !visited.has(current.id) && visited.size < 100) {
      if (current.id === root.id) return;
      const parent = current.parents[0];
      if (!parent) break;
      if (parent === root.id) return;
      if (parent === root.driveId) break;
      visited.add(current.id);
      const pending = cache.get(parent) ?? this.get(parent, signal);
      cache.set(parent, pending);
      current = await pending;
    }
    throw new DriveError(403, 'العنصر خارج مجلد Google Drive المخصص للمكتبة');
  }

  async search(text: string, limit = 50, root?: DriveEntry): Promise<DriveEntry[]> {
    const words = text.trim().split(/\s+/).filter(Boolean).slice(0, 5);
    if (!words.length) return [];
    const query = [...words.map((w) => '(name contains ' + q(w) + ' or fullText contains ' + q(w) + ')'), 'trashed = false', "mimeType != '" + FOLDER + "'"].join(' and ');
    let corpus = root?.driveId ? 'corpora=drive&driveId=' + encodeURIComponent(root.driveId) : 'corpora=allDrives';
    const params = new URLSearchParams({ pageSize: String(Math.min(limit, 100)), fields: 'nextPageToken,files(' + FILE_FIELDS + ')', orderBy: 'modifiedTime desc', q: query });
    const signal = AbortSignal.timeout(10_000);
    const parents = new Map<string, Promise<DriveEntry>>();
    const found: DriveEntry[] = [];
    const list = (scope: string) => this.json(this.hosts.api + '/files?' + this.common + '&' + scope + '&' + params, { signal });
    for (let page = 0; page < 10; page++) {
      const body = await list(corpus).catch(error => {
        if (page !== 0 || !root || !(error instanceof DriveError) ||
            error.status !== 403 || error.reason !== 'teamDriveMembershipRequired') throw error;
        // A service account may be granted the folder without becoming a Shared Drive member.
        corpus = 'corpora=user';
        return list(corpus);
      });
      const entries: DriveEntry[] = (body.files || []).map(toEntry);
      const scoped = root ? await Promise.all(entries.map(async entry => {
        try {
          await this.assertInFolder(entry, root, parents, signal);
          return entry;
        } catch (error) {
          if (error instanceof DriveError && (error.status === 403 || error.status === 404)) return null;
          throw error;
        }
      })) : entries;
      found.push(...scoped.filter((entry): entry is DriveEntry => entry !== null));
      if (found.length >= limit || !body.nextPageToken) return found.slice(0, limit);
      params.set('pageToken', body.nextPageToken);
    }
    if (found.length) return found;
    throw new DriveError(422, 'بحث Drive واسع. اكتب اسمًا أدق أو افتح المجلد الذي يحتوي الملف.');
  }

  async list(folderId: string, exactName?: string, complete = false): Promise<{ entries: DriveEntry[]; hasMore: boolean }> {
    const query = q(folderId) + ' in parents and trashed = false' + (exactName !== undefined ? ' and name = ' + q(exactName) : '');
    const fields = complete ? 'incompleteSearch,nextPageToken,files(version,' + FILE_FIELDS + ')' : 'nextPageToken,files(' + FILE_FIELDS + ')';
    const params = new URLSearchParams({ pageSize: '1000', fields, orderBy: 'folder,name', q: query });
    const signal = AbortSignal.timeout(10_000);
    const entries: DriveEntry[] = [];
    for (let page = 0; page < 10; page++) {
      const body = await this.json(this.hosts.api + '/files?' + this.common + '&' + params, { signal });
      if (complete && (body.incompleteSearch || !Array.isArray(body.files) ||
        body.files.some((f: any) => !f.mimeType || (f.mimeType !== FOLDER && f.size == null)))) {
        throw new DriveError(409, 'تعذّر التحقق من كل محتويات المجلد. أعد المعاينة.');
      }
      entries.push(...(body.files || []).map(toEntry));
      if (entries.length >= 1000 || !body.nextPageToken) {
        return { entries: entries.slice(0, 1000), hasMore: entries.length > 1000 || !!body.nextPageToken };
      }
      params.set('pageToken', body.nextPageToken);
    }
    return { entries, hasMore: true };
  }
}
