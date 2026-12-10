import type { AuthContext } from './auth';
import { AI_PROVIDERS, type AppConfig } from './config';

type Actor = Pick<AuthContext, 'can'> & {
  user: Pick<AuthContext['user'], 'role' | 'isActive' | 'deletedAt'>;
};
type Settings = Pick<AppConfig, (typeof AI_PROVIDERS)[number] | 'defaultAiProvider'> &
  Partial<Pick<AppConfig, 'aiCopilotVaultProfiles'>>;
type StorageAvailability = { hasStoredSecretsEncryption(): boolean };
type VaultSelection = { profiles: readonly {id:string;provider:typeof AI_PROVIDERS[number];purpose:'copilot'|'provider-check';state:'active'|'revoked'}[];
  selected:Readonly<Record<string,string|null>> };

const planned = [
  { id: 'anthropic', kind: 'hosted' },
  { id: 'deepseek', kind: 'hosted' },
  { id: 'ollama', kind: 'local' },
  { id: 'custom', kind: 'custom' },
] as const;
const catalog = [
  ...AI_PROVIDERS.map((id) => ({ id, kind: 'hosted' as const, adapter: 'existing' as const })),
  ...planned.map((row) => ({ ...row, adapter: 'planned' as const })),
];

type Filter = { id?: unknown; kind?: unknown };
const kinds = ['hosted', 'local', 'custom'] as const;
function allowed(auth: Actor): boolean {
  const { user } = auth;
  return user.isActive !== false && !user.deletedAt &&
    (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') && auth.can('system.settings');
}

/** Safe provider projection. Its caller supplies a current authenticated context.
 * This projection inspects configured presence and encryption availability.
 */
export function inspectAiProviderCatalog(auth: Actor, config: Settings, storage: StorageAvailability, filter: unknown = {}, vault?:VaultSelection) {
  if (!allowed(auth)) return { kind: 'forbidden' as const };
  if (!filter || typeof filter !== 'object' || Array.isArray(filter) ||
      Object.keys(filter).some((key) => key !== 'id' && key !== 'kind')) return { kind: 'not-found' as const };
  const { id, kind } = filter as Filter;
  if ((id !== undefined && typeof id !== 'string') ||
      (kind !== undefined && !kinds.some((candidate) => candidate === kind))) return { kind: 'not-found' as const };
  const matches = catalog.filter((row) =>
    (id === undefined || row.id === id) && (kind === undefined || row.kind === kind));
  if (!matches.length) return { kind: 'not-found' as const };

  // Canonical config has already removed blank/placeholder keys. Read only
  // presence, never inspect/serialize a secret, model ID or arbitrary config DTO.
  const configured = new Set(AI_PROVIDERS.filter((id) => Boolean(config[id].apiKey)));
  const defaultProvider = config.defaultAiProvider;
  const selected = config.aiCopilotVaultProfiles;
  const selectedProfile=(provider:typeof AI_PROVIDERS[number],purpose:'copilot'|'provider-check')=>{
    const key=provider+':'+purpose;
    const id=vault?.selected[key]===undefined?(purpose==='copilot'?selected?.[provider]:undefined):vault.selected[key]??undefined;
    return id?vault?.profiles.find(profile=>profile.id===id&&profile.provider===provider&&profile.purpose===purpose&&profile.state==='active'):undefined;
  };
  const managedCredentialsEnabled = AI_PROVIDERS.some(id => !!selectedProfile(id,'copilot'));
  const providers = matches.map((row) => {
    if (row.adapter === 'planned') {
      return { id: row.id, kind: row.kind, adapter: row.adapter,
        credentialSource: 'none' as const, state: 'adapter-unavailable' as const };
    }
    if (selectedProfile(row.id,'copilot')) {
      return { id: row.id, kind: row.kind, adapter: row.adapter, credentialSource: 'managed-vault' as const,
        state: 'vault-selected' as const };
    }
    const present = configured.has(row.id);
    return { id: row.id, kind: row.kind, adapter: row.adapter,
      credentialSource: present ? 'server-environment' as const : 'none' as const,
      state: present ? 'configured-unverified' as const : 'not-configured' as const };
  });
  return { kind: 'ready' as const, data: {
    defaultProvider: defaultProvider && (configured.has(defaultProvider) || selectedProfile(defaultProvider,'copilot'))
      ? defaultProvider : null,
    storageEncryption: storage.hasStoredSecretsEncryption() ? 'configured' as const : 'not-configured' as const,
    managedCredentialsEnabled,
    providers,
  } };
}
