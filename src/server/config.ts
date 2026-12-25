import path from 'path';
import { parseIndexedTaskServing } from './indexedTaskServing';
import { parseAssignedTaskShadowLease } from './assignedTaskShadowLease';
import { parseNewsDestinations } from './newsDestinations';
import { approvedOgrafStudioUrl } from '../shared/ografStudioUrl';
import { z } from 'zod';
import { parseAiRequestLimits } from './aiScopedRequestLimits';
import { parseAiTextTariffs } from './aiUsagePricing';
import { storedSecretKeyFormat } from './storedSecrets';

import { aiHostedServiceProviders, aiServiceProviders, aiEndpointModelSchemas, defaultAnthropicModel, defaultDeepSeekModel,
  defaultOllamaModel, defaultCustomModel, type AiServicePreferences } from '../shared/aiServicePreferences';
import { provisionedAiOrigin } from './aiProvisionedEndpoint';

export const AI_HOSTED_PROVIDERS = aiHostedServiceProviders;
export type HostedAiProvider = (typeof AI_HOSTED_PROVIDERS)[number];
export const AI_PROVIDERS = aiServiceProviders;
export type AiProvider = (typeof AI_PROVIDERS)[number];

const vaultProfileId = z.uuidv4().transform(id => id.toLowerCase()).optional().or(z.literal('').transform(() => undefined));

export function managedGeminiModelId(model: string) {
  const id = model.replace(/^models\//, '');
  return /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,119}$/.test(id) ? id : undefined;
}

const bool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const int = (fallback: number, min = 0) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v === '') return fallback;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min) {
        ctx.addIssue({ code: 'custom', message: `must be an integer >= ${min}` });
        return z.NEVER;
      }
      return n;
    });

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const isProduction = env.NODE_ENV === 'production';
  const isTest = env.NODE_ENV === 'test';

  const schema = z.object({
    PORT: int(3000, 1),
    HOST: z.string().default('0.0.0.0'),
    DATA_DIR: z.string().default(path.join(process.cwd(), 'data')),
    DATABASE_ENGINE: z.enum(['sqlite', 'postgresql']).default('sqlite'),
    POSTGRES_URL: z.string().trim().refine(value => !value || /^postgres(?:ql)?:\/\//.test(value), 'must be a PostgreSQL connection URL').optional(),
    POSTGRES_SCHEMA: z.string().regex(/^[a-z][a-z0-9_]{0,45}$/).default('madar'),
    STORED_SECRETS_KEY: z.string().regex(storedSecretKeyFormat, 'must encode 32 bytes in hexadecimal').optional().or(z.literal('')),
    STORED_SECRETS_PREVIOUS_KEY: z.string().regex(storedSecretKeyFormat, 'must encode 32 bytes in hexadecimal').optional().or(z.literal('')),
    APP_URL: z.string().optional(),
    TRUST_PROXY: z.string().optional(),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default(isProduction ? 'info' : 'debug'),
    UPDATE_MODE: z.enum(['manual', 'github', 'webhook']).default('manual'),
    UPDATE_GITHUB_TOKEN: z.string().optional(),
    UPDATE_GITHUB_WORKFLOW: z.string().optional(),
    UPDATE_WEBHOOK_URL: z.string().optional(),
    UPDATE_WEBHOOK_SECRET: z.string().optional(),

    SESSION_TTL_HOURS: int(12, 1),
    REMEMBER_SESSION_DAYS: int(14, 1).refine(days => days <= 30, 'must be no more than 30 days'),
    // A temporary password issued by an administrator stops working after this many hours.
    TEMP_PASSWORD_HOURS: int(72, 1),
    COOKIE_SECURE: bool(isProduction),

    ADMIN_EMAIL: z.string().email().optional().or(z.literal('').transform(() => undefined)),
    ADMIN_PASSWORD: z.string().optional(),
    ADMIN_NAME: z.string().default('مدير النظام'),
    INSTALL_SETUP_TOKEN: z.string().trim().min(32).max(200).optional().or(z.literal('').transform(() => undefined)),

    SEED_DEMO_DATA: bool(!isProduction),
    DEMO_USER_PASSWORD: z.string().default('Madar@Demo2026'),
    // Demo accounts share one published password: production refuses them unless this is set on purpose.
    ALLOW_DEMO_IN_PRODUCTION: bool(false),

    ENABLE_SQL_CONSOLE: bool(!isProduction),
    EXPERIMENTAL_TASK_BLOCKED_LEDGER: bool(false),
    EXPERIMENTAL_ASSIGNED_TASK_SEARCH: bool(false),
    ASSIGNED_TASK_SEARCH_SHADOW_PILOT: z.string().optional(),
    INDEXED_TASK_SEARCH_SERVING: z.string().optional(),
    INDEXED_TASK_SEARCH_CANARY: z.string().optional(),
    EXPERIMENTAL_EVIDENCE_REPLAY: bool(false),
    MADAR_NEWS_DESTINATIONS: z.string().trim().optional(),
    MADAR_GRAPHICS_STUDIO_DRAFTS: bool(true),
    MADAR_OGRAF_WORKER_QUEUE: z.string().trim().optional(),
    MADAR_OGRAF_STUDIO_URL: z.string().trim().optional(),
    ALLOW_DB_RESET: bool(!isProduction),
    SHUTDOWN_GRACE_SECONDS: int(isProduction ? 60 : 10, 5).refine(seconds => seconds <= 3600, 'must be no more than 3600 seconds'),
    BACKUP_INTERVAL_HOURS: int(24, 0),
    BACKUP_RETENTION: int(20, 1),
    BACKUP_DIRECTORY: z.string().optional(),
    BACKUP_REMOTE: z.string().optional(),
    // Finished news untouched for this many days leaves the synced newsroom (0 = sync everything).
    NEWS_ACTIVE_DAYS: int(90, 0),
    // Agency wire feeds (RSS/Atom) configured per news source.
    WIRE_POLL_MINUTES: int(5, 0),
    WIRE_RETENTION_DAYS: int(3, 1),
    WIRE_ALLOW_PRIVATE_HOSTS: bool(false),
    // Data retention (days; 0 keeps forever).
    TRASH_RETENTION_DAYS: int(30, 0),
    NOTIFICATION_RETENTION_DAYS: int(90, 0),
    LOG_RETENTION_DAYS: int(365, 0),
    AUDIT_LOG_RETENTION_DAYS: int(0, 0),

    RATE_LIMIT_PER_MINUTE: int(600, 10),
    LOGIN_RATE_LIMIT_PER_15MIN: int(20, 3),

    MEDIA_MAX_UPLOAD_MB: int(500, 1),
    // Copying library files to Dropbox / Google Drive / the shared folder (seconds; 0 disables).
    STORAGE_SYNC_SECONDS: int(20, 0),
    BACKGROUND_JOB_QUEUE: z.enum(['bullmq', 'local']).default('bullmq'),

    // Outgoing e-mail for notifications (leave SMTP_HOST empty to disable e-mail).
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: int(587, 1),
    SMTP_SECURE: bool(false),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    MAIL_FROM: z.string().optional(),
    GUEST_TECH_AUTO_EMAIL: bool(false),
    // Web Push (VAPID). Generated and stored in the database when not provided.
    VAPID_PUBLIC_KEY: z.string().optional(),
    VAPID_PRIVATE_KEY: z.string().optional(),
    VAPID_SUBJECT: z.string().optional(),
    // How often queued notifications are delivered by e-mail/push (seconds; 0 disables delivery).
    NOTIFY_DELIVERY_SECONDS: int(15, 0),

    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().default('gemini-2.5-flash'),
    OPENAI_API_KEY: z.string().optional(),
    OPENAI_MODEL: z.string().trim().min(1).max(120).default('gpt-4.1-mini'),
    AI_OPENAI_CONNECTION_CHECK_ENABLED: bool(!isTest),
    AI_GEMINI_CONNECTION_CHECK_ENABLED: bool(!isTest),
    AI_OPENROUTER_CONNECTION_CHECK_ENABLED: bool(!isTest),
    AI_PROVIDER_CATALOG_ENABLED: bool(!isTest),
    AI_COPILOT_OPENAI_VAULT_PROFILE_ID: vaultProfileId,
    AI_COPILOT_GEMINI_VAULT_PROFILE_ID: vaultProfileId,
    AI_COPILOT_OPENROUTER_VAULT_PROFILE_ID: vaultProfileId,
    AI_COPILOT_ANTHROPIC_VAULT_PROFILE_ID: vaultProfileId,
    AI_COPILOT_DEEPSEEK_VAULT_PROFILE_ID: vaultProfileId,
    AI_COPILOT_CUSTOM_VAULT_PROFILE_ID: vaultProfileId,
    AI_OLLAMA_ORIGIN: z.string().trim().max(300).optional(),
    AI_CUSTOM_ORIGIN: z.string().trim().max(300).optional(),
    CUSTOM_AI_API_KEY: z.string().optional(),
    OLLAMA_MODEL: aiEndpointModelSchemas.ollama.default(defaultOllamaModel),
    CUSTOM_AI_MODEL: aiEndpointModelSchemas.custom.default(defaultCustomModel),
    AI_ANTHROPIC_CONNECTION_CHECK_ENABLED: bool(!isTest),
    AI_DEEPSEEK_CONNECTION_CHECK_ENABLED: bool(!isTest),
    ANTHROPIC_API_KEY: z.string().optional(),
    ANTHROPIC_MODEL: z.string().trim().max(120).regex(/^claude-[A-Za-z0-9][A-Za-z0-9._-]*$/).default(defaultAnthropicModel),
    DEEPSEEK_API_KEY: z.string().optional(),
    DEEPSEEK_MODEL: z.string().trim().max(120).regex(/^deepseek-[A-Za-z0-9][A-Za-z0-9._-]*$/).default(defaultDeepSeekModel),
    AI_PERSONAL_USAGE_SUMMARY_ENABLED: bool(!isTest),
    AI_ADMIN_USAGE_REPORT_ENABLED: bool(!isTest),
    // 0 keeps detailed usage history until an administrator explicitly configures a retention window.
    AI_USAGE_RETENTION_DAYS: int(0).refine(days => days === 0 || (days >= 32 && days <= 3650), 'must be 0 (disabled) or between 32 and 3650 days'),
    AI_USAGE_TEXT_TARIFFS: z.string().optional(),
    MEDIA_TRANSCRIPTION_AZURE_REGION: z.string().trim().regex(/^[a-z0-9]{2,35}$/).optional().or(z.literal('')),
    MEDIA_TRANSCRIPTION_AZURE_KEY: z.string().trim().optional(),
    MEDIA_TRANSCRIPTION_FFMPEG: z.string().trim().optional(),
    MEDIA_TRANSCRIPTION_AUTO: bool(false),
    OPENROUTER_API_KEY: z.string().optional(),
    OPENROUTER_MODEL: z.string().trim().min(1).max(120).default('openai/gpt-4.1-mini'),
    AI_DEFAULT_PROVIDER: z.enum(AI_PROVIDERS).optional().or(z.literal('').transform(() => undefined)),
    AI_DAILY_REQUESTS: int(120),
    AI_DAILY_REQUESTS_BY_ROLE: z.string().optional(),
    AI_REQUEST_LIMITS: z.string().optional(),
    AI_ATTACHMENT_MAX_MB: int(8).refine(value => value >= 0 && value <= 8),
    AI_ATTACHMENT_ISOLATED_OCR: bool(false),
    AI_WORKSPACE_RETENTION_ENABLED: bool(false),
    AI_WORKSPACE_SUPERVISION_ENABLED: bool(false),
    AI_REQUIRE_KNOWN_ATTEMPT_COST: bool(false),
    WORKSPACE_ASSISTANT_ENABLED: bool(false),
    WORKSPACE_ASSISTANT_CLASSIFIED_PREVIEW_ENABLED: bool(false),
  });

  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  const c = parsed.data;
  if (c.STORED_SECRETS_PREVIOUS_KEY && !c.STORED_SECRETS_KEY) {
    throw new Error('STORED_SECRETS_PREVIOUS_KEY requires STORED_SECRETS_KEY');
  }
  const roleLimit = z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/), z.number().int().min(0));
  let aiRoleLimits: Record<string, number> = {};
  try {
    if (c.AI_DAILY_REQUESTS_BY_ROLE?.trim()) aiRoleLimits = roleLimit.parse(JSON.parse(c.AI_DAILY_REQUESTS_BY_ROLE));
  } catch {
    throw new Error('AI_DAILY_REQUESTS_BY_ROLE must be a JSON object of role codes to nonnegative integer limits');
  }

  // Checked on every start; the letters-and-digits rule is applied when the account is created (seed.ts).
  if (c.ADMIN_PASSWORD && c.ADMIN_PASSWORD.length < 10) {
    throw new Error('ADMIN_PASSWORD must be at least 10 characters');
  }
  if (c.INSTALL_SETUP_TOKEN && (c.ADMIN_PASSWORD || c.SEED_DEMO_DATA)) {
    throw new Error('INSTALL_SETUP_TOKEN requires SEED_DEMO_DATA=false and an empty ADMIN_PASSWORD');
  }
  if (isProduction && c.SEED_DEMO_DATA && !c.ALLOW_DEMO_IN_PRODUCTION) {
    throw new Error('SEED_DEMO_DATA=true is refused in production: demo accounts share a published password. Set SEED_DEMO_DATA=false (or ALLOW_DEMO_IN_PRODUCTION=true for a demo server only).');
  }

  const aiProviderEnabled: Record<AiProvider, boolean> = { gemini: true, openai: true, openrouter: true, anthropic: true, deepseek: true, ollama: true, custom: true };
  const providers = {
    gemini: { apiKey: c.GEMINI_API_KEY?.trim() === 'MY_GEMINI_API_KEY' ? undefined : c.GEMINI_API_KEY?.trim() || undefined, model: c.GEMINI_MODEL },
    openai: { apiKey: c.OPENAI_API_KEY?.trim() || undefined, model: c.OPENAI_MODEL },
    openrouter: { apiKey: c.OPENROUTER_API_KEY?.trim() || undefined, model: c.OPENROUTER_MODEL },
    anthropic: { apiKey: c.ANTHROPIC_API_KEY?.trim() || undefined, model: c.ANTHROPIC_MODEL },
    deepseek: { apiKey: c.DEEPSEEK_API_KEY?.trim() || undefined, model: c.DEEPSEEK_MODEL },
    ollama: { apiKey: undefined, model: c.OLLAMA_MODEL, origin: provisionedAiOrigin('ollama', c.AI_OLLAMA_ORIGIN) },
    custom: { apiKey: c.CUSTOM_AI_API_KEY?.trim() || undefined, model: c.CUSTOM_AI_MODEL, origin: provisionedAiOrigin('custom', c.AI_CUSTOM_ORIGIN) },
  };
  const aiCopilotVaultProfiles: Partial<Record<AiProvider, string>> = {
    openai: c.AI_COPILOT_OPENAI_VAULT_PROFILE_ID,
    gemini: c.AI_COPILOT_GEMINI_VAULT_PROFILE_ID,
    openrouter: c.AI_COPILOT_OPENROUTER_VAULT_PROFILE_ID,
    anthropic: c.AI_COPILOT_ANTHROPIC_VAULT_PROFILE_ID,
    deepseek: c.AI_COPILOT_DEEPSEEK_VAULT_PROFILE_ID,
    custom: c.AI_COPILOT_CUSTOM_VAULT_PROFILE_ID,
  };
  if (Object.values(aiCopilotVaultProfiles).some(Boolean) && !c.STORED_SECRETS_KEY) {
    throw new Error('Copilot vault profiles require STORED_SECRETS_KEY');
  }
  if (aiCopilotVaultProfiles.gemini && !managedGeminiModelId(c.GEMINI_MODEL)) {
    throw new Error('Managed Gemini requires a Google Gemini model ID');
  }
  if ((c.AI_DEFAULT_PROVIDER === 'ollama' || c.AI_DEFAULT_PROVIDER === 'custom') && !providers[c.AI_DEFAULT_PROVIDER].origin) {
    throw new Error('AI_DEFAULT_PROVIDER requires a server-provisioned destination for the selected provider');
  }
  if (c.AI_DEFAULT_PROVIDER && c.AI_DEFAULT_PROVIDER !== 'ollama' &&
      !providers[c.AI_DEFAULT_PROVIDER].apiKey && !aiCopilotVaultProfiles[c.AI_DEFAULT_PROVIDER]) {
    throw new Error('AI_DEFAULT_PROVIDER requires a key or vault profile for the selected provider');
  }
  const defaultAiProvider = c.AI_DEFAULT_PROVIDER ?? AI_HOSTED_PROVIDERS.find(id => providers[id].apiKey) ??
    AI_HOSTED_PROVIDERS.find(id => aiCopilotVaultProfiles[id]) ?? null;

  let trustProxy: boolean | number | string = false;
  if (c.TRUST_PROXY) {
    if (c.TRUST_PROXY === 'true') trustProxy = true;
    else if (c.TRUST_PROXY === 'false') trustProxy = false;
    else if (/^\d+$/.test(c.TRUST_PROXY)) trustProxy = Number(c.TRUST_PROXY);
    else trustProxy = c.TRUST_PROXY;
  }

  let graphicsStudioUrl: string | undefined;
  if (c.MADAR_GRAPHICS_STUDIO_DRAFTS && c.MADAR_OGRAF_STUDIO_URL) {
    const host = new URL(c.APP_URL || 'http://localhost');
    graphicsStudioUrl = approvedOgrafStudioUrl(c.MADAR_OGRAF_STUDIO_URL, host.origin);
    if (!graphicsStudioUrl || (isProduction && (!c.APP_URL || host.protocol !== 'https:' ||
        !graphicsStudioUrl.startsWith('https://') || new URL(graphicsStudioUrl).hostname === host.hostname))) {
      throw new Error('OGraf Studio requires an isolated HTTPS origin distinct from APP_URL.');
    }
  }
  const indexedTaskSearchServing = parseIndexedTaskServing(isProduction && c.DATABASE_ENGINE === 'postgresql',
    c.INDEXED_TASK_SEARCH_SERVING, c.INDEXED_TASK_SEARCH_CANARY, c.ASSIGNED_TASK_SEARCH_SHADOW_PILOT);
  return {
    isProduction,
    indexedTaskSearchServing,
    newsDestinations: parseNewsDestinations(c.MADAR_NEWS_DESTINATIONS),
    graphicsStudioUrl,
    graphicsWorkerQueue: graphicsStudioUrl && c.MADAR_OGRAF_WORKER_QUEUE && path.isAbsolute(c.MADAR_OGRAF_WORKER_QUEUE)
      ? c.MADAR_OGRAF_WORKER_QUEUE : undefined,
    experimentalTaskBlockedLedger: !isProduction && c.EXPERIMENTAL_TASK_BLOCKED_LEDGER,
    experimentalAssignedTaskSearch: !isProduction && c.EXPERIMENTAL_ASSIGNED_TASK_SEARCH,
    assignedTaskSearchShadowPilot: indexedTaskSearchServing.mode === 'off' && c.DATABASE_ENGINE === 'postgresql' && (c.LOG_LEVEL === 'info' || c.LOG_LEVEL === 'debug') &&
      (isProduction || !c.EXPERIMENTAL_ASSIGNED_TASK_SEARCH)
      ? parseAssignedTaskShadowLease(c.ASSIGNED_TASK_SEARCH_SHADOW_PILOT) : undefined,
    experimentalGraphicsStudioDrafts: c.MADAR_GRAPHICS_STUDIO_DRAFTS,
    graphicsUpstreamPilot: Boolean(graphicsStudioUrl) || isTest || env.NODE_ENV === 'development',
    experimentalEvidenceReplay: c.EXPERIMENTAL_EVIDENCE_REPLAY && (isTest || env.NODE_ENV === 'development' || env.NODE_ENV === 'staging'),
    shutdownGraceMs: c.SHUTDOWN_GRACE_SECONDS * 1000,
    isTest,
    port: c.PORT,
    host: c.HOST,
    dataDir: path.resolve(c.DATA_DIR),
    database: {
      defaultEngine: c.DATABASE_ENGINE,
      postgresUrl: c.POSTGRES_URL || undefined,
      postgresSchema: c.POSTGRES_SCHEMA,
      storedSecrets: {
        key: c.STORED_SECRETS_KEY || undefined,
        previousKey: c.STORED_SECRETS_PREVIOUS_KEY || undefined,
        requireEncryptionForWrites: isProduction && !c.ALLOW_DEMO_IN_PRODUCTION,
      },
    },
    appUrl: c.APP_URL,
    trustProxy,
    logLevel: c.LOG_LEVEL,
    updates: {
      mode: c.UPDATE_MODE, githubToken: c.UPDATE_GITHUB_TOKEN || undefined,
      workflow: c.UPDATE_GITHUB_WORKFLOW || undefined,
      webhookUrl: c.UPDATE_WEBHOOK_URL || undefined, webhookSecret: c.UPDATE_WEBHOOK_SECRET || undefined,
    },
    sessionTtlMs: c.SESSION_TTL_HOURS * 60 * 60 * 1000,
    rememberSessionTtlMs: c.REMEMBER_SESSION_DAYS * 24 * 60 * 60 * 1000,
    tempPasswordHours: c.TEMP_PASSWORD_HOURS,
    /** The process time zone (TZ); scheduled jobs and logs follow it, so production should set it. */
    timeZone: env.TZ || undefined,
    cookieSecure: c.COOKIE_SECURE,
    admin: { email: c.ADMIN_EMAIL, password: c.ADMIN_PASSWORD, name: c.ADMIN_NAME },
    installSetupToken: c.INSTALL_SETUP_TOKEN,
    seedDemoData: c.SEED_DEMO_DATA,
    demoUserPassword: c.DEMO_USER_PASSWORD,
    enableSqlConsole: c.ENABLE_SQL_CONSOLE,
    allowDbReset: c.ALLOW_DB_RESET,
    backupIntervalHours: c.BACKUP_INTERVAL_HOURS,
    backupRetention: c.BACKUP_RETENTION,
    backupDirectory: c.BACKUP_DIRECTORY || undefined,
    backupRemote: c.BACKUP_REMOTE || undefined,
    newsActiveDays: c.NEWS_ACTIVE_DAYS,
    wires: {
      pollMinutes: c.WIRE_POLL_MINUTES,
      retentionDays: c.WIRE_RETENTION_DAYS,
      allowPrivateHosts: c.WIRE_ALLOW_PRIVATE_HOSTS,
    },
    retention: {
      trashDays: c.TRASH_RETENTION_DAYS,
      notificationDays: c.NOTIFICATION_RETENTION_DAYS,
      logDays: c.LOG_RETENTION_DAYS,
      auditLogDays: c.AUDIT_LOG_RETENTION_DAYS,
    },
    rateLimitPerMinute: c.RATE_LIMIT_PER_MINUTE,
    loginRateLimitPer15Min: c.LOGIN_RATE_LIMIT_PER_15MIN,
    mediaMaxUploadBytes: c.MEDIA_MAX_UPLOAD_MB * 1024 * 1024,
    mediaTranscription: c.MEDIA_TRANSCRIPTION_AZURE_REGION && c.MEDIA_TRANSCRIPTION_AZURE_KEY ? {
      region: c.MEDIA_TRANSCRIPTION_AZURE_REGION,
      key: c.MEDIA_TRANSCRIPTION_AZURE_KEY,
      ffmpeg: c.MEDIA_TRANSCRIPTION_FFMPEG || undefined,
    } : undefined,
    mediaTranscriptionAuto: c.MEDIA_TRANSCRIPTION_AUTO && !!(c.MEDIA_TRANSCRIPTION_AZURE_REGION && c.MEDIA_TRANSCRIPTION_AZURE_KEY),
    storageSyncSeconds: c.STORAGE_SYNC_SECONDS,
    backgroundJobQueue: c.BACKGROUND_JOB_QUEUE,
    ...providers,
    defaultAiProvider,
    aiFallbackProviders: [] as AiProvider[],
    aiProviderEnabled,
    openAiConnectionCheckEnabled: c.AI_OPENAI_CONNECTION_CHECK_ENABLED,
    geminiConnectionCheckEnabled: c.AI_GEMINI_CONNECTION_CHECK_ENABLED,
    openRouterConnectionCheckEnabled: c.AI_OPENROUTER_CONNECTION_CHECK_ENABLED,
    anthropicConnectionCheckEnabled: c.AI_ANTHROPIC_CONNECTION_CHECK_ENABLED,
    deepSeekConnectionCheckEnabled: c.AI_DEEPSEEK_CONNECTION_CHECK_ENABLED,
    aiProviderCatalogEnabled: c.AI_PROVIDER_CATALOG_ENABLED,
    aiCopilotVaultProfiles,
    aiPersonalUsageSummaryEnabled: c.AI_PERSONAL_USAGE_SUMMARY_ENABLED,
    aiAdminUsageReportEnabled: c.AI_ADMIN_USAGE_REPORT_ENABLED && c.AI_PERSONAL_USAGE_SUMMARY_ENABLED,
    aiUsageRetentionDays: c.AI_USAGE_RETENTION_DAYS,
    aiAttachments: { maxBytes: c.AI_ATTACHMENT_MAX_MB * 1024 * 1024, isolatedOcr: c.AI_ATTACHMENT_ISOLATED_OCR },
    aiWorkspaceRetentionEnabled: c.AI_WORKSPACE_RETENTION_ENABLED,
    aiWorkspaceSupervisionEnabled: c.AI_WORKSPACE_SUPERVISION_ENABLED,
    aiUsageTextTariffs: parseAiTextTariffs(c.AI_USAGE_TEXT_TARIFFS),
    aiProviderManagedWebSearch: false,
    aiUsage: {
      pointLimits: undefined as AiServicePreferences['pointLimits'],
      monetaryBudgets: {} as AiServicePreferences['monetaryBudgets'],
      dailyRequests: c.AI_DAILY_REQUESTS, roleLimits: aiRoleLimits,
      scopedRequestLimits: parseAiRequestLimits(c.AI_REQUEST_LIMITS),
      requireKnownAttemptCost: c.AI_REQUIRE_KNOWN_ATTEMPT_COST,
    },
    workspaceAssistantEnabled: c.WORKSPACE_ASSISTANT_ENABLED,
    workspaceAssistantClassifiedPreviewEnabled: c.WORKSPACE_ASSISTANT_CLASSIFIED_PREVIEW_ENABLED,
    mail: c.SMTP_HOST
      ? {
          host: c.SMTP_HOST,
          port: c.SMTP_PORT,
          secure: c.SMTP_SECURE,
          user: c.SMTP_USER || undefined,
          pass: c.SMTP_PASS || undefined,
          from: c.MAIL_FROM || c.SMTP_USER || `Madar NRCS <no-reply@${c.SMTP_HOST}>`,
        }
      : undefined,
    vapid: {
      publicKey: c.VAPID_PUBLIC_KEY || undefined,
      privateKey: c.VAPID_PRIVATE_KEY || undefined,
      subject: c.VAPID_SUBJECT || (c.MAIL_FROM && /@/.test(c.MAIL_FROM) ? `mailto:${c.MAIL_FROM.replace(/^.*<|>.*$/g, '')}` : c.APP_URL || 'mailto:admin@localhost'),
    },
    deliverySeconds: c.NOTIFY_DELIVERY_SECONDS,
    autoGuestTechnicalEmail: c.GUEST_TECH_AUTO_EMAIL,
  };
}

export type AppConfig = ReturnType<typeof loadConfig>;

type AiConnections = Pick<AppConfig, AiProvider>;
export function aiAdapterHasDestination(config: AiConnections, provider: AiProvider) {
  return (provider !== 'ollama' && provider !== 'custom') || !!config[provider].origin;
}

export function hasAiEnvironmentConnection(config: AiConnections, provider: AiProvider) {
  return aiAdapterHasDestination(config, provider) && (provider === 'ollama' || !!config[provider].apiKey);
}
