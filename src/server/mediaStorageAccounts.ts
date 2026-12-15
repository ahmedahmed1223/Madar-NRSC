import { createHash, randomUUID } from 'node:crypto';
import type { NewsroomDatabase } from './db';
import { DriveClient, DriveError, type DriveRefreshCredentials } from './gdrive';
import { DropboxClient, DropboxError, exchangeAuthorizationCode, type DropboxCredentials } from './dropbox';
import { listDropboxTeamMembers } from './dropboxTeamDirectory';
import { UploadError } from './uploads';
import { validDropboxAppKey, validDropboxTeamMemberId, type DropboxAccountMode } from '../shared/dropboxAuthorization';

const key = 'storage.destinations.accounts';
export const nativeStoragePrefix = 'madar-account-';
type Credentials =
  | { provider: 'gdrive'; credentials: DriveRefreshCredentials; folderId: string }
  | { provider: 'dropbox'; credentials: DropboxCredentials; folderId?: never; dropboxMode?: DropboxAccountMode; dropboxTeamSpace?: boolean };
type Account = Credentials & { remote: string; label: string; identity: string; accountName: string };
type Clients = { provider: 'gdrive'; client: DriveClient; folderId: string } | { provider: 'dropbox'; client: DropboxClient };

const cache = new WeakMap<NewsroomDatabase, Map<string, { signature: string; connection: Clients }>>();

function accounts(db: NewsroomDatabase): Account[] {
  return JSON.parse(db.getMeta(key) || '[]');
}

export function publicStorageAccounts(db: NewsroomDatabase) {
  return accounts(db).map(account => {
    const { remote, label, provider, accountName, folderId } = account;
    const base = { remote, label, provider, accountName, folderId, native: true as const };
    if (account.provider !== 'dropbox') return base;
    const mode = dropboxModeOf(account);
    return {
      ...base, dropboxMode: mode, dropboxMemberId: mode === 'member' ? account.credentials.teamMemberId : undefined,
      dropboxTeamSpace: account.dropboxTeamSpace ?? mode === 'team-space',
    };
  });
}

function build(account: Credentials): Clients {
  if (account.provider === 'gdrive') return { provider: account.provider, client: new DriveClient(account.credentials), folderId: account.folderId };
  // Older native accounts discovered the authorizing member automatically and persisted its ID without recording the mode.
  const credentials = !account.dropboxMode && account.credentials.teamMemberId
    ? { ...account.credentials, automaticTeamMember: true }
    : account.credentials;
  return { provider: account.provider, client: new DropboxClient(credentials) };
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
      if (error instanceof DropboxError && error.status === 403 &&
        ['no_write_permission', 'path/no_permission', 'access_restricted'].includes(error.summary ?? '')) {
        throw new UploadError(403, error.message, 'STORAGE_FOLDER_WRITE_DENIED');
      }
      throw new UploadError([400, 403, 404, 409, 422, 503].includes(error.status) ? error.status : 502, error.message);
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

function dropboxModeOf(account?: Extract<Account, { provider: 'dropbox' }>): DropboxAccountMode {
  return account?.dropboxMode ?? (account?.credentials.useTeamSpace ? 'team-space' : 'automatic');
}

const credentialBounds = { clientId: 300, clientSecret: 400, refreshToken: 4096 } as const;
function invalidField(body: Record<string, unknown>, bounds: Record<string, number>) {
  return Object.entries(bounds).some(([name, max]) => {
    const value = body[name];
    return value !== undefined && (typeof value !== 'string' || value.length > max);
  });
}

function submittedCredentials(body: Record<string, unknown>) {
  if (invalidField(body, credentialBounds)) throw new UploadError(400, 'أدخل بيانات الربط بصيغة صحيحة');
  return {
    clientId: field(body.clientId, credentialBounds.clientId),
    clientSecret: field(body.clientSecret, credentialBounds.clientSecret),
    refreshToken: field(body.refreshToken, credentialBounds.refreshToken),
  };
}

export async function nativeDropboxTeamMembers(db: NewsroomDatabase, body: Record<string, unknown>) {
  if (invalidField(body, { remote: 100, cursor: 4096 })) throw new UploadError(400, 'بيانات قائمة أعضاء الفريق غير صالحة');
  const remote = field(body.remote, 100);
  const previous = remote ? accounts(db).find(account => account.remote === remote) : undefined;
  if (remote && previous?.provider !== 'dropbox') throw new UploadError(404, 'حساب Dropbox غير موجود');
  const submitted = submittedCredentials(body);
  const credentials = previous?.provider === 'dropbox' ? previous.credentials : undefined;
  const appKey = submitted.clientId || credentials?.appKey;
  const appSecret = submitted.clientSecret || credentials?.appSecret;
  const refreshToken = submitted.refreshToken || credentials?.refreshToken;
  if (!appKey || !validDropboxAppKey(appKey) || !appSecret || !refreshToken) {
    throw new UploadError(400, 'أدخل مفتاح تطبيق Dropbox والرمز السري ورمز التجديد لعرض أعضاء الفريق');
  }
  return withStorageProvider(() => listDropboxTeamMembers({ appKey, appSecret, refreshToken }, field(body.cursor, 4096) || undefined));
}

export function matchingDropboxServiceAccount(db: NewsroomDatabase, remote: string, credentials: DropboxCredentials) {
  const selected = accounts(db).find(row => row.remote === remote);
  if (selected?.provider !== 'dropbox' || selected.credentials.appKey !== credentials.appKey) {
    throw new UploadError(409, 'اختر حساب Dropbox المرتبط بالتطبيق نفسه في «اتصال الخدمات».');
  }
  const connection = nativeStorageClient(db, remote);
  if (connection.provider !== 'dropbox') throw new UploadError(409, 'اختر حساب Dropbox.');
  return withStorageProvider(async () => {
    const signal = AbortSignal.timeout(12_000);
    const [service, destination] = await Promise.all([
      new DropboxClient(credentials).account(signal), connection.client.account(signal),
    ]);
    if (!service.id || service.id !== destination.id || service.teamMemberId !== destination.teamMemberId ||
        service.rootNamespaceId !== destination.rootNamespaceId) {
      throw new UploadError(409, 'حساب أو عضو أو جذر مساحة Dropbox مختلف عن «اتصال الخدمات».');
    }
  });
}

export async function verifyDropboxDestination(db: NewsroomDatabase, remote: string, folder: string, check: 'read' | 'write',
  entries: readonly { name: string; folder: boolean; size: number; ambiguous?: boolean }[]) {
  const connection = nativeStorageClient(db, remote);
  if (connection.provider !== 'dropbox') throw new UploadError(400, 'فحص أذونات Dropbox متاح لحساب Dropbox فقط');
  const { client } = connection;
  const signal = AbortSignal.timeout(12_000);
  const path = folder ? '/' + folder : '';
  return withStorageProvider(async () => {
    const account = await client.account(signal);
    const team = Boolean(account.teamMemberId || account.teamSpace);
    const accountType = team ? 'team' as const : 'personal' as const;
    if (team) {
      // A team grant can reject a refresh narrowed to user scopes. Check with the
      // actual member and namespace used for the storage destination instead.
      if (check === 'read') {
        const sample = entries.find(entry => !entry.folder && !entry.ambiguous && entry.size > 0);
        if (!sample) return { accountType, read: 'listing' as const };
        await client.verifyTeamContentRead(path + '/' + sample.name, signal);
        return { accountType, read: 'content' as const };
      }
      if (path) await client.verifyFolderWriteAccess(path, signal);
      await client.verifyTeamContentWrite(path, signal);
      return { accountType, write: path ? 'folder' as const : 'scope' as const };
    }
    await client.verifyScope(check === 'read' ? 'files.content.read' : 'files.content.write', signal);
    if (check === 'read') return { accountType, read: 'folder' as const };
    if (!path) return { accountType, write: 'scope' as const };
    await client.verifyFolderWriteAccess(path, signal);
    return { accountType, write: 'folder' as const };
  });
}

/** Inspect only the existing part of the automatic path. Never create a test
 * folder, upload a file, or probe above an administrator's configured root. */
export async function inspectDropboxWrite(db: NewsroomDatabase, remote: string, root: string, dayFolder: string) {
  const connection = nativeStorageClient(db, remote);
  if (connection.provider !== 'dropbox') throw new UploadError(400, 'اختر وجهة Dropbox.');
  const signal = AbortSignal.timeout(12_000);
  const planned = [root, dayFolder].filter(Boolean).join('/');
  return withStorageProvider(async () => {
    const { client } = connection;
    const account = await client.account(signal);
    let checked = planned;
    while (checked !== root) {
      try {
        if (!(await client.metadata('/' + checked, signal)).isFolder) throw new UploadError(409, 'يوجد ملف باسم مجلد الرفع المطلوب.');
        break;
      } catch (error) {
        if (!(error instanceof DropboxError && error.status === 404 && /^path\/not_found(\/|$)/.test(error.summary || ''))) throw error;
        checked = checked.split('/').slice(0, -1).join('/');
      }
    }
    const result = await verifyDropboxDestination(db, remote, checked, 'write', []);
    return {
      space: account.teamSpace ? 'team' : account.memberHome || account.teamMemberId ? 'member' : 'account',
      planned: '/' + planned, checked: '/' + checked, write: result.write,
    };
  });
}

export async function saveStorageAccount(db: NewsroomDatabase, body: Record<string, unknown>, remote?: string) {
  const label = field(body.label, 100);
  const submitted = submittedCredentials(body);
  const previous = remote ? accounts(db).find(row => row.remote === remote) : undefined;
  if (remote && !previous) throw new UploadError(404, 'الحساب غير موجود');
  const folderId = field(body.folderId, 200) || previous?.folderId || 'root';
  const provider = body.provider;
  if (!label || invalidField(body, { folderId: 200, dropboxCode: 400, dropboxMemberId: 134 }) ||
      !/^[A-Za-z0-9_-]+$/.test(folderId) || (provider !== 'gdrive' && provider !== 'dropbox')) {
    throw new UploadError(400, 'أدخل الاسم وبيانات الربط بصيغة صحيحة');
  }
  if (previous && (previous.provider !== provider || (provider === 'gdrive' && previous.folderId !== folderId))) {
    throw new UploadError(409, 'عرّف حسابًا جديدًا عند تغيير الخدمة أو جذر Drive');
  }
  const previousDropbox = previous?.provider === 'dropbox' ? previous : undefined;
  const previousMode = dropboxModeOf(previousDropbox);
  const mode = body.dropboxMode ?? previousMode;
  if (mode !== 'automatic' && mode !== 'member' && mode !== 'team-space') throw new UploadError(400, 'طريقة اختيار حساب Dropbox غير صالحة');
  const teamMemberId = mode === 'member' ? (body.dropboxMemberId === undefined ? previousDropbox?.credentials.teamMemberId : field(body.dropboxMemberId, 134)) : undefined;
  if (provider === 'dropbox' && mode === 'member' && !validDropboxTeamMemberId(teamMemberId)) {
    throw new UploadError(400, 'أدخل معرّف عضو فريق Dropbox بصيغة dbmid:');
  }
  const code = provider === 'dropbox' ? field(body.dropboxCode, 400) : '';
  if (code && submitted.refreshToken) throw new UploadError(400, 'اختر رمز الموافقة أو رمز التجديد للربط');
  const scopeChanged = provider === 'dropbox' && (mode !== previousMode || (mode === 'member' && teamMemberId !== previousDropbox?.credentials.teamMemberId));
  if (previous && !scopeChanged && !code && !Object.values(submitted).some(Boolean)) {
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
  if (!clientId || !clientSecret || !(code || refreshToken)) throw new UploadError(400, 'أدخل معرّف التطبيق وسرّه ورمز التحديث أو الموافقة');
  if (code && !validDropboxAppKey(clientId)) throw new UploadError(400, 'مفتاح تطبيق Dropbox غير صالح');
  const token = code ? (await withStorageProvider(() => exchangeAuthorizationCode(clientId, clientSecret, code))).refreshToken : refreshToken!;
  const input: Credentials = provider === 'gdrive' ? { provider, folderId, credentials: { clientId, clientSecret, refreshToken: token } }
    : {
      provider, dropboxMode: mode, credentials: {
        appKey: clientId, appSecret: clientSecret, refreshToken: token, teamMemberId, useTeamSpace: mode === 'team-space' || undefined,
      },
    };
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
  if (input.provider === 'dropbox') {
    input.credentials.teamMemberId = 'teamMemberId' in account ? account.teamMemberId : undefined;
    input.credentials.teamRootNamespaceId = namespace || undefined;
    input.credentials.automaticTeamMember = input.credentials.teamMemberId && mode !== 'member' ? true : undefined;
    input.dropboxTeamSpace = 'teamSpace' in account && account.teamSpace === true;
  }
  if (previous && previous.identity !== identity) {
    throw new UploadError(409, 'التفويض يفتح حسابًا أو جذرًا مختلفًا. أضف حساب تخزين جديدًا لربط وجهاته.');
  }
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
