import { createHash, randomUUID } from 'node:crypto';
import type { NewsroomDatabase } from './db';
import { DriveClient, DriveError, type DriveRefreshCredentials } from './gdrive';
import { DropboxClient, DropboxError, type DropboxCredentials } from './dropbox';
import { UploadError } from './uploads';

const key = 'storage.destinations.accounts';
export const nativeStoragePrefix = 'madar-account-';
type Credentials =
  | { provider: 'gdrive'; credentials: DriveRefreshCredentials; folderId: string }
  | { provider: 'dropbox'; credentials: DropboxCredentials; folderId?: never };
type Account = Credentials & { remote: string; label: string; identity: string; accountName: string };
type Clients = { provider: 'gdrive'; client: DriveClient; folderId: string } | { provider: 'dropbox'; client: DropboxClient };

const cache = new WeakMap<NewsroomDatabase, Map<string, { signature: string; connection: Clients }>>();

function accounts(db: NewsroomDatabase): Account[] {
  return JSON.parse(db.getMeta(key) || '[]');
}

export function publicStorageAccounts(db: NewsroomDatabase) {
  return accounts(db).map(({ remote, label, provider, accountName, folderId }) => ({ remote, label, provider, accountName, folderId, native: true as const }));
}

function build(account: Credentials): Clients {
  if (account.provider === 'gdrive') return { provider: account.provider, client: new DriveClient(account.credentials), folderId: account.folderId };
  return { provider: account.provider, client: new DropboxClient(account.credentials) };
}

export function nativeStorageClient(db: NewsroomDatabase, remote: string): Clients {
  const account = accounts(db).find(item => item.remote === remote);
  if (!account) throw new UploadError(404, 'حساب التخزين غير متاح');
  const clients = cache.get(db) ?? new Map<string, { signature: string; connection: Clients }>();
  cache.set(db, clients);
  const signature = createHash('sha256').update(JSON.stringify(account)).digest('hex');
  const previous = clients.get(remote);
  if (previous?.signature === signature) return previous.connection;
  const connection = build(account);
  clients.set(remote, { signature, connection });
  return connection;
}

export async function withStorageProvider<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); }
  catch (error) {
    if (error instanceof DriveError || error instanceof DropboxError) {
      throw new UploadError([403, 404, 409, 422].includes(error.status) ? error.status : 502, error.message);
    }
    if (error instanceof TypeError || (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name))) {
      throw new UploadError(502, 'تعذر الاتصال بخدمة التخزين. حاول مجددًا.');
    }
    throw error;
  }
}

function field(value: unknown, max: number) {
  return typeof value === 'string' && value.length <= max ? value.trim() : '';
}

export async function saveStorageAccount(db: NewsroomDatabase, body: Record<string, unknown>, remote?: string) {
  const label = field(body.label, 100);
  const submitted = {
    clientId: field(body.clientId, 300),
    clientSecret: field(body.clientSecret, 400),
    refreshToken: field(body.refreshToken, 4096),
  };
  const previous = remote ? accounts(db).find(row => row.remote === remote) : undefined;
  if (remote && !previous) throw new UploadError(404, 'الحساب غير موجود');
  const folderId = field(body.folderId, 200) || previous?.folderId || 'root';
  const provider = body.provider;
  const bounds = { clientId: 300, clientSecret: 400, refreshToken: 4096, folderId: 200 } as const;
  if (!label || Object.entries(bounds).some(([name, max]) =>
      body[name] !== undefined && (typeof body[name] !== 'string' || body[name].length > max)) ||
      !/^[A-Za-z0-9_-]+$/.test(folderId) || (provider !== 'gdrive' && provider !== 'dropbox')) {
    throw new UploadError(400, 'أدخل الاسم وبيانات الربط بصيغة صحيحة');
  }
  if (previous && (previous.provider !== provider || (provider === 'gdrive' && previous.folderId !== folderId))) {
    throw new UploadError(409, 'عرّف حسابًا جديدًا عند تغيير الخدمة أو جذر Drive');
  }
  if (previous && !Object.values(submitted).some(Boolean)) {
    db.transaction(() => {
      db.lockMeta(key, '[]');
      const rows = accounts(db);
      if (!rows.some(row => row.remote === previous.remote)) throw new UploadError(404, 'الحساب غير موجود');
      db.setMeta(key, JSON.stringify(rows.map(row => row.remote === previous.remote ? { ...row, label } : row)));
    });
    return publicStorageAccounts(db).find(item => item.remote === previous.remote)!;
  }
  const clientId = submitted.clientId || (previous?.provider === 'gdrive' ? previous.credentials.clientId : previous?.credentials.appKey);
  const clientSecret = submitted.clientSecret || (previous?.provider === 'gdrive' ? previous.credentials.clientSecret : previous?.credentials.appSecret);
  const refreshToken = submitted.refreshToken || previous?.credentials.refreshToken;
  if (!clientId || !clientSecret || !refreshToken) throw new UploadError(400, 'أدخل معرّف التطبيق وسرّه ورمز التحديث');
  const input: Credentials = provider === 'gdrive' ? { provider, folderId, credentials: { clientId, clientSecret, refreshToken } }
    : { provider, credentials: { appKey: clientId, appSecret: clientSecret, refreshToken } };
  const probe = build(input);
  const account = await withStorageProvider(async () => {
    const result = await probe.client.account();
    if (probe.provider === 'gdrive') {
      const folder = await probe.client.get(probe.folderId);
      if (!folder.isFolder || folder.trashed) throw new UploadError(422, 'اختر مجلد Drive قائمًا');
    }
    return result;
  });
  if (!account.id) throw new UploadError(422, 'تعذر التحقق من هوية الحساب لدى مزوّد التخزين');
  const namespace = 'rootNamespaceId' in account && account.rootNamespaceId ? account.rootNamespaceId : '';
  const identity = namespace ? account.id + '/' + namespace : account.id;
  if (input.provider === 'dropbox' && 'teamMemberId' in account && account.teamMemberId) {
    input.credentials.teamMemberId = account.teamMemberId;
    input.credentials.teamRootNamespaceId = namespace || undefined;
  }
  if (previous && previous.identity !== identity) throw new UploadError(409, 'هذا التفويض يعود إلى حساب مختلف');
  const id = remote || nativeStoragePrefix + randomUUID();
  db.transaction(() => {
    db.lockMeta(key, '[]');
    const rows = accounts(db);
    if (previous && !rows.some(row => row.remote === id && JSON.stringify(row) === JSON.stringify(previous))) throw new UploadError(409, 'تغيّر الحساب أثناء الفحص');
    if (!previous && rows.length >= 40) throw new UploadError(409, 'الحد الأقصى 40 حسابًا');
    db.setMeta(key, JSON.stringify([...rows.filter(row => row.remote !== id), {
      ...input, remote: id, label, identity, accountName: account.name,
    }]));
  });
  return publicStorageAccounts(db).find(item => item.remote === id)!;
}

export function removeStorageAccount(db: NewsroomDatabase, remote: string, referenced: () => boolean) {
  db.transaction(() => {
    db.lockMeta(key, '[]');
    const rows = accounts(db);
    if (!rows.some(row => row.remote === remote)) throw new UploadError(404, 'الحساب غير موجود');
    if (referenced()) throw new UploadError(409, 'افصل الوجهات المرتبطة بالحساب أولًا');
    db.setMeta(key, JSON.stringify(rows.filter(row => row.remote !== remote)));
  });
  cache.get(db)?.delete(remote);
}
