import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto';
import type { NewsroomDatabase } from './db';

const metadata = 'integrations.mediaArchive.credentials';
const legacyMetadata = 'integrations.mediaArchive.legacyOrigin';
// The documented private service alias. A different origin must be approved by the deployment.
const defaultOrigin = 'http://mediadb-internal:3000';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

type ArchiveCredentials = { origin: string; privateKey: string };
type ArchiveConnection = { state: 'missing' | 'invalid' } | { state: 'configured'; base: URL; key: KeyObject };

function archiveOrigin(value?: string): string | undefined {
  try {
    const url = new URL(value ?? '');
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password &&
      url.pathname === '/' && !url.search && !url.hash) return url.origin;
  } catch { /* Not an HTTP origin. */ }
}

function privateKey(value: string): KeyObject | undefined {
  try {
    const key = createPrivateKey(value.replace(/\\n/g, '\n'));
    if (key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048) return key;
  } catch { /* The submitted key is not a usable RSA private key. */ }
}

const environmentOrigin = () => archiveOrigin(process.env.MEDIADB_INTERNAL_BASE_URL);

export const archiveProjectBinding = (base: URL) => createHash('sha256').update(base.origin).digest('hex');

export function archiveRequest(connection: ArchiveConnection, userId: string, path: string,
  options: { signal?: AbortSignal; range?: string; body?: unknown; media?: boolean; head?: boolean; method?: 'PUT' } = {}) {
  if (connection.state !== 'configured') throw new Error('Archive is not configured');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({
    sub: userId, aud: 'mediadb-archive-v1', iss: 'madar', iat: now, exp: now + 45,
  });
  const headers = new Headers({
    Authorization: 'Bearer ' + unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), connection.key).toString('base64url'),
  });
  if (options.media && !options.range) headers.set('Accept-Encoding', 'identity');
  if (options.range) headers.set('Range', options.range);
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  return fetch(new URL('/internal/v1/archive' + path, connection.base), {
    redirect: 'error', signal: options.signal ?? AbortSignal.timeout(20_000), headers,
    method: options.method ?? (options.body !== undefined ? 'POST' : options.head ? 'HEAD' : 'GET'),
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

export function initializeLegacyArchiveOrigin(db: NewsroomDatabase) {
  if (db.getMeta(legacyMetadata) === null) {
    db.transaction(() => db.lockMeta(legacyMetadata, environmentOrigin() ?? 'unbound'));
  }
}

export const legacyArchiveOrigin = (db: NewsroomDatabase) => archiveOrigin(db.getMeta(legacyMetadata) ?? undefined);

function allowedOrigins(): string[] {
  return [...new Set([defaultOrigin, environmentOrigin(), ...(process.env.MEDIADB_INTERNAL_ALLOWED_ORIGINS ?? '')
    .split(',').map(value => archiveOrigin(value.trim()))].filter((origin): origin is string => !!origin))];
}

function credentials(db: NewsroomDatabase): (ArchiveCredentials & { source: 'database' | 'server' }) | undefined {
  const saved = db.getMeta(metadata);
  if (saved) return { ...(JSON.parse(saved) as ArchiveCredentials), source: 'database' };
  const origin = process.env.MEDIADB_INTERNAL_BASE_URL;
  const key = process.env.MEDIADB_ARCHIVE_PRIVATE_KEY;
  if (origin || key) return { origin: origin ?? '', privateKey: key ?? '', source: 'server' };
}

export function publicArchiveSettings(db: NewsroomDatabase) {
  const saved = credentials(db);
  const key = saved?.privateKey ? privateKey(saved.privateKey) : undefined;
  return {
    origin: archiveOrigin(saved?.origin) ?? '',
    publicKey: key ? createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString() : undefined,
    hasKey: !!saved?.privateKey,
    source: saved?.source ?? 'none',
    allowedOrigins: allowedOrigins(),
    canSave: db.hasStoredSecretsEncryption(),
  };
}

export function readArchiveConnection(db: NewsroomDatabase): ArchiveConnection {
  const saved = credentials(db);
  if (!saved?.origin || !saved.privateKey) return { state: 'missing' };
  const origin = archiveOrigin(saved.origin);
  if (!origin || (saved.source === 'database' && !allowedOrigins().includes(origin))) return { state: 'invalid' };
  const key = privateKey(saved.privateKey);
  return key ? { state: 'configured', base: new URL(origin), key } : { state: 'invalid' };
}

export function saveArchiveSettings(db: NewsroomDatabase, input: { origin: string; privateKey?: string }) {
  if (!db.hasStoredSecretsEncryption()) return 'ARCHIVE_ENCRYPTION_REQUIRED';
  const origin = archiveOrigin(input.origin.trim());
  if (!origin || !allowedOrigins().includes(origin)) return 'ARCHIVE_ORIGIN_NOT_ALLOWED';
  return db.transaction(() => {
    db.lockMeta(metadata, '');
    const previous = credentials(db);
    const key = input.privateKey?.trim() || (archiveOrigin(previous?.origin) === origin ? previous?.privateKey : undefined);
    if (!key || !privateKey(key)) return 'ARCHIVE_KEY_INVALID';
    db.setMeta(metadata, JSON.stringify({ origin, privateKey: key }));
    return null;
  });
}
