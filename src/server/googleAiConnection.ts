import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { managedGeminiModelId, type AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import { StoredSecrets } from './storedSecrets';

export const googleAiCallbackPath = '/api/v1/ai/google/callback';
const settingsKey = 'integrations.aiGoogle.settings.v1';
const accountPrefix = 'integrations.aiGoogle.user.v1.';
const scope = 'https://www.googleapis.com/auth/cloud-platform';

const configurationFields = {
  projectId: z.string().trim().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
  clientId: z.string().trim().max(240).regex(/^[a-z0-9-]+\.apps\.googleusercontent\.com$/i),
  model: z.string().trim().refine(value => /^gemini-/i.test(managedGeminiModelId(value) ?? '')),
};
const secret = z.string().min(8).max(512).regex(/^[!-~]+$/);
const configuration = z.object({
  ...configurationFields, clientSecret: secret, enabled: z.boolean(),
  revision: z.uuid(), credentialRevision: z.uuid(),
});
export const googleAiSettingsInput = z.strictObject({
  ...configurationFields, clientSecret: secret.optional(), enabled: z.boolean(), expectedRevision: z.uuid().nullable(),
});
type Configuration = z.infer<typeof configuration>;
type SettingsInput = z.infer<typeof googleAiSettingsInput>;

function callbackUrl(config: AppConfig) {
  if (!config.appUrl) return null;
  try {
    const url = new URL(config.appUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return new URL(googleAiCallbackPath, url.origin).href;
  } catch { return null; }
}

function keyFor(userId: string) {
  return accountPrefix + createHash('sha256').update(userId).digest('hex');
}

function readSetting(db: NewsroomDatabase, config: AppConfig, hold = false) {
  const raw = hold ? db.lockMeta(settingsKey, '') : db.getMeta(settingsKey);
  return raw ? configuration.parse(JSON.parse(new StoredSecrets(config.database.storedSecrets).openAiVault(raw, settingsKey).value)) : null;
}

export function googleAiSettings(db: NewsroomDatabase, config: AppConfig) {
  const saved = readSetting(db, config);
  const redirectUri = callbackUrl(config);
  return {
    projectId: saved?.projectId ?? '',
    clientId: saved?.clientId ?? '',
    model: saved?.model ?? config.gemini.model.replace(/^models\//, ''),
    enabled: saved?.enabled ?? false,
    revision: saved?.revision ?? null,
    hasSecret: !!saved,
    canSave: db.hasStoredSecretsEncryption() && !!redirectUri,
    redirectUri,
  };
}

export function setGoogleAiSettings(db: NewsroomDatabase, config: AppConfig, input: SettingsInput) {
  if (!db.hasStoredSecretsEncryption() || !callbackUrl(config)) return 'unavailable';
  const saved = readSetting(db, config, true);
  if ((saved?.revision ?? null) !== input.expectedRevision) return 'changed';
  const { clientId, projectId, enabled, model } = input;
  const identityChanged = saved?.clientId !== clientId || saved?.projectId !== projectId || !!input.clientSecret;
  const clientSecret = input.clientSecret ?? (saved?.clientId === clientId ? saved?.clientSecret : undefined);
  if (!clientSecret) return 'missing-secret';
  const next: Configuration = {
    clientId, projectId, enabled, model: managedGeminiModelId(model)!, clientSecret, revision: randomUUID(),
    credentialRevision: !identityChanged && saved ? saved.credentialRevision : randomUUID(),
  };
  db.setMeta(settingsKey, new StoredSecrets(config.database.storedSecrets).sealAiVault(JSON.stringify(next), settingsKey));
  return 'saved';
}

interface Pending {
  workspace: 'newsroom' | 'programmes';
  state: string;
  verifier: string;
  session: string;
  credentialRevision: string;
  expiresAt: number;
}
interface Account {
  pending?: Pending;
  linked?: { refreshToken: string; credentialRevision: string; id: string };
  operation?: string;
  reconnect?: boolean;
}

function accountStore(db: NewsroomDatabase, config: AppConfig, userId: string) {
  const key = keyFor(userId);
  const encryption = new StoredSecrets(config.database.storedSecrets);
  return {
    read(hold = false): Account {
      const raw = hold ? db.lockMeta(key, '') : db.getMeta(key);
      return raw ? JSON.parse(encryption.openAiVault(raw, key).value) as Account : {};
    },
    write(value: Account) {
      db.setMeta(key, Object.keys(value).length ? encryption.sealAiVault(JSON.stringify(value), key) : '');
    },
  };
}

const sessionDigest = (id: string) => createHash('sha256').update(id).digest('hex');

export function googleAccountStatus(db: NewsroomDatabase, config: AppConfig, userId: string) {
  if (!db.hasStoredSecretsEncryption()) return { available: false, connected: false, reconnect: false, hasLink: false };
  const saved = readSetting(db, config);
  const { linked, reconnect } = accountStore(db, config, userId).read();
  const available = !!saved?.enabled && !!callbackUrl(config);
  return {
    available, connected: available && linked?.credentialRevision === saved?.credentialRevision && !!linked && !reconnect,
    hasLink: !!linked || !!reconnect,
    reconnect: !!reconnect || (!!linked && linked.credentialRevision !== saved?.credentialRevision),
  };
}

export function startGoogleAccount(db: NewsroomDatabase, config: AppConfig, userId: string, sessionId: string, workspace: Pending['workspace']) {
  const redirectUri = callbackUrl(config);
  const saved = readSetting(db, config);
  if (!redirectUri || !saved?.enabled) return null;
  const store = accountStore(db, config, userId);
  const current = store.read(true);
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  store.write({
    linked: current.linked, reconnect: current.reconnect,
    pending: { workspace, state, verifier, session: sessionDigest(sessionId), credentialRevision: saved.credentialRevision, expiresAt: Date.now() + 600_000 },
  });
  const query = new URLSearchParams({
    client_id: saved.clientId, redirect_uri: redirectUri, scope, state, response_type: 'code', access_type: 'offline',
    prompt: 'select_account consent', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + query;
}

export function consumeGoogleAccount(db: NewsroomDatabase, config: AppConfig, userId: string, sessionId: string, state: string, hasCode: boolean) {
  const redirectUri = callbackUrl(config);
  const saved = readSetting(db, config);
  const store = accountStore(db, config, userId);
  const current = store.read(true);
  const pending = current.pending;
  if (!pending || pending.state !== state || pending.session !== sessionDigest(sessionId)) return null;
  const operation = randomUUID();
  const valid = hasCode && !!redirectUri && saved?.enabled && saved.credentialRevision === pending.credentialRevision && pending.expiresAt > Date.now();
  store.write({ linked: current.linked, reconnect: current.reconnect, ...(valid && { operation }) });
  return valid ? { saved, redirectUri, pending, operation } : null;
}

const tokenResponse = z.object({
  access_token: z.string().min(1).max(8192),
  refresh_token: z.string().min(1).max(8192).optional(),
  scope: z.string().optional(),
  token_type: z.string().regex(/^bearer$/i),
});

export class GoogleAiCredentialRejected extends Error {}

async function requestToken(saved: Configuration, params: Record<string, string>) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ client_id: saved.clientId, client_secret: saved.clientSecret, ...params }),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    if (response.status === 400 && detail?.error === 'invalid_grant') throw new GoogleAiCredentialRejected();
    throw new Error('Google AI token exchange failed');
  }
  return tokenResponse.parse(await response.json());
}

export async function exchangeGoogleAccount(proof: NonNullable<ReturnType<typeof consumeGoogleAccount>>, code: string) {
  const token = await requestToken(proof.saved, {
    grant_type: 'authorization_code', code, redirect_uri: proof.redirectUri, code_verifier: proof.pending.verifier,
  });
  if (!token.refresh_token || !token.scope?.split(' ').includes(scope)) throw new Error('Missing Google AI grant');
  return token.refresh_token;
}

export function finishGoogleAccount(db: NewsroomDatabase, config: AppConfig, userId: string,
  proof: NonNullable<ReturnType<typeof consumeGoogleAccount>>, refreshToken: string) {
  const saved = readSetting(db, config, true);
  const store = accountStore(db, config, userId);
  if (!saved?.enabled || saved.credentialRevision !== proof.saved.credentialRevision || store.read(true).operation !== proof.operation) return false;
  store.write({ linked: { refreshToken, credentialRevision: saved.credentialRevision, id: randomUUID() } });
  return true;
}

export function disconnectGoogleAccount(db: NewsroomDatabase, config: AppConfig, userId: string) {
  accountStore(db, config, userId).write({});
}

export function googleAiGrant(db: NewsroomDatabase, config: AppConfig, userId: string, hold = false) {
  const saved = readSetting(db, config, hold);
  const { linked, reconnect } = accountStore(db, config, userId).read(hold);
  if (!saved?.enabled || !callbackUrl(config) || reconnect || !linked || linked.credentialRevision !== saved.credentialRevision) return null;
  return { saved, linked };
}

export type GoogleAiGrant = NonNullable<ReturnType<typeof googleAiGrant>>;

export async function refreshGoogleAiGrant(db: NewsroomDatabase, config: AppConfig, userId: string, grant: GoogleAiGrant) {
  try {
    return (await requestToken(grant.saved, { grant_type: 'refresh_token', refresh_token: grant.linked.refreshToken })).access_token;
  } catch (error) {
    if (error instanceof GoogleAiCredentialRejected) db.transaction(() => {
      const store = accountStore(db, config, userId);
      const current = store.read(true);
      if (current.linked?.id === grant.linked.id) store.write({ ...current, linked: undefined, reconnect: true });
    });
    throw error;
  }
}
