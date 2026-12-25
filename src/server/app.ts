import { createIndexedTaskSearchMetrics, type ProductionTaskSearch } from './indexedTaskServing';
import { createDatabaseAssignedTaskShadowPilot } from './assignedTaskShadowPilot';
import { rosterCenterRouter } from './rosterCenter';
import { rosterLeavesRouter } from './rosterLeaves';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { readAssignedTaskSnapshot, readFreshAssignedTaskAuthority, topologySupportsAssignedSearch } from './postgres/assignedTaskSearchCandidate';
import { readDepartmentTaskLauncherSnapshot, readFreshDepartmentTaskLauncherAuthority } from './postgres/departmentTaskLauncherSearch';
import { createIndexedTaskLauncherReader, createSearchIngress, createTaskSearchSaveGate, queueIndexedTaskLauncherReads, createSearchPrechecks } from './indexedTaskLauncherReader';
import { bookingSuggestion } from './bookingSuggestion';
import { PostgresCommandTimeout } from './postgres/deadline';
import { BusinessWriteError } from './postgres/businessCommands';
import { coverageRelationsRouter } from './coverageRelations';
import { coverageFollowUpRouter } from './coverageFollowUp';
import { coverageClaimComparisonRouter } from './coverageClaimComparison';
import { episodeResearchRouter } from './episodeResearch';
import { createCloudEvidenceIndex } from './asyncEvidenceIndex';
import type { EvidenceLocalScorer, EvidenceReplay } from './studioEvidenceReplay';
import { publishedStudioEvidenceSelection, resolvePublishedStudioEvidence, studioEvidenceRouter } from './studioEvidenceRouter';
import { aiWorkspaceAgentRunsRouter } from './aiWorkspace/agentRuns';
import { aiWorkspaceGenerationRouter } from './aiWorkspace/generation';
import { aiWorkspaceLocalSettingsRouter } from './aiWorkspace/localSettings';
import { aiWorkspaceMemoryRouter } from './aiWorkspace/memory';
import { aiWorkspaceProjectReferencesRouter } from './aiWorkspace/projectReferences';
import { aiWorkspaceProjectMemoryRouter } from './aiWorkspace/projectMemory';
import { aiWorkspaceSharedMemoryRouter } from './aiWorkspace/sharedMemory';
import { aiWorkspaceProjectsRouter } from './aiWorkspace/projects';
import { aiWorkspaceThreadsRouter } from './aiWorkspace/threads';
import { createAiDispatchGate, prepareAiAttemptRuntime, withAiAttemptSettlement } from './aiWorkspace/attemptGateway';
import { aiStudioGovernanceRouter, activeStationPolicy } from './aiStudioGovernanceRouter';
import { policyMatches } from '../shared/aiEditorialPolicy';
import { aiFieldDocumentRouter } from './aiFieldDocumentRouter';
import { aiVoiceRouter } from './aiVoiceRouter';
import { aiQualityAnalyticsRouter } from './aiQualityAnalytics';
import { programmeStudioDraftsRouter } from './programmeStudioDrafts';
import { coverageResearchRouter } from './coverageResearch';
import { editorialIdeaBankRouter } from './editorialIdeaBank';
import { wireEditorialIdeaRouter } from './wireEditorialIdea';
import { xSourceAdminRouter } from './xSourceAdminRouter';
import { telegramSourceAdminRouter } from './telegramSourceAdminRouter';
import { wireArticleRouter } from './wireArticle';
import { readEpisodeTimingReview } from './episodeTimingReview';
import { DatabaseMaintenanceBusy } from './databaseMaintenance';
import { isLockActive, lockIdFor, parseEditLockId } from '../shared/collections';
import { aqTasksAdminRouter } from './aqTasksAdminRouter';
import { mediaArchiveRouter } from './mediaArchiveRouter';
import { newsDeliveryRouter } from './newsDelivery';
import { graphicsStudioDraftsRouter } from './graphicsStudioDraftsRouter';
import { graphicsStudioSettingsRouter } from './graphicsStudioSettings';
import { mediaProjectsRouter } from './mediaProjectsRouter';
import { chatSearchRouter } from './chatSearchRouter';
import { chatEntriesRouter } from './chatEntriesRouter';
import { databaseAdministrationRouter } from './databaseAdministrationRouter';
import { authenticationRouter } from './authenticationRouter';
import { newsArchiveRouter } from './newsArchiveRouter';
import { announcementsRouter } from './announcements';
import { academyHandoffRouter } from './academyHandoff';
import { dataReadRouter, TASK_LAUNCHER_BUDGET_MS, type TaskLauncherTestAuthority, type TaskLauncherTestReader } from './dataRead';
import { stationsOf } from '../shared/stations';
import { assistantArchiveSourceRouter } from './assistantArchiveSourceRouter';
import { assistantReadRouter } from './assistantReadRouter';
import { taskAutomationPreviewRouter } from './taskAutomationPreview';
import { taskAutomationDraftsRouter } from './taskAutomationDraftsRouter';
import { taskAutomationRuntimeRouter } from './taskAutomationRuntimeRouter';
import { followRouter } from './followRules';
import { guestTransferRouter } from './guestTransfer';
import { taskReportThresholdsRouter } from './taskReportThresholds';
import { APP_VERSION } from '../shared/releaseVersion';
import { correctionRecords, correctionTarget, NewsCorrectionError } from './newsCorrections';
import { shiftHandoverRouter } from './shiftHandovers';
import { shiftHandoverTransferRouter } from './shiftHandoverTransfer';
import { newsDraftUndoRouter } from './newsDraftUndo';
import { acknowledgeAssignmentNotice } from './notificationAcknowledgment';
import express, { NextFunction, Request, Response } from 'express';
import compression from 'compression';
import crypto from 'crypto';
import type { Episode, User } from '../types/index';
import { AI_HOSTED_PROVIDERS, AI_PROVIDERS, aiAdapterHasDestination, hasAiEnvironmentConnection,
  type AiProvider, type AppConfig } from './config';
import type { NativeTaskLauncherFixture, NewsroomDatabase } from './db';
import { logger } from './logger';
import { withRequestCorrelation, currentCorrelationId } from './requestCorrelation';
import { createRateLimiter } from './rateLimit';
import { changeBus, createRevCoalescer, MAX_OPS_PER_REQUEST, SyncService } from './sync';
import { canRead } from './policy';
import { assignedWorkOnly } from '../shared/assignedWork';
import { departmentsOf } from '../shared/departments';
import { generateBulletinMosXml, generateEpisodeMosXml } from './mos';
import { evaluateBulletinReadiness } from '../shared/bulletinReadiness';
import { firstMediaRightsBlocker, plannedMediaAirAt, segmentMediaIds } from '../shared/mediaEditorial';
import { isApprover, type Bulletin, type BulletinStory } from '../shared/bulletins';
import { reportPrompterCorrection } from './prompterCorrections';
import { bulletinStoryVersionAccess } from './bulletinStoryVersions';
import { approvedOgrafExportError, ografMaxVideoBytes, ografVideoMime, type OgrafExportTicket } from '../shared/ografExport';
import { bulletinClipUploadId, bulletinMediaReviewIssue } from '../shared/bulletinMediaReview';
import { COPILOT_MODES, type CopilotMode, canUseCopilot, getAiStatus, runCopilot } from './ai';
import { buildEditorialStyleGuidance } from './aiEditorialGuidance';
import { CopilotConnectorError, copilotProviderNotice } from './copilotConnectorResult';
import type { CopilotWorkspace } from '../shared/aiReview';
import type { AiServiceFeatureStatus, AiServiceTextRoute } from '../shared/aiServicePreferences';
import { dispatchVaultCopilot, getCopilotVaultPin, hasAiVaultSelection, lockUnmanagedCopilotCredential, matchesCopilotVaultPin } from './aiCredentialVault';
import { openRouterCreditsRouter, providerConnectionCheckRouter, providerConnectionCheckStatus, providerModelDirectoryRouter } from './providerConnectionCheckRouter';
import { googleAiRouter } from './googleAiRouter';
import { GoogleAiCredentialRejected, googleAiGrant, refreshGoogleAiGrant } from './googleAiConnection';
import { aiProviderCatalogRouter } from './aiProviderCatalogRouter';
import { aiServicePreferencesRouter, effectiveAiServiceConfig } from './aiServicePreferences';
import { aiPersonalUsageRouter } from './aiPersonalUsageRouter';
import { aiAdminUsageRouter } from './aiAdminUsageRouter';
import { AI_USAGE_REPORT_ENDPOINT } from '../shared/aiAdminUsageReport';
import { isAiCostCeilingBlocked } from './aiMonetaryBudget';
import { aiAttemptCostCeiling } from './aiUsagePricing';
import { moduleAllowed, requireModule } from './moduleAccess';
import { downloadableMediaUpload } from './linkedMedia';
import { MODULE_UNAVAILABLE } from '../shared/moduleAccess';
import { createAiBudget, isCopilotRequestKey } from './aiBudget';
import { OfflineAirError, prepareOfflinePacket } from './offlineAir';
import { importOfflineSession } from './offlineAirSessions';
import { offlineDraftTarget } from './offlineAirDrafts';
import { MEDIA_FILE_URL_PREFIX, UploadError, mediaUploadIsTrashed, receiveUpload, sendErrorAfterDrain, uploadsDir } from './uploads';
import { externalIntakeRouter } from './externalIntake';
import { monitorRoomRouter } from './monitorRoomRouter';
import { monitorPlayerRouter } from './monitorPlayerRouter';
import { checkFieldUploadOwner, createResumableUploadRouter } from './resumableUploads';
import { destinationUploadHooks, mediaDestinationRouter } from './mediaDestinationRoutes';
import { mediaTranscriptionRouter } from './mediaTranscription';
import { messageActionsRouter } from './messageActions';
import { workDeliverablesRouter } from './workDeliverables';
import { cgBridgeRouter } from './cgBridgeRouter';
import { workFocusRouter } from './workFocus';
import { workLogRouter } from './workLog';
import { myRosterRouter } from './myRoster';
import { bulletinImportRouter } from './bulletinImportRouter';
import { mediaUploadPersistence, queueCopiesForUpload, registerStorageRoutes, sendStoredFile } from './storage';
import path from 'path';
import fs from 'fs';
import { StoredSecretConfigurationError } from './storedSecrets';
import {
  CSRF_HEADER,
  buildAuthContext,
  csrfGuard,
  type AuthContext,
  loadRoles,
  parseCookies,
  passwordChangeGuard,
  SESSION_COOKIE,
  currentBusinessActor,
  requireAuth,
  requirePermission,
  sessionIdFromToken,
  sessionMiddleware,
} from './auth';
import { readMonitoredSource, getFeedStatus, pollWires } from './wires';
import { mailEnabled, notificationEmail, sendEmail, sendPush, vapidKeys } from './delivery';
import { allowedPushEndpoint } from './networkDestinations';
import { recordAuditEntry } from './businessAudit';
import { editLockTarget } from './editLockAdministration';
import { ENTITY_ID_PATTERN, HISTORY_COLLECTIONS, SINGLETON_ID } from '../shared/collections';
import { adminOverview } from './adminOverview';
import { adminSessions, parseSessionFilters } from './adminSessions';
import { lastVerifiedExternalBackup } from './backupDelivery';
import { stationUsage } from './stationRemoval';
import { listNewsReportRecords, summarizeNewsReport } from './newsReport';
import { readDepartmentWork } from './departmentWork';
import { settingsWorkImpact } from './settingsWorkImpact';
import { canOpenScreen } from '../shared/screens';
import { findUserRole } from '../shared/rbac';
import { createAppUpdates } from './appUpdates';
import { isNewerVersion, type AppUpdateStatus } from '../shared/appUpdates';
import { CHAT_UPLOAD_TYPES, canReadMessage, isInlineChatType, messageChannelVariants, parseChannel } from '../shared/chat';
import type { CollectionName, SyncOp } from '../shared/collections';
import { mayManageTemplate, publishedWorkflow, type PublishedWorkflow } from '../shared/workflowPublication';
import { CardMergeError, cardMergeCandidates } from './cardConsolidation';
import { isTrashCollection, isTrashScreen, TRASH_SECTIONS } from '../shared/trash';
import { decodeTrashCursor, readTrashPage, trashFiltersSchema } from './trash';
import { initializeTrashRetention, readTrashRetention } from './retention';

export { APP_VERSION };

/** Devices one person may stay signed in on; the least recently used sign-in ends beyond that. */
export const MAX_SESSIONS_PER_USER = 10;
/** Identifies this server process (health checks show when several run behind one address). */
const INSTANCE_ID = crypto.randomBytes(4).toString('hex');

/** API routes use named parameters only (no wildcards), so every parameter is a single string. */
type ApiRequest = Request<Record<string, string>>;
type AsyncHandler = (req: ApiRequest, res: Response, next: NextFunction) => Promise<unknown>;
const wrap = (fn: AsyncHandler) => (req: Request, res: Response, next: NextFunction) => fn(req as ApiRequest, res, next).catch(next);

export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

function denyAssignedOnlyScope(auth: { can: (permission: string) => boolean }) {
  if (assignedWorkOnly(auth.can)) throw new HttpError(403, 'هذا المسار غير متاح للحسابات المقيّدة بالعمل المسند');
}

/** Security headers; the CSP forbids inline scripts, which neutralises stored-XSS payloads. */
function securityHeaders(config: AppConfig) {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    "connect-src 'self'",
    "frame-ancestors 'self'",
    ...(config.graphicsStudioUrl ? ["frame-src 'self' " + new URL(config.graphicsStudioUrl).origin] : []),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
    // Vite's dev server injects inline scripts, so the CSP is only enforced for built assets.
    if (config.isProduction) res.setHeader('Content-Security-Policy', csp);
    if (config.cookieSecure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  };
}

export function createApp(db: NewsroomDatabase, config: AppConfig, options?: {
  taskLauncherTestReader?: TaskLauncherTestReader;
  nativeTaskLauncherFixture?: NativeTaskLauncherFixture;
  productionTaskSearch?: ProductionTaskSearch;
  evidenceReplay?: EvidenceReplay;
  evidenceLocalScorer?: EvidenceLocalScorer;
}) {
  const app = express();
  initializeTrashRetention(db);
  const experimentalIndexedSearch = !config.isProduction && config.experimentalAssignedTaskSearch && db.engine === 'postgresql';
  const productionTaskSearch = config.isProduction && config.indexedTaskSearchServing.mode !== 'off' &&
    db.engine === 'postgresql' && options?.productionTaskSearch?.enabled() ? options.productionTaskSearch : undefined;
  const indexedSearch = experimentalIndexedSearch || !!productionTaskSearch;
  const searchEnabled = () => experimentalIndexedSearch || productionTaskSearch?.enabled() === true;
  const searchMetrics = productionTaskSearch && createIndexedTaskSearchMetrics();
  if (searchMetrics) app.locals.indexedTaskSearchMetrics = searchMetrics.snapshot;
  const compactTaskSyncConfigured = experimentalIndexedSearch ||
    (!!productionTaskSearch && config.indexedTaskSearchServing.mode === 'eligible');
  // The eligible writer optimization must stop with native search; a kill
  // latches until restart and the ordinary authenticated write path stays available.
  const compactTaskSync = () => compactTaskSyncConfigured && searchEnabled();
  const sync = new SyncService(db, config.dataDir, config.newsActiveDays,
    config.mediaTranscriptionAuto ? { video: !!config.mediaTranscription?.ffmpeg } : undefined,
    config.experimentalTaskBlockedLedger, compactTaskSync, config.experimentalGraphicsStudioDrafts);
  const updates = createAppUpdates(config.updates, db);
  const broadcastActive = () => db.listCollection('onAir').some(row => ['LIVE', 'RUNNING', 'PAUSED'].includes(String(row.d?.status)));
  let draining = false;
  const streams = new Set<Response>();
  app.locals.beginShutdown = () => {
    draining = true;
    for (const stream of streams) stream.end();
  };

  app.disable('x-powered-by');
  app.set('trust proxy', config.isProduction && config.trustProxy === true ? 'loopback' : config.trustProxy);
  const searchSaveGate = indexedSearch
    ? createTaskSearchSaveGate() : undefined;
  const prechecks = searchSaveGate && createSearchPrechecks();
  // Canary admissions begin only after parsing the account hint. Do not
  // change the raw HTTP scheduling/queue of unrelated newsroom accounts.
  const wholePathIngress = compactTaskSyncConfigured;
  let ingress: ReturnType<typeof createSearchIngress> | undefined;
  if (wholePathIngress && searchSaveGate && !options?.nativeTaskLauncherFixture) {
    const searchIngress = createSearchIngress(searchSaveGate, TASK_LAUNCHER_BUDGET_MS, searchEnabled);
    ingress = searchIngress;
    // Keep the Express listener and its error handling. Route only the
    // experimental HTTP listener through admission before Express setup.
    const listen = app.listen;
    app.listen = (...args: unknown[]) => {
      const server: import('node:http').Server = Reflect.apply(listen, app, args);
      server.off('request', app);
      server.on('request', (req, res) => searchIngress.schedule(req, res, () => app(req, res)));
      return server;
    };
    app.post('/api/v1/data/task-launcher-search', (req, res, next) => {
      const arrival = searchIngress.take(req);
      if (!searchEnabled()) return next();
      if (arrival) {
        res.locals.searchDeadline = arrival.deadline;
        res.locals.searchBusy = arrival.busy;
        return next();
      }
      // Direct dispatch, e.g. the same app mounted behind another router.
      searchIngress.schedule(req, res, () => {
        const state = searchIngress.take(req);
        res.locals.searchDeadline = state?.deadline ?? performance.now() + TASK_LAUNCHER_BUDGET_MS;
        res.locals.searchBusy = state?.busy;
        next();
      });
    });
  }
  app.use(securityHeaders(config));
  app.use(compression({ filter: (req, res) => !req.path.endsWith('/stream') && compression.filter(req, res) }));

  // Request logging with correlation id.
  app.use('/api', (req, res, next) => {
    const started = Date.now();
    const requestId = crypto.randomUUID();
    res.setHeader('X-Request-Id', requestId);
    res.on('finish', () => {
      if (req.path === '/health' || req.path.endsWith('/stream')) return;
      logger.info('request', {
        requestId,
        method: req.method,
        path: req.originalUrl.split('?')[0],
        status: res.statusCode,
        ms: Date.now() - started,
        user: req.auth?.user.id,
      });
    });
    withRequestCorrelation(requestId, next);
  });

  const apiLimiter = createRateLimiter({
    windowMs: 60_000,
    max: config.rateLimitPerMinute,
    key: (req) => req.auth?.user.id ? `user:${req.auth.user.id}` : `ip:${req.ip || 'unknown'}`,
    message: 'عدد كبير من الطلبات، حاول لاحقاً',
  });
  // Per account+IP (so colleagues behind one NAT do not lock each other out) and a wider
  // per-IP ceiling against password spraying. Account lockout adds a third layer.
  const loginAccountLimiter = createRateLimiter({
    windowMs: 15 * 60_000,
    max: config.loginRateLimitPer15Min,
    key: (req) => `${req.ip}|${String(req.body?.email || '').trim().toLowerCase()}`,
    message: 'محاولات دخول كثيرة، يرجى الانتظار 15 دقيقة',
  });
  const loginIpLimiter = createRateLimiter({
    windowMs: 15 * 60_000,
    max: config.loginRateLimitPer15Min * 10,
    key: (req) => `${req.ip}`,
    message: 'محاولات دخول كثيرة من هذا العنوان، يرجى الانتظار 15 دقيقة',
  });

  // Probes bypass user traffic limits and session processing.
  // Anonymous callers learn only that the server is up; the database and process identity
  // (for spotting several instances behind one address) are for signed-in colleagues.
  app.get('/api/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    const session = token && !db.maintenance.paused ? db.getSession(sessionIdFromToken(token)) : null;
    const signedIn = !!session && Date.parse(session.expiresAt) > Date.now();
    res.json({ status: 'ok', version: APP_VERSION, timestamp: new Date().toISOString(), ...(signedIn ? { dbId: db.dbId, instance: INSTANCE_ID } : {}) });
  });
  app.get('/api/ready', (_req, res) => {
    const healthy = !draining && !db.maintenance.paused && db.isHealthy();
    res.setHeader('Cache-Control', 'no-store');
    res.status(healthy ? 200 : 503).json({ status: healthy ? 'ready' : 'unavailable', database: healthy });
  });
  app.use('/api', (_req, res, next) => {
    if (!draining) return next();
    res.setHeader('Retry-After', '5');
    res.status(503).json({ success: false, code: 'DRAINING', error: 'الخادم يعاد تشغيله؛ حاول بعد لحظات' });
  });
  app.use('/api', createRateLimiter({ windowMs: 60_000, max: config.rateLimitPerMinute * 10,
    key: req => req.ip || 'unknown', message: 'عدد كبير من الطلبات من هذه الشبكة، حاول لاحقاً' }));
  if (wholePathIngress && searchSaveGate) app.post('/api/v1/data/task-launcher-search', (_req, res, next) => {
    if (!res.locals.searchBusy || !searchEnabled()) return next();
    searchMetrics?.record('nativeUnavailable');
    res.setHeader('Cache-Control', 'no-store').status(503)
      .json({ success: false, code: 'TASK_LAUNCHER_SEARCH_UNAVAILABLE' });
  });
  app.use('/api', express.json({ limit: '5mb' }));
  // Express 5 leaves req.body undefined without a JSON body; handlers validate an empty object instead.
  app.use('/api', (req, _res, next) => { if (req.body === undefined) req.body = {}; next(); });
  app.use('/api', (req, res, next) => {
    if (db.maintenance.paused) {
      res.setHeader('Retry-After', '5');
      res.setHeader('Cache-Control', 'no-store');
      sendErrorAfterDrain(req, res, 503, { success: false, code: 'DATABASE_MAINTENANCE', error: 'قاعدة البيانات تحت الصيانة؛ حاول مرة أخرى بعد لحظات' });
      return;
    }
    db.maintenance.request(release => {
      res.once('finish', release);
      res.once('close', release);
      next();
    });
  });
  app.use('/api', csrfGuard);
  const authenticate = sessionMiddleware(db, config, { compactSync: compactTaskSync });
  const checkPasswordChange = passwordChangeGuard(db);
  const indexedAuth = new WeakMap<AuthContext, { databaseId: string; generation: number }>();
  const verifiedIndexedDatabaseId = (auth: AuthContext) => {
    const admitted = indexedAuth.get(auth);
    return admitted?.generation === db.generation ? admitted.databaseId : undefined;
  };
  if (searchSaveGate) app.post('/api/v1/data/sync', (req, _res, next) => {
    const releaseIngress = ingress?.handoffSync(req);
    const ops = req.body?.ops;
    if (!searchEnabled() || !Array.isArray(ops) || !ops.length || ops.length > MAX_OPS_PER_REQUEST) {
      releaseIngress?.();
      return next();
    }
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      releaseIngress?.();
      return next();
    }
    // Provisional priority covers synchronous authentication and validation.
    // Rejection cannot hold it through delivery of an error response. The accepted
    // operation obtains its own lease before awaiting the write.
    searchSaveGate.duringWriteAdmission(() => {
      releaseIngress?.();
      next();
    });
  });
  let indexedAdmissions = 0;
  app.use('/api', async (req, res, next) => {
    const token = req.method === 'POST' && req.path === '/v1/data/task-launcher-search' &&
      searchEnabled() && !options?.nativeTaskLauncherFixture
      ? parseCookies(req.headers.cookie)[SESSION_COOKIE] : undefined;
    const userId = req.body?.scope?.userId;
    const databaseId = req.body?.scope?.dbId;
    if (!token || typeof userId !== 'string' || !ENTITY_ID_PATTERN.test(userId) ||
        typeof databaseId !== 'string' || !databaseId || databaseId.length > 128 ||
        (productionTaskSearch && !productionTaskSearch.matchesHint(userId, databaseId))) {
      return authenticate(req, res, next);
    }
    const unavailable = () => {
      searchMetrics?.record('nativeUnavailable');
      return res.setHeader('Cache-Control', 'no-store').status(503)
        .json({ success: false, code: 'TASK_LAUNCHER_SEARCH_UNAVAILABLE' });
    };
    if (indexedAdmissions >= 50) return unavailable();
    indexedAdmissions++;
    try {
      const admissionDeadline = res.locals.searchDeadline ?? performance.now() + TASK_LAUNCHER_BUDGET_MS;
      // Canary also shares one absolute budget from parsed admission through
      // the final native answer; a presence refresh never starts a new clock.
      if (productionTaskSearch) res.locals.searchDeadline = admissionDeadline;
      const sessionId = sessionIdFromToken(token);
      const admit = async () => {
        if (req.aborted || res.destroyed || !searchEnabled() || performance.now() >= admissionDeadline) return false;
        return !searchSaveGate || await searchSaveGate.waitUntilIdle(admissionDeadline);
      };
      const precheck = async () => {
        const release = await prechecks?.acquire(admissionDeadline, res);
        if (!release) return undefined;
        try {
          if (!await admit()) return undefined;
          // Pool checkout may finish after another foreground writer arrived.
          return await db.authenticateIndexedTaskSearch(sessionId, userId, databaseId, admit, !!productionTaskSearch);
        } finally { release(); }
      };
      let admitted = await precheck();
      if (req.aborted || res.destroyed) return;
      if (admitted === undefined || performance.now() >= admissionDeadline) return unavailable();
      if (productionTaskSearch) {
        // A positive native precheck must never fall back with its old principal.
        if (!searchEnabled() || (admitted && admitted.generation !== db.generation)) return unavailable();
        if (admitted?.presenceDue) {
          const admittedGeneration = admitted.generation;
          // This variant contains no auth. Ordinary authentication is the sole
          // authority allowed to refresh presence; never perform an extra touch
          // directly or run the canonical search as part of this retry.
          if (admitted.databaseId !== databaseId) return unavailable();
          req.auth = undefined;
          let ordinaryDone = false;
          authenticate(req, res, () => { ordinaryDone = true; });
          if (!ordinaryDone || req.aborted || res.destroyed) return;
          if (!searchEnabled() || admittedGeneration !== db.generation || performance.now() >= admissionDeadline) return unavailable();
          const refreshed = req.auth as AuthContext | undefined;
          // Anonymous ordinary auth follows the usual 401. A positive
          // identity outside the due binding cannot be reused even for a
          // canonical answer: sessionMiddleware reads the user before touching.
          if (!refreshed) return next();
          if (refreshed.user.id !== userId || refreshed.sessionId !== sessionId ||
              !productionTaskSearch.matchesAuth(refreshed, databaseId)) {
            req.auth = undefined;
            return unavailable();
          }
          // Ordinary authentication may have read the account before touching
          // its session. Do not reuse that principal if anything drifted during
          // the touch. Re-enter the bounded fresh async proof exactly once.
          req.auth = undefined;
          admitted = await precheck();
          if (req.aborted || res.destroyed) return;
          if (!admitted || admitted.presenceDue || !searchEnabled() || admitted.generation !== admittedGeneration ||
              admitted.generation !== db.generation || performance.now() >= admissionDeadline || admitted.databaseId !== databaseId ||
              admitted.auth.user.id !== userId || admitted.auth.sessionId !== sessionId ||
              !productionTaskSearch.matchesAuth(admitted.auth, databaseId)) return unavailable();
        }
        // Unknown topology/session, or account moved out of the canary station:
        // ordinary authentication is performed afresh before the canonical path.
        if (admitted && !productionTaskSearch.matchesAuth(admitted.auth, admitted.databaseId)) return authenticate(req, res, next);
      }
      if (!admitted || admitted.generation !== db.generation) return authenticate(req, res, next);
      if (admitted.presenceDue) return unavailable();
      // This identity belongs to this request and database generation. The
      // indexed route still re-establishes authorization before release.
      indexedAuth.set(admitted.auth, { databaseId: admitted.databaseId, generation: admitted.generation });
      req.auth = admitted.auth;
      return next();
    } catch {
      if (!req.aborted && !res.destroyed) return unavailable();
    } finally {
      indexedAdmissions--;
    }
  });
  // The scoped PostgreSQL precheck also requires current credentials and no temporary password.
  app.use('/api', (req, res, next) => req.auth && verifiedIndexedDatabaseId(req.auth) ? next() : checkPasswordChange(req, res, next));
  app.use('/api', apiLimiter);

  const audit = (
    actor: Pick<User, 'id' | 'fullName' | 'role'> | null,
    actionType: string,
    targetEntity: string,
    targetId: string,
    severity: string,
    details: string,
    ip?: string,
    cgHistory?: import('../shared/cgHistory').CgHistoryStamp
  ) => {
    const detail = actionType.startsWith('DB_') && currentCorrelationId() ? `${details} · رقم التتبع: ${currentCorrelationId()}` : details;
    recordAuditEntry(db, actor, actionType, targetEntity, targetId, severity, detail, ip, cgHistory);
    db.afterCommit(() => changeBus.emit('rev', db.currentRev()));
  };

  app.get('/api/v1/news/:id/corrections', requireAuth, requireModule('news'), (req: ApiRequest, res) => {
    try {
      const { row } = correctionTarget(db, req.auth!, req.params.id);
      if (!moduleAllowed(req.auth!, 'news', row.d.stationId)) throw new HttpError(403, MODULE_UNAVAILABLE);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, data: { newsVersion: row.v, newsTitle: row.d.title || '', newsText: row.d.content || '', ...correctionRecords(db, req.auth!, row.id), historyVersions: db.listHistory('news', row.id).map(h => h.version) } });
    } catch (error) { if (error instanceof NewsCorrectionError) throw new HttpError(error.status, error.message); throw error; }
  });
  app.post('/api/v1/news/:id/corrections', requireAuth, requireModule('news'), async (req: ApiRequest, res) => {
    const data = await sync.runBusiness(req.auth!, { kind: 'correction', input: { ...req.body, newsId: req.params.id } }, req.ip);
    res.json({ success: true, data });
  });
  // --- Health ----------------------------------------------------------------
  const updateNeedsBackup = () => {
    if (!config.isProduction || !updates.deployment) return false;
    const backupAt = Date.parse(lastVerifiedExternalBackup(db, config)?.at || '');
    const age = Date.now() - backupAt;
    return !Number.isFinite(age) || age < 0 || age > 24 * 60 * 60 * 1000;
  };
  app.get('/api/v1/updates', requireAuth, wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const canDeploy = req.auth!.can('system.settings');
    const data: AppUpdateStatus = {
      deployedVersion: APP_VERSION,
      latest: await updates.latest(),
      broadcastActive: broadcastActive(),
      deployment: canDeploy ? updates.deployment : null,
      requestedVersion: canDeploy ? updates.requestedVersion(APP_VERSION) : null,
      tracking: canDeploy ? updates.tracking(APP_VERSION) : undefined,
      backupRequired: canDeploy && updateNeedsBackup(),
    };
    res.json({ success: true, data });
  }));

  app.post('/api/v1/updates/deploy', requirePermission('system.settings'), wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!updates.deployment) throw new HttpError(409, 'النشر من داخل البرنامج غير مهيأ على هذا الخادم');
    if (req.body?.localAirEnded !== true) throw new HttpError(400, 'أكد انتهاء جلسات الهواء المحلية قبل طلب النشر');
    if (broadcastActive()) throw new HttpError(409, 'توجد جلسة بث نشطة، أنهِها قبل طلب النشر', 'AIR_ACTIVE');
    const latest = await updates.latest();
    if (!latest) throw new HttpError(503, 'تعذر التحقق من أحدث إصدار منشور');
    if (req.body.version !== latest.version || !isNewerVersion(latest.version, APP_VERSION)) {
      throw new HttpError(409, 'تغيّر الإصدار المتاح. افحص الإصدارات مجددًا.');
    }
    const { sessionId, user: actor } = req.auth!;
    const session = db.getSession(sessionId);
    const user = db.getRow('users', actor.id)?.d as User | undefined;
    if (!session || Date.parse(session.expiresAt) <= Date.now() || !user || user.isActive === false || user.deletedAt) {
      throw new HttpError(401, 'انتهت صلاحية الجلسة');
    }
    if (!buildAuthContext(db, user, sessionId).can('system.settings')) {
      throw new HttpError(403, 'تحتاج إلى صلاحية إدارة النظام لطلب النشر');
    }
    if (broadcastActive()) throw new HttpError(409, 'توجد جلسة بث نشطة، أنهِها قبل طلب النشر', 'AIR_ACTIVE');
    if (updateNeedsBackup()) throw new HttpError(409, 'أنشئ نسخة احتياطية كاملة وتحقق من تسليمها إلى وجهة خارجية خلال آخر 24 ساعة قبل النشر', 'UPDATE_BACKUP_REQUIRED');
    const result = await updates.dispatch(latest.version, APP_VERSION);
    if (result === 'failed') throw new HttpError(502, 'تعذر تأكيد استلام نظام النشر للطلب');
    if (result === 'pending') throw new HttpError(409, 'طلب نشر لهذا الإصدار قيد المعالجة');
    audit(user, 'APP_UPDATE_REQUEST', 'SYSTEM', latest.version, 'INFO', `طلب نشر إصدار مدار v${latest.version}`, req.ip);
    res.status(202).json({ success: true, data: { version: latest.version } });
  }));

  app.get('/api/v1/admin/runtime', requirePermission('system.settings'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { user } = req.auth!;
    const providerAdmin = user.isActive !== false && !user.deletedAt && (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN');
    res.json({ data: { version: APP_VERSION, databaseHealthy: db.isHealthy(),
      sessionTtlHours: config.sessionTtlMs / 3600000, rateLimitPerMinute: config.rateLimitPerMinute,
      backupIntervalHours: config.backupIntervalHours, backupRetention: config.backupRetention,
      externalBackup: !!config.backupDirectory, cloudBackup: !!config.backupRemote, secureCookie: config.cookieSecure,
      ...(() => {
        if (!providerAdmin) return {};
        try {
          const { config: aiConfig } = effectiveAiServiceConfig(db, config);
          return { ...(aiConfig.aiProviderCatalogEnabled ? { aiProviderCatalogAvailable: true } : {}), ...providerConnectionCheckStatus(db, aiConfig) };
        } catch { return {}; }
      })(),
    } });
  });


  // What the administrator follows day to day: sessions, storage, people, content and background jobs.
  app.get('/api/v1/admin/overview', requirePermission('system.settings'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: adminOverview(db, config, Date.now(), req.auth!.can('users.view'), req.auth!) });
  });

  app.get('/api/v1/admin/sessions', requirePermission('users.view'), requirePermission('audit.view'), (req: ApiRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const filters = parseSessionFilters(req.query);
    if (!filters) throw new HttpError(400, 'معرّفات أو خيارات صفحات الجلسات غير صالحة');
    res.json({ success: true, data: adminSessions(db, req.auth!, filters) });
  });

  const adminSessionLimiter = createRateLimiter({
    windowMs: 5 * 60_000,
    max: 20,
    key: req => req.auth!.user.id,
    message: 'محاولات كثيرة لإنهاء الجلسات. حاول بعد بضع دقائق.',
  });

  // Signs a colleague out of every device (a lost phone, a shared computer left open).
  app.post('/api/v1/admin/sessions/revoke', requirePermission('users.suspend_delete'), adminSessionLimiter, async (req: ApiRequest, res) => {
    const data = await sync.runBusiness(req.auth!, { kind: 'accountRevokeSessions', input: { targetId: String(req.body?.userId || '') } }, req.ip);
    res.json(data);
  });

  // --- Authentication ------------------------------------------------------

  app.use(authenticationRouter({ db, config, sync, audit, loginIpLimiter, loginAccountLimiter, HttpError,
    changed: () => changeBus.emit('rev', db.currentRev()), maxSessions: MAX_SESSIONS_PER_USER }));

  // --- Media uploads ---------------------------------------------------------
  const auditMediaTransfer = (req: Request, action: 'STORAGE_FILE_UPLOAD' | 'STORAGE_FILE_DOWNLOAD', record: { id: string; originalName: string }) => {
    try {
      audit(req.auth!.user, action, 'MEDIA_FILE', record.id, 'INFO', record.originalName, req.ip);
    } catch {
      logger.error('could not record media transfer audit', { id: record.id, action });
    }
  };
  app.use('/api/v1/news-delivery', newsDeliveryRouter(db, config.newsDestinations));
  app.use('/api/v1/external-intake', externalIntakeRouter(db, config));

  const pilot = config.experimentalEvidenceReplay && !config.isProduction ? options : undefined;
  app.use('/api/v1/media-archive', mediaArchiveRouter(db, audit, pilot?.evidenceLocalScorer));
  app.use('/api/v1/aq-tasks/settings', aqTasksAdminRouter(db, sync));
  app.use('/api/v1/media-projects', mediaProjectsRouter(db));
  if (config.experimentalGraphicsStudioDrafts) {
    app.use('/api/v1/graphics-studio/settings', graphicsStudioSettingsRouter(db, config.graphicsStudioUrl, config.graphicsWorkerQueue,
      (actor, details, ip) => audit(actor, 'GRAPHICS_STUDIO_SETTINGS_UPDATED', 'settings', SINGLETON_ID, 'INFO', details, ip)));
    app.use('/api/v1/graphics-studio/drafts', graphicsStudioDraftsRouter(db, config.graphicsUpstreamPilot, config.graphicsStudioUrl, config.graphicsWorkerQueue));
  }
  app.use('/api/v1/media', mediaTranscriptionRouter(db, config, () => changeBus.emit('rev', db.currentRev())));

  app.use('/api/v1/media/resumable', requirePermission('media.upload'), requireModule('media'),
    createResumableUploadRouter(db, config.dataDir, config.mediaMaxUploadBytes,
      (record, req) => {
        auditMediaTransfer(req, 'STORAGE_FILE_UPLOAD', record);
        queueCopiesForUpload(db, record, req);
      },
      () => mediaUploadPersistence(db, config), destinationUploadHooks(db, audit)));
  app.use('/api/v1/storage/destinations', mediaDestinationRouter(db, config, audit));

  app.post(
    '/api/v1/media/upload',
    requirePermission('media.upload'),
    requireModule('media'),
    wrap(async (req, res) => {
      try {
        const record = await receiveUpload(req, db, config.dataDir, config.mediaMaxUploadBytes, req.auth!.user.id,
          { persistence: mediaUploadPersistence(db, config) });
        auditMediaTransfer(req, 'STORAGE_FILE_UPLOAD', record);
        // Copied to the connected cloud (and the shared folder, when asked for on the local network).
        queueCopiesForUpload(db, record, req);
        res.status(201).json({
          success: true,
          data: {
            id: record.id,
            url: `${MEDIA_FILE_URL_PREFIX}${record.id}`,
            mimeType: record.mimeType,
            sizeBytes: record.sizeBytes,
            originalName: record.originalName,
          },
        });
      } catch (err) {
        if (err instanceof UploadError) throw new HttpError(err.status, err.message);
        throw err;
      }
    })
  );

  app.get('/api/v1/media/files/:id', requirePermission('media.view'), wrap(async (req, res) => {
    const record = downloadableMediaUpload(db, req.auth!, req.params.id);
    if (!record) throw new HttpError(404, 'الملف غير موجود');
    // Prevent execution and recheck authorization before reusing a cached asset.
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
    const download = req.query.download === '1' || record.mimeType.split(';', 1)[0].trim().toLowerCase() === 'application/pdf';
    res.setHeader('Cache-Control', download ? 'private, no-store, no-transform' : record.scope === 'legacy' ? 'private, no-store' : 'private, no-cache');
    const trackDownload = download && req.method === 'GET';
    let streamedBytes: number | undefined;
    if (trackDownload) {
      res.once('finish', () => {
        // Record the completed attachment transfer; browsing a preview, seeking or partial reads do not count.
        const size = record.sizeBytes;
        const wholeRange = res.statusCode === 206 && res.getHeader('Content-Range') === ('bytes 0-' + (size - 1) + '/' + size);
        if ((res.statusCode === 200 || wholeRange) && size > 0 &&
            (streamedBytes ?? Number(res.getHeader('Content-Length'))) === size) {
          auditMediaTransfer(req, 'STORAGE_FILE_DOWNLOAD', record);
        }
      });
    }
    res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(record.originalName)}`);
    // From the server's disk, else from Dropbox/Google Drive/the shared folder (see storage.ts).
    await sendStoredFile(db, config, req, res, record, HttpError, trackDownload ? bytes => { streamedBytes = bytes; } : undefined);
  }));

  // --- Isolated task/assignment deliverable uploads -------------------------
  app.use('/api/v1/work', requireAuth, workDeliverablesRouter(db, config, HttpError));
  app.use('/api/v1/task-rules', taskAutomationPreviewRouter(db, sync));
  app.use('/api/v1/task-rule-drafts', taskAutomationDraftsRouter(db, sync));
  app.use('/api/v1/task-automation', taskAutomationRuntimeRouter(db, !config.isProduction));
  app.use('/api/v1/follow-rules', followRouter(db));
  app.use('/api/v1/guests/transfer', guestTransferRouter(db, sync));
  app.use('/api/v1/operational-task-warnings', taskReportThresholdsRouter(db));
  app.use('/api/v1/monitor-player', monitorPlayerRouter(config.isProduction));
  app.use('/api/v1/monitor-room', requireAuth, monitorRoomRouter(db, audit));
  app.get('/api/v1/planning/booking-suggestion', requireAuth, (req: ApiRequest, res) => {
    res.set('Cache-Control', 'private, no-store');
    const { resourceId, start, end } = req.query;
    if (typeof resourceId !== 'string' || !ENTITY_ID_PATTERN.test(resourceId) ||
        typeof start !== 'string' || start.length > 40 || typeof end !== 'string' || end.length > 40) {
      throw new HttpError(400, 'فترة الحجز غير صالحة');
    }
    const result = bookingSuggestion(db, req.auth!, resourceId, start, end);
    if (result.kind === 'notFound') throw new HttpError(404, 'المورد غير متاح');
    if (result.kind === 'invalid') throw new HttpError(400, 'يلزم تحديد فرق التوقيت ومدة لا تتجاوز ٢٤ ساعة');
    res.json({ data: result });
  });
  app.use('/api/v1/my-roster', requireAuth, myRosterRouter(db));
  app.use('/api/v1/roster-leaves', requireAuth, rosterLeavesRouter(db));
  app.use('/api/v1/roster-center', requireAuth, rosterCenterRouter(db));
  app.use('/api/v1/work-focus', requireAuth, workFocusRouter(db, (status, message) => new HttpError(status, message)));
  app.use('/api/v1/work-log', requireAuth, workLogRouter(db, () => changeBus.emit('rev', db.currentRev())));
  app.use('/api/v1/cg', requireAuth, cgBridgeRouter(db, audit, undefined, sync));
  app.use('/api/v1/bulletin-import', requireAuth, bulletinImportRouter(db, sync));

  // --- Messaging: files and older history -------------------------------------

  app.use('/api/v1/chat/actions', messageActionsRouter(db, config, () => changeBus.emit('rev', db.currentRev()), HttpError));

  app.post(
    '/api/v1/chat/upload',
    requireAuth,
    requireModule('messaging'),
    wrap(async (req, res) => {
      if (assignedWorkOnly(req.auth!.can)) throw new HttpError(403, 'المراسلات غير متاحة لهذا الحساب');
      try {
        const record = await receiveUpload(req, db, config.dataDir, config.mediaMaxUploadBytes, req.auth!.user.id, { allowed: CHAT_UPLOAD_TYPES, scope: 'chat' });
        res.status(201).json({ success: true, data: { id: record.id, name: record.originalName, mimeType: record.mimeType, size: record.sizeBytes } });
      } catch (err) {
        if (err instanceof UploadError) throw new HttpError(err.status, err.message);
        throw err;
      }
    })
  );

  // A file is downloaded by whoever uploaded it and by the people who may read a message carrying it.
  app.get('/api/v1/chat/files/:id', requireAuth, requireModule('messaging'), (req: ApiRequest, res) => {
    if (assignedWorkOnly(req.auth!.can)) throw new HttpError(403, 'المراسلات غير متاحة لهذا الحساب');
    const record = /^[A-Za-z0-9_\-]+$/.test(req.params.id) ? db.getUpload(req.params.id) : null;
    const me = req.auth!.user.id;
    const ownUpload = record?.uploadedBy === me && (record.scope === 'chat' || !mediaUploadIsTrashed(db, record.id));
    if (!record || !(ownUpload || db.messagesWithUpload(record.id).some((m) => canReadMessage(m, me)))) throw new HttpError(404, 'الملف غير موجود');
    const filePath = path.join(uploadsDir(config.dataDir), record.storedName);
    if (!fs.existsSync(filePath)) throw new HttpError(404, 'الملف غير موجود');
    // Inert: never executed or sniffed; documents a browser cannot show are downloaded.
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `${isInlineChatType(record.mimeType) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(record.originalName)}`);
    res.type(record.mimeType);
    res.sendFile(filePath, { dotfiles: 'allow' });
  });

  app.get('/api/v1/chat/history', requireAuth, requireModule('messaging'), (req: ApiRequest, res) => {
    if (assignedWorkOnly(req.auth!.can)) throw new HttpError(403, 'المراسلات غير متاحة لهذا الحساب');
    const channel = String(req.query.channel || '');
    const before = String(req.query.before || '');
    const beforeId = typeof req.query.beforeId === 'string' ? req.query.beforeId : '';
    const parsed = parseChannel(channel, departmentsOf(db.getRow('settings', 'singleton')?.d));
    if (!parsed || !Number.isFinite(Date.parse(before)) || (beforeId && !ENTITY_ID_PATTERN.test(beforeId))) throw new HttpError(400, 'طلب غير صالح');
    const me = req.auth!.user.id;
    const messages = parsed.kind === 'dm' && !parsed.userIds.includes(me) ? [] :
      db.chatSearchRows(messageChannelVariants(channel), { timestamp: before, id: beforeId }, 60,
        parsed.kind === 'group' ? me : undefined).filter(m => canReadMessage(m, me));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: messages.reverse() });
  });

  app.use('/api/v1/chat', chatSearchRouter(db, (status, message) => new HttpError(status, message)));

  app.use('/api/v1/chat', chatEntriesRouter(db, sync, () => changeBus.emit('rev', db.currentRev()), (status, message) => new HttpError(status, message)));

  // --- Data synchronisation -------------------------------------------------

  app.get('/api/v1/settings/module-history', requirePermission('system.settings'), (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ rows: db.listHistory('settings', SINGLETON_ID).map(({ data, ...revision }) => ({
      ...revision, policy: data.moduleAccess ?? {},
    })) });
  });

  app.use('/api/v1/announcements', announcementsRouter(db, () => changeBus.emit('rev', db.currentRev())));
  app.use('/api/v1/academy/handoff', requireAuth, academyHandoffRouter());
  // The injected driver may publish only inside a disposable SQLite test app.
  // No real PostgreSQL driver or deployment option can enable this branch.
  const testReader = config.isTest && !config.isProduction && db.engine === 'sqlite' ? options?.taskLauncherTestReader : undefined;
  const testAuthority: TaskLauncherTestAuthority | undefined = testReader ? ({ userId, sessionId, dbId }) => {
    if (db.getMeta('db_id') !== dbId || db.maintenance.paused) return;
    const actor = currentBusinessActor(db, { userId, sessionId });
    const session = db.getSession(sessionId);
    const credentials = db.getCredentials(userId);
    const stationId = actor?.user.stationId;
    const revision = db.getMeta('rev');
    if (!actor || actor.user.isActive !== true || !session || session.userId !== userId ||
      !credentials || credentials.mustChangePassword || !stationId || revision === null ||
      !stationsOf(db.getRow('settings', SINGLETON_ID)?.d).some(station => station.id === stationId) ||
      !assignedWorkOnly(actor.can) || !actor.can('tasks.view') ||
      actor.moduleAllowed?.('tasks') !== true || actor.moduleHasStationLimits?.('tasks') !== false) return;
    const expiresAtMs = Date.parse(session.expiresAt);
    if (!Number.isFinite(expiresAtMs) || new Date(expiresAtMs).toISOString() !== session.expiresAt) return;
    return { schema: 'sqlite_fixture', databaseId: dbId, generation: db.generation, userId, sessionId,
      stationId, revision, expiresAtMs, active: true, credentialPresent: true, mustChangePassword: false };
  } : undefined;
  const nativeFixture = options?.nativeTaskLauncherFixture;
  const nativeTestReader = config.isTest && !config.isProduction && nativeFixture && db.ownsNativeTaskLauncherFixture(nativeFixture)
    ? createIndexedTaskLauncherReader(() => nativeFixture)
    : undefined;
  const indexedReader = indexedSearch && !nativeTestReader && !testReader ? (() => {
    const source = (): NativeTaskLauncherFixture | undefined => {
      const native = searchEnabled() ? db.indexedTaskLauncherSource() : undefined;
      if (!native || !productionTaskSearch) return native;
      return { ...native, isCurrent: () => native.isCurrent() && productionTaskSearch.enabled(),
        readBefore: (read, deadline, admit) => native.readBefore(read, deadline, async () =>
          productionTaskSearch.enabled() && (!admit || await admit()) && productionTaskSearch.enabled()) };
    };
    const assignedSearch = createIndexedTaskLauncherReader(source, searchSaveGate, productionTaskSearch ? {
      snapshot: (session, bound, query) => readAssignedTaskSnapshot(session, bound, query, false, true),
      authority: (pool, bound, deadline) => readFreshAssignedTaskAuthority(pool, bound, deadline, false, true),
    } : undefined);
    const departmentSearch = createIndexedTaskLauncherReader(source, searchSaveGate, {
      snapshot: readDepartmentTaskLauncherSnapshot, authority: readFreshDepartmentTaskLauncherAuthority,
    });
    return {
      verifiedDatabaseId: verifiedIndexedDatabaseId,
      appliesTo: (auth: AuthContext) => productionTaskSearch ? !!verifiedIndexedDatabaseId(auth) :
        !!verifiedIndexedDatabaseId(auth) || topologySupportsAssignedSearch(db.getRow('settings', SINGLETON_ID)?.d ?? null, auth.user),
      departmentAppliesTo: (auth: AuthContext) => experimentalIndexedSearch && auth.moduleAllowed?.('tasks') === true && !!auth.departmentTaskMembers?.(),
      ...(productionTaskSearch ? {
        wasAdmitted: (auth: AuthContext) => indexedAuth.has(auth),
        canRelease: (auth: AuthContext) => {
          const databaseId = verifiedIndexedDatabaseId(auth);
          return !!databaseId && productionTaskSearch.matchesAuth(auth, databaseId);
        },
        record: searchMetrics?.record,
      } : {}),
      search: queueIndexedTaskLauncherReads(input => input.departmentScoped ? departmentSearch(input) : assignedSearch(input)),
    };
  })() : undefined;
  const shadowPilot = !indexedSearch && db.engine === 'postgresql' && config.assignedTaskSearchShadowPilot
    ? createDatabaseAssignedTaskShadowPilot(db, config.assignedTaskSearchShadowPilot, counts => logger.info('assigned-task-shadow-pilot', counts))
    : undefined;
  app.use('/api/v1/data', dataReadRouter(() => db.dbId, sync, (status, message) => new HttpError(status, message),
    sessionMiddleware(db, config), passwordChangeGuard(db), testReader, testAuthority, nativeTestReader, indexedReader, shadowPilot));

  app.get('/api/v1/saved-news-filters', requireAuth, requireModule('news'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ rows: db.listCollection('savedNewsFilters').filter(row => row.d?.ownerId === req.auth!.user.id) });
  });
  app.use('/api/v1/shift-handovers', shiftHandoverTransferRouter(sync));
  app.use('/api/v1/news', newsDraftUndoRouter(db, sync));
  app.use('/api/v1/stories', coverageRelationsRouter(db, sync));
  app.use('/api/v1/stories', coverageResearchRouter(db));
  app.use('/api/v1/episodes', episodeResearchRouter(db));
  const cloudEvidenceIndex = !pilot?.evidenceLocalScorer && !pilot?.evidenceReplay ? createCloudEvidenceIndex(db, config) : undefined;
  app.use('/api/v1/studio', studioEvidenceRouter(db, pilot?.evidenceReplay, pilot?.evidenceLocalScorer, cloudEvidenceIndex));
  app.use('/api/v1/ai-workspace', aiWorkspaceThreadsRouter(db, config.aiWorkspaceSupervisionEnabled));
  app.use('/api/v1/ai-workspace', aiWorkspaceProjectsRouter(db));
  app.use('/api/v1/ai-workspace', aiWorkspaceProjectReferencesRouter(db));
  app.use('/api/v1/ai-workspace', aiWorkspaceProjectMemoryRouter(db));
  app.use('/api/v1/ai-workspace', aiWorkspaceSharedMemoryRouter(db));
  app.use('/api/v1/ai-workspace', aiWorkspaceMemoryRouter(db));
  app.use('/api/v1/ai-workspace', aiWorkspaceAgentRunsRouter(db, config));
  const aiLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 20,
    key: (req) => req.auth?.user.id || req.ip || 'unknown',
    message: 'تم تجاوز حد طلبات المساعد الذكي، حاول بعد دقيقة',
  });
  app.use('/api/v1/ai-workspace', aiWorkspaceGenerationRouter(db, config, { rateLimiter: aiLimiter }));
  app.use('/api/v1/ai/voice', aiVoiceRouter(db, config, aiLimiter));
  app.use(aiWorkspaceLocalSettingsRouter(db));
  app.use('/api/v1/programme-studio', programmeStudioDraftsRouter(db));
  app.use('/api/v1/ai-studio/governance', aiStudioGovernanceRouter(db));
  app.use(aiQualityAnalyticsRouter(db, config, aiLimiter));
  app.use('/api/v1/stories', coverageClaimComparisonRouter(db));
  app.use('/api/v1/wires', wireEditorialIdeaRouter(db, sync));
  app.use('/api/v1/wires', wireArticleRouter(db));
  app.use(xSourceAdminRouter(db, (actor, ip) => audit(actor, 'SOURCE_X_SETTINGS_UPDATED', 'settings', SINGLETON_ID, 'INFO', 'تعديل إعداد ربط X للمصادر', ip)));
  app.use(telegramSourceAdminRouter(db, (actor, ip) => audit(actor, 'SOURCE_TELEGRAM_SETTINGS_UPDATED', 'settings', SINGLETON_ID, 'INFO', 'تعديل إعداد بوت مصادر تيليجرام', ip)));
  app.use('/api/v1/editorial-ideas', editorialIdeaBankRouter(db, sync));
  app.use('/api/v1/stories', coverageFollowUpRouter(db, sync));
  app.use('/api/v1/shift-handovers', shiftHandoverRouter(db, () => changeBus.emit('rev', db.currentRev())));
  // Capability discovery is inert even when answers are disabled.
  app.get('/api/v1/workspace-assistant', requireAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, available: config.workspaceAssistantEnabled });
  });
  if (config.workspaceAssistantEnabled) app.use('/api/v1/workspace-assistant', assistantReadRouter(db, sync, config.workspaceAssistantClassifiedPreviewEnabled));
  if (config.workspaceAssistantEnabled && config.workspaceAssistantClassifiedPreviewEnabled) {
    app.use('/api/v1/workspace-assistant/archive-source', assistantArchiveSourceRouter(db));
  }

  app.get('/api/v1/air-offline/packet/:showId', requireAuth, (req: ApiRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try { res.json({ success: true, packet: prepareOfflinePacket(db, req.auth!, req.params.showId, APP_VERSION) }); }
    catch (error) {
      if (error instanceof OfflineAirError) throw new HttpError(error.status, error.message);
      throw error;
    }
  });
  app.get('/api/v1/air-offline/state/:showId', requireAuth, (req: ApiRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const packet = prepareOfflinePacket(db, req.auth!, req.params.showId, APP_VERSION);
      res.json({ success: true, dbId: db.dbId, userId: req.auth!.user.id, state: packet.confirmedState, show: packet.show });
    } catch (error) { if (error instanceof OfflineAirError) throw new HttpError(error.status, error.message); throw error; }
  });
  app.post('/api/v1/air-offline/sessions', requireAuth, (req, res) => {
    try {
      const record = importOfflineSession(db, req.auth!, req.body, req.ip);
      changeBus.emit('rev', db.currentRev());
      res.json({ success: true, record });
    }
    catch (error) { if (error instanceof OfflineAirError) throw new HttpError(error.status, error.message); throw error; }
  });
  app.get('/api/v1/air-offline/draft-target/:collection/:id', requireAuth, (req: ApiRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { userId, dbId } = req.query;
    if ((userId !== undefined || dbId !== undefined) && (userId !== req.auth!.user.id || dbId !== db.dbId)) {
      throw new HttpError(409, 'تغيّر الحساب أو قاعدة البيانات.', 'SYNC_SCOPE_MISMATCH');
    }
    try { res.json({ success: true, row: offlineDraftTarget(db, req.auth!, req.params.collection, req.params.id), dbId: db.dbId, userId: req.auth!.user.id }); }
    catch (error) { if (error instanceof OfflineAirError) throw new HttpError(error.status, error.message); throw error; }
  });
  app.post('/api/v1/air-offline/apply-draft', requireAuth, async (req, res) => {
    const result = await sync.runBusiness(req.auth!, { kind: 'offlineDraft', input: { body: req.body } }, req.ip);
    res.json({ success: true, result });
  });

  app.get('/api/v1/settings/work-impact', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.auth!.can('system.settings')) throw new HttpError(403, 'لا تملك صلاحية مراجعة أثر الإعدادات.');
    res.json(settingsWorkImpact(db, req.auth!));
  });

  app.get('/api/v1/work/department', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const data = readDepartmentWork(db, req.auth!);
    if (!data) throw new HttpError(403, 'متابعة القسم متاحة لرئيس القسم المعيّن');
    res.json({ success: true, data });
  });

  app.get('/api/v1/data/changes', requireAuth, (req, res) => {
    const since = Number(req.query.since);
    if (!Number.isInteger(since) || since < 0) throw new HttpError(400, 'since must be a non-negative integer');
    res.setHeader('Cache-Control', 'no-store');
    const access = typeof req.query.access === 'string' ? req.query.access : undefined;
    res.json({ success: true, dbId: db.dbId, ...sync.changes(req.auth!, since, access) });
  });

  app.post('/api/v1/data/sync', requireAuth, async (req, res) => {
    const ops = req.body?.ops;
    if (req.get('X-Madar-Upload-Owner') !== undefined || req.get('X-Madar-Upload-Database') !== undefined) {
      try { checkFieldUploadOwner(req, db.dbId); }
      catch (error) {
        if (error instanceof UploadError) throw new HttpError(error.status, error.message);
        throw error;
      }
    }
    if (!Array.isArray(ops) || ops.length === 0) throw new HttpError(400, 'الطلب لا يحمل أي عملية مزامنة (ops)', 'NO_OPS');
    if (ops.length > MAX_OPS_PER_REQUEST) throw new HttpError(413, 'عدد العمليات في الطلب الواحد كبير جداً');
    const syncScope = req.body?.syncScope;
    if (syncScope !== undefined && (syncScope?.userId !== req.auth!.user.id || syncScope?.dbId !== db.dbId)) {
      throw new HttpError(409, 'تغيّر الحساب أو قاعدة البيانات. تبقى تعديلاتك محفوظة على الجهاز.', 'SYNC_SCOPE_MISMATCH');
    }
    const offlineWorkspace = req.body?.offlineWorkspace;
    if (offlineWorkspace !== undefined) {
      if (offlineWorkspace?.userId !== req.auth!.user.id || offlineWorkspace?.dbId !== db.dbId) {
        throw new HttpError(409, 'تغيّر الحساب أو قاعدة البيانات. تبقى تعديلاتك محفوظة على الجهاز.', 'OFFLINE_WORKSPACE_CHANGED');
      }
      if (ops.some(op => op?.c !== 'personalTasks' && op?.c !== 'personalNotes')) {
        throw new HttpError(400, 'المجموعة غير متاحة للمزامنة من مساحة العمل الشخصية.');
      }
    }
    const finish = searchEnabled() ? searchSaveGate?.startWrite() : undefined;
    let responded = false;
    try {
      const results = await sync.applyFromRequest(req.auth!, ops as SyncOp[], req.ip);
      const compactResponse = compactTaskSync();
      const requestMarkers = sync.takeRequestMarkers(ops as SyncOp[]);
      const staged = compactResponse ? requestMarkers : undefined;
      if (staged) db.stageSyncResponseMetadata(staged);
      let markers: { rev: number; dbId: string };
      try {
        markers = compactResponse ? db.syncResponseMetadata() : { rev: db.currentRev(), dbId: db.dbId };
      } finally {
        if (staged) db.clearStagedSyncMetadata();
      }
      if (finish) {
        let released = false;
        let fallback: ReturnType<typeof setTimeout> | undefined;
        const release = () => {
          if (released) return;
          released = true;
          clearTimeout(fallback);
          res.off('finish', onFinish);
          res.off('close', release);
          finish();
        };
        const onFinish = () => {
          clearTimeout(fallback);
          fallback = setTimeout(release, 2);
          fallback.unref?.();
        };
        fallback = setTimeout(release, 6);
        fallback.unref?.();
        res.once('finish', onFinish);
        res.once('close', release);
        responded = true;
      }
      res.json({ success: true, ...markers, results });
    } finally {
      // Give the write response a turn to flush before waking a burst of
      // search handlers. Never rely on a slow client to release this lease.
      if (finish && !responded) setImmediate(finish);
    }
  });

  app.get('/api/v1/trash', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { collection: requestedCollection, section: requestedSection } = req.query;
    const collection = isTrashCollection(requestedCollection) ? requestedCollection : undefined;
    const section = isTrashScreen(requestedSection) ? requestedSection : undefined;
    if ((requestedCollection !== undefined && !collection) || (requestedSection !== undefined && !section) ||
      (collection && section && TRASH_SECTIONS[collection].screen !== section)) {
      throw new HttpError(400, 'قسم سلة المحذوفات غير صالح');
    }
    const after = decodeTrashCursor(req.query.cursor);
    if (after === undefined || after && (
      collection && after.collection !== collection || section && TRASH_SECTIONS[after.collection].screen !== section ||
      !collection && !section
    )) throw new HttpError(400, 'مؤشر سلة المحذوفات غير صالح');
    const filters = trashFiltersSchema.safeParse(req.query);
    if (!filters.success) throw new HttpError(400, 'فلاتر سلة المحذوفات غير صالحة');
    const data = readTrashPage(db, req.auth!, { collection, section }, after,
      readTrashRetention(db, config.retention.trashDays), filters.data);
    res.json({ success: true, data });
  });

  app.post(['/api/v1/trash/:collection/:id/restore', '/api/v1/trash/:collection/:id/purge'], requireAuth, async (req, res) => {
    const { collection, id } = req.params;
    if (!isTrashCollection(collection)) throw new HttpError(404, 'القسم غير موجود في سلة المحذوفات');
    if (typeof id !== 'string') throw new HttpError(400, 'معرّف السجل غير صالح');
    const baseV: unknown = req.body?.baseV;
    if (typeof baseV !== 'number' || !Number.isSafeInteger(baseV) || baseV < 1) throw new HttpError(400, 'نسخة السجل غير صالحة');
    const purge = /\/purge\/?$/i.test(req.path);
    if (purge && req.body?.confirmed !== true) throw new HttpError(400, 'أكد حذف السجل نهائيًا');
    const result = purge
      ? await sync.runBusiness(req.auth!, { kind: 'purgeTrash', input: { collection, id, baseV } }, req.ip)
      : await sync.restoreTrash(req.auth!, collection, id, baseV, req.ip);
    if (result.ok === false) {
      const status = { INVALID: 400, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409, SYNC_SESSION_CHANGED: 401 }[result.code];
      throw new HttpError(status, result.message, result.code);
    }
    res.json({ success: true });
  });

  app.get('/api/v1/admin/edit-locks', requirePermission('system.settings'), (req: ApiRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const data = db.listCollection('editLocks').flatMap(row => {
      if (!isLockActive(row.d)) return [];
      const target = editLockTarget(db, req.auth!, row.id);
      return target ? [{ id: row.id, version: row.v, ...target, userName: row.d.userName, expiresAt: row.d.expiresAt }] : [];
    });
    res.json({ success: true, data });
  });

  app.post('/api/v1/admin/edit-locks/revoke', requirePermission('system.settings'), async (req: ApiRequest, res) => {
    const { id, version } = req.body ?? {};
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!parseEditLockId(id) || !Number.isSafeInteger(version) || version < 1 || !reason || reason.length > 500) {
      throw new HttpError(400, 'حدد القفل ونسخته واكتب سببًا من 1 إلى 500 حرف');
    }
    await sync.runBusiness(req.auth!, { kind: 'revokeEditLock', input: { id, version, reason } }, req.ip);
    res.json({ success: true });
  });

  /** An unload releases only the exact lease still owned by the caller. */
  app.post('/api/v1/data/locks/release', requireAuth, async (req, res) => {
    const id = req.body?.id;
    if (typeof id !== 'string' || !parseEditLockId(id)) throw new HttpError(400, 'معرّف القفل غير صالح');
    const syncScope = req.body?.syncScope;
    if (syncScope !== undefined && (syncScope?.userId !== req.auth!.user.id || syncScope?.dbId !== db.dbId)) {
      throw new HttpError(409, 'تغيّر الحساب أو قاعدة البيانات.', 'SYNC_SCOPE_MISMATCH');
    }
    const released = await sync.runBusiness(req.auth!, { kind: 'releaseEditLock', input: { id } }, req.ip);
    res.json({ success: true, released });
  });

  /** Server-Sent Events: tells browsers a new revision exists so they pull changes immediately. */
  const streamsByUser = new Map<string, number>();
  app.get('/api/v1/data/stream', requireAuth, (req, res) => {
    const userId = req.auth!.user.id;
    const sessionId = req.auth!.sessionId;
    const count = streamsByUser.get(userId) ?? 0;
    if (count >= 2 * MAX_SESSIONS_PER_USER) {
      res.setHeader('Retry-After', '30');
      throw new HttpError(429, 'عدد اتصالات التحديث المباشر لهذا الحساب بلغ الحد المسموح', 'RATE_LIMITED');
    }
    streamsByUser.set(userId, count + 1);
    streams.add(res);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const write = (message: string) => {
      if (!res.destroyed && !res.writableEnded && !res.write(message)) res.destroy();
    };
    // An established stream emits revision notifications without writing to the database.
    db.maintenance.detachRequest();
    // Collection details are returned by the scoped changes endpoint, after a fresh authorization check.
    const revCoalescer = createRevCoalescer((rev) => write(`event: rev\ndata: ${rev}\n\n`));
    const onRev = (rev: number) => revCoalescer.push(rev);
    const onSessionRevoked = (payload: { userId?: string; sessionId?: string; exceptSessionId?: string }) => {
      if (payload.sessionId === sessionId || (payload.userId === userId && payload.exceptSessionId !== sessionId)) {
        write('event: session-ended\ndata: revoked\n\n');
        res.end();
      }
    };
    const heartbeat = setInterval(() => {
      const session = db.getSession(sessionId);
      const currentUser = db.getRow('users', userId)?.d as User | undefined;
      if (!session || Date.parse(session.expiresAt) <= Date.now() || !currentUser || currentUser.isActive === false || currentUser.deletedAt) {
        write('event: session-ended\ndata: expired\n\n');
        res.end();
        return;
      }
      write(': ping\n\n');
    }, 25_000);
    const cleanup = () => {
      if (!streams.delete(res)) return;
      const remaining = (streamsByUser.get(userId) ?? 1) - 1;
      if (remaining) streamsByUser.set(userId, remaining);
      else streamsByUser.delete(userId);
      revCoalescer.cancel();
      clearInterval(heartbeat);
      changeBus.off('rev', onRev);
      changeBus.off('session-revoked', onSessionRevoked);
    };
    changeBus.on('rev', onRev);
    changeBus.on('session-revoked', onSessionRevoked);
    res.once('close', cleanup);
    res.once('error', cleanup);
    write(`retry: 5000\nevent: rev\ndata: ${db.currentRev()}\n\n`);
  });

  // --- Revision history -----------------------------------------------------

  app.get('/api/v1/cards/:id/consolidate', requireAuth, requireModule('assignments'), (req, res) => {
    if (typeof req.params.id !== 'string') throw new HttpError(400, 'معرّف التكليف غير صالح');
    try {
      res.json({ success: true, data: cardMergeCandidates(db, req.auth!, req.params.id) });
    } catch (error) {
      if (error instanceof CardMergeError) throw new HttpError(error.status, error.message);
      throw error;
    }
  });

  app.post('/api/v1/cards/:id/consolidate', requireAuth, requireModule('assignments'), async (req, res) => {
    const { duplicateId, version, duplicateVersion, reason } = req.body || {};
    if (typeof req.params.id !== 'string' || typeof duplicateId !== 'string' || duplicateId.length > 128 ||
      !Number.isSafeInteger(version) || !Number.isSafeInteger(duplicateVersion) || typeof reason !== 'string' ||
      !reason.trim() || reason.length > 600) throw new HttpError(400, 'اختر التكليف المكرر واكتب سبب الدمج');
    await sync.runBusiness(req.auth!, { kind: 'consolidateCards', input: {
      id: req.params.id, choice: { duplicateId, version, duplicateVersion, reason: reason.trim() },
    } }, req.ip);
    res.json({ success: true });
  });

  app.get('/api/v1/workflow-templates/:id/publications', requireAuth, requireModule('assignments'), (req, res) => {
    const id = req.params.id;
    const current = typeof id === 'string' ? db.getRow('workflowTemplates', id) : null;
    const auth = req.auth!;
    if (!current || current.d.deletedAt || !mayManageTemplate(auth.user, current.d, auth.can)) throw new HttpError(404, 'القالب غير موجود');
    const versions = new Map<number, PublishedWorkflow>();
    for (const record of [current.d, ...db.listHistory('workflowTemplates', current.id).map(entry => entry.data)]) {
      const published = publishedWorkflow(record);
      if (published && !versions.has(published.version)) versions.set(published.version, published);
    }
    res.json({ success: true, data: [...versions.values()].sort((a, b) => b.version - a.version) });
  });

  app.get('/api/v1/history/:collection/:id', requirePermission('news.view'), requireModule('news'), (req: ApiRequest, res) => {
    denyAssignedOnlyScope(req.auth!);
    const collection = req.params.collection as CollectionName;
    if (collection === 'workflowTemplates' || !HISTORY_COLLECTIONS.has(collection)) throw new HttpError(404, 'لا يوجد سجل نسخ لهذا النوع');
    res.setHeader('Cache-Control', 'no-store');
    const record = db.getRow(collection, req.params.id)?.d;
    const history = db.listHistory(collection, req.params.id);
    const subject = record ?? history[0]?.data;
    if (subject && !canRead(req.auth!, collection, subject)) throw new HttpError(403, MODULE_UNAVAILABLE);
    res.json({ success: true, data: history });
  });

  app.get('/api/v1/episodes/:id/rundown-timing', requireAuth, requireModule('programmes'), (req: ApiRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: readEpisodeTimingReview(db, req.auth!, req.params.id) });
  });
  app.post('/api/v1/episodes/:id/rundown-timing', requireAuth, requireModule('programmes'), async (req: ApiRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const data = await sync.runBusiness(req.auth!, { kind: 'episodeTimingReview', input: { id: req.params.id, body: req.body } }, req.ip);
    res.json({ success: true, data });
  });

  app.post('/api/v1/episodes/:id/question-import/preview', requireAuth, requireModule('programmes'), async (req: ApiRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const data = await sync.runBusiness(req.auth!, { kind: 'episodeQuestionImportPreview', input: { id: req.params.id, body: req.body } }, req.ip);
    res.json({ success: true, data });
  });
  app.post('/api/v1/episodes/:id/question-import/apply', requireAuth, requireModule('programmes'), async (req: ApiRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const data = await sync.runBusiness(req.auth!, { kind: 'episodeQuestionImportApply', input: { id: req.params.id, body: req.body } }, req.ip);
    res.json({ success: true, data });
  });

  // --- Broadcast exports ----------------------------------------------------

  app.get(['/api/v1/episodes/:id/export/mos', '/api/v1/episodes/:id/mos'], requireAuth, (req: ApiRequest, res) => {
    const episode = db.getRow('episodes', req.params.id)?.d as Episode | undefined;
    if (!episode || episode.deletedAt) throw new HttpError(404, 'الحلقة غير موجودة');
    if (!canRead(req.auth!, 'episodes', episode)) throw new HttpError(403, 'لا تملك صلاحية قراءة الحلقة');
    const media = db.listCollection('media').map(row => row.d);
    const requests = db.listCollection('requests').map(row => row.d);
    const zone = db.getRow('settings', SINGLETON_ID)?.d?.defaultTimezone || config.timeZone;
    const state = db.getRow('onAir', episode.id)?.d;
    const session = state?.status === 'LIVE' ? { showId: episode.id, startedAt: state.startedAt } : undefined;
    for (const segment of episode.rundown || []) {
      const airAt = plannedMediaAirAt(episode.broadcastDate, episode.startTime, zone, segment.startTimeOffset);
      const blocker = firstMediaRightsBlocker(segmentMediaIds(segment, episode.id, media, requests), media, new Date(), airAt, session);
      if (blocker) throw new HttpError(409, `حقوق مواد الفقرة «${segment.title}» تمنع التصدير للبث: ${blocker}`);
    }
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="episode_${encodeURIComponent(episode.id)}_mos.xml"`);
    res.send(generateEpisodeMosXml(episode));
  });

  app.get('/api/v1/bulletins/:id/approval-scope', requireAuth, requireModule('bulletins'), (req: ApiRequest, res) => {
    const auth = req.auth!;
    const bulletin = db.getRow('bulletins', req.params.id);
    const actor = { id: auth.user.id, role: auth.user.role, canApprove: auth.can('bulletins.approve'), canEdit: auth.can('bulletins.edit') };
    if (!bulletin || bulletin.d.deletedAt || !canRead(auth, 'bulletins', bulletin.d) || !isApprover(bulletin.d, actor)) {
      throw new HttpError(403, 'لا تملك صلاحية اعتماد هذه النشرة');
    }
    const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
    const stories = db.listCollection('bulletinStories')
      .filter(row => row.d.bulletinId === bulletin.id && !row.d.deletedAt && canRead(auth, 'bulletinStories', row.d, lookup))
      .map(row => {
        const lock = lookup('editLocks', lockIdFor('bulletinStories', row.id));
        return { id: row.id, v: row.v, locked: isLockActive(lock) && lock.userId !== actor.id, approver: isApprover(bulletin.d, actor, row.d) };
      });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ dbId: db.dbId, userId: actor.id, bulletinV: bulletin.v, stories });
  });

  app.get('/api/v1/bulletins/:id/stories/:storyId/ograf-export', requireAuth, requireModule('bulletins'), requirePermission('media.view'), (req: ApiRequest, res) => {
    const auth = req.auth!;
    if (!['bulletins.edit', 'bulletins.approve', 'bulletins.manage', 'onair.control'].some(permission => auth.can(permission))) {
      throw new HttpError(403, 'تنزيل الحزمة متاح لفريق النشرة والكنترول المصرح له');
    }
    const access = bulletinStoryVersionAccess(db, auth, req.params.id, req.params.storyId);
    if (!access) throw new HttpError(404, 'قصة النشرة غير متاحة');
    const bulletin = db.getRow('bulletins', req.params.id)!.d;
    const story = access.current.d as BulletinStory;
    const version = typeof req.query.version === 'string' && /^[1-9]\d{0,15}$/.test(req.query.version) ? Number(req.query.version) : 0;
    const approvalError = approvedOgrafExportError(story, bulletin, access.current.v, version);
    if (approvalError) throw new HttpError(409, approvalError);
    const clip = db.getRow('media', story.clipMediaId!)?.d;
    const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
    if (!clip || clip.deletedAt || clip.trashedAt || clip.privateMessageMedia || !canRead(auth, 'media', clip, lookup)) {
      throw new HttpError(404, 'فيديو الحزمة غير متاح');
    }
    const blocker = (!story.mediaReview ? 'يلزم اعتماد ملف الفيديو نفسه قبل تنزيل الحزمة' : null) ||
      bulletinMediaReviewIssue(story.mediaReview, story.clipMediaId, clip) ||
      firstMediaRightsBlocker([story.clipMediaId!], [clip], new Date(), plannedMediaAirAt(bulletin.date, bulletin.startTime, db.listCollection('settings')[0]?.d?.defaultTimezone));
    if (blocker) throw new HttpError(409, blocker);
    const uploadId = bulletinClipUploadId(clip);
    const record = downloadableMediaUpload(db, auth, uploadId);
    const mimeType = ografVideoMime(record?.mimeType);
    if (!record || !mimeType ||
        !Number.isSafeInteger(record.sizeBytes) || record.sizeBytes < 1 || record.sizeBytes > ografMaxVideoBytes) {
      throw new HttpError(409, 'تنزيل الحزمة يدعم ملف MP4 أو WebM مثبتًا في المكتبة حتى 100 ميغابايت');
    }
    res.setHeader('Cache-Control', 'private, no-store');
    const data: OgrafExportTicket = { revision: access.current.v, cue: story.ografCue!, sizeBytes: record.sizeBytes, mimeType,
      mediaPath: '/api/v1/media/files/' + uploadId, approvedAt: story.approvedAt!, approvedByName: story.approvedByName };
    res.json({ data });
  });

  app.get('/api/v1/bulletins/:id/stories/:storyId/history', requireAuth, requireModule('bulletins'), (req: ApiRequest, res) => {
    const access = bulletinStoryVersionAccess(db, req.auth!, req.params.id, req.params.storyId);
    if (!access) throw new HttpError(404, 'قصة النشرة غير متاحة');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: { ...access, versions: db.listHistory('bulletinStories', access.current.id) } });
  });

  app.post('/api/v1/bulletins/:id/stories/:storyId/history/restore', requireAuth, requireModule('bulletins'), async (req: ApiRequest, res) => {
    const { baseV, version } = req.body ?? {};
    if (!Number.isSafeInteger(baseV) || !Number.isSafeInteger(version) || baseV < 1 || version < 1) throw new HttpError(400, 'اختر نسخة صالحة للاستعادة');
    const data = await sync.runBusiness(req.auth!, { kind: 'restoreBulletinDraft', input: {
      bulletinId: req.params.id, storyId: req.params.storyId, baseV, version,
    } }, req.ip);
    res.json({ success: true, data });
  });

  app.post('/api/v1/bulletins/:id/stories/:storyId/media-review', requireAuth, requireModule('bulletins'), async (req: ApiRequest, res) => {
    const data = await sync.runBusiness(req.auth!, { kind: 'bulletinMediaReview', input: {
      bulletinId: req.params.id, storyId: req.params.storyId, body: req.body,
    } }, req.ip);
    res.json({ success: true, data });
  });

  app.post('/api/v1/onair/:id/prompter-correction', requireAuth, (req: ApiRequest, res) => {
    const result = reportPrompterCorrection(db, req.auth!, String(req.params.id), req.body?.segmentId, req.body?.revision);
    if ('status' in result) return res.status(result.status).json({ error: result.message });
    res.json({ success: true, id: result.id });
  });

  app.post('/api/v1/onair/:id/correction-requests', requireAuth, async (req: ApiRequest, res) => {
    const result = await sync.runBusiness(req.auth!, { kind: 'broadcastCorrection', input: { showId: req.params.id, input: req.body || {} } }, req.ip);
    if (result.error) throw new HttpError(result.status, result.error);
    res.status(result.status).json({ success: true, data: result.data });
  });

  app.get('/api/v1/bulletins/:id/mos', requireAuth, (req: ApiRequest, res) => {
    const bulletin = db.getRow('bulletins', req.params.id)?.d as Bulletin | undefined;
    if (!bulletin || bulletin.deletedAt) throw new HttpError(404, 'النشرة غير موجودة');
    if (!canRead(req.auth!, 'bulletins', bulletin)) throw new HttpError(403, 'لا تملك صلاحية قراءة النشرة');
    const stories = db.listCollection('bulletinStories').map((r) => r.d).filter((s: any) => s?.bulletinId === bulletin.id && !s.deletedAt);
    const media = db.listCollection('media').map((r) => r.d);
    const zone = db.getRow('settings', SINGLETON_ID)?.d?.defaultTimezone || config.timeZone;
    const now = new Date();
    const forAir = req.query.mode === 'air';
    if (forAir && !stories.some((story: BulletinStory) => !story.killed && !story.floated)) throw new HttpError(409, 'لا توجد فقرات للبث');
    const news = forAir ? db.listCollection('news').map(row => row.d) : [];
    const state = db.getRow('onAir', bulletin.id)?.d;
    const session = state?.status === 'LIVE' ? { showId: bulletin.id, startedAt: state.startedAt } : undefined;
    const blocker = evaluateBulletinReadiness(bulletin, stories, news, media, now, zone, session)
      .find(issue => issue.severity === 'blocker' && (forAir || issue.code === 'MEDIA_RIGHTS'));
    if (blocker) throw new HttpError(409, `النشرة غير جاهزة للتصدير للبث: ${blocker.message}`);
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="bulletin_${encodeURIComponent(bulletin.id)}_mos.xml"`);
    res.send(generateBulletinMosXml(bulletin, stories as BulletinStory[], media));
  });

  // --- News archive (settled news outside the synced working set) ------------

  app.get('/api/v1/reports/news', requirePermission('news.view'), requireModule('reports'), (req, res) => {
    const auth = req.auth!;
    denyAssignedOnlyScope(auth);
    if (!moduleAllowed(auth, 'news')) throw new HttpError(403, MODULE_UNAVAILABLE);
    if (!canOpenScreen('reports', findUserRole(auth.user, auth.roles), auth.can, auth.user.role === 'SUPER_ADMIN')) {
      throw new HttpError(403, 'لا تملك صلاحية عرض التقارير');
    }
    const { since, until, station = 'ALL', category = 'ALL' } = req.query;
    if (typeof station !== 'string' || station.length > 210 || typeof category !== 'string' || category.length > 200
        || (since !== undefined && (typeof since !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(since) || !Number.isFinite(Date.parse(since))))) {
      throw new HttpError(400, 'فلاتر التقرير غير صالحة');
    }
    res.setHeader('Cache-Control', 'no-store');
    if (until !== undefined && (typeof until !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(until)
      || !Number.isFinite(Date.parse(until)) || (typeof since === 'string' && until <= since))) {
      throw new HttpError(400, 'نهاية فترة التقرير غير صالحة');
    }
    const filters = { since: typeof since === 'string' ? since : undefined, until: typeof until === 'string' ? until : undefined, station, category };
    if (req.query.records !== undefined) {
      const status = req.query.records;
      const page = Number(req.query.page ?? 1);
      if (typeof status !== 'string' || !['ALL', 'PUBLISHED', 'APPROVED', 'UNDER_REVIEW', 'DRAFT'].includes(status) || !Number.isSafeInteger(page) || page < 1 || page > 1000) throw new HttpError(400, 'طلب سجلات التقرير غير صالح');
      return res.json({ data: listNewsReportRecords(db, auth, filters, status, page) });
    }
    res.json({ data: summarizeNewsReport(db, auth, filters) });
  });

  app.use('/api/v1/archive/news', newsArchiveRouter(db, config.newsActiveDays, (user, id, title, ip) => {
    audit(user, 'NEWS_REACTIVATE', 'NEWS', id, 'INFO', `إعادة خبر من الأرشيف إلى غرفة الأخبار: ${title}`, ip);
    changeBus.emit('rev', db.currentRev());
  }, (status, message) => new HttpError(status, message)));

  // --- Agency wire feeds -----------------------------------------------------

  app.get('/api/v1/wires/status', requirePermission('news.view'), requireModule('news'), (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: { pollMinutes: config.wires.pollMinutes, retentionDays: config.wires.retentionDays, feeds: getFeedStatus(db) } });
  });

  const wireRefreshLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 6,
    key: (req) => req.auth?.user.id || req.ip || 'unknown',
    message: 'تم تحديث المصادر قبل قليل، حاول بعد دقيقة',
  });

  app.post(
    '/api/v1/wires/refresh',
    requirePermission('news.create'),
    requireModule('news'),
    wireRefreshLimiter,
    wrap(async (_req, res) => {
      const feeds = await pollWires(db, config.wires);
      res.json({ success: true, data: { feeds } });
    })
  );

  app.post(
    '/api/v1/wires/test',
    requirePermission('system.settings'),
    wireRefreshLimiter,
    wrap(async (req, res) => {
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!url) throw new HttpError(400, 'رابط الخلاصة مطلوب');
      try {
        const mode = req.body?.mode ?? 'feed';
        if (!['feed', 'web', 'x', 'telegram', 'reliefweb'].includes(mode)) throw new Error('هذا المصدر للرصد اليدوي فقط');
        const webWatchMode = req.body?.webWatchMode;
        if (webWatchMode !== undefined && webWatchMode !== 'links' && webWatchMode !== 'page') throw new Error('نمط متابعة الويب غير صالح');
        const reliefWebAppName = typeof req.body?.reliefWebAppName === 'string' ? req.body.reliefWebAppName.trim() : undefined;
        const feed = await readMonitoredSource(url, mode, config.wires.allowPrivateHosts, db, webWatchMode, reliefWebAppName);
        const sample = feed.items.slice(0, 3);
        res.json({ success: true, data: { title: feed.title, itemCount: feed.items.length,
          sample: sample.map(item => item.title),
          sampleText: sample.map(item => item.summary.length > 320 ? item.summary.slice(0, 319) + '…' : item.summary),
        } });
      } catch (err: any) {
        const message = err?.name === 'TimeoutError' ? 'انتهت مهلة الاتصال بمصدر الخلاصة' : String(err?.message || err);
        throw new HttpError(422, message, 'FEED_INVALID');
      }
    })
  );

  // --- Notification delivery (Web Push + e-mail) ------------------------------

  const notifyTestLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 5,
    key: (req) => req.auth?.user.id || req.ip || 'unknown',
    message: 'أُرسل تنبيه تجريبي قبل قليل، حاول بعد دقيقة',
  });

  app.get('/api/v1/notifications/delivery', requireAuth, (req, res) => {
    const devices = db.listPushSubscriptions(req.auth!.user.id).map((s) => ({ endpoint: s.endpoint, userAgent: s.userAgent, createdAt: s.createdAt }));
    res.json({
      success: true,
      data: {
        email: mailEnabled(config),
        emailAddress: req.auth!.user.email,
        push: config.deliverySeconds > 0,
        publicKey: vapidKeys(db, config).publicKey,
        devices,
      },
    });
  });

  app.post('/api/v1/notifications/:id/acknowledge', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.body != null && (typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length)) {
      throw new HttpError(400, 'طلب إقرار غير صالح');
    }
    const result = typeof req.params.id === 'string' ? acknowledgeAssignmentNotice(db, req.auth!, req.params.id) : null;
    if (!result) throw new HttpError(404, 'إشعار التكليف غير متاح');
    if (result.changed) changeBus.emit('rev', db.currentRev());
    res.json({ success: true, data: result.receipt });
  });

  app.post('/api/v1/notifications/push/subscribe', requireAuth, (req, res) => {
    const sub = req.body?.subscription;
    const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : '';
    const p256dh = sub?.keys?.p256dh;
    const authKey = sub?.keys?.auth;
    if (!allowedPushEndpoint(endpoint) || typeof p256dh !== 'string' || typeof authKey !== 'string' || p256dh.length > 200 || authKey.length > 100) {
      throw new HttpError(400, 'اشتراك التنبيهات غير صالح');
    }
    if (db.listPushSubscriptions(req.auth!.user.id).length >= 10) throw new HttpError(400, 'سجّلت عشرة أجهزة؛ احذف جهازاً قديماً أولاً');
    db.savePushSubscription(req.auth!.user.id, { endpoint, p256dh, auth: authKey }, req.get('user-agent'));
    res.json({ success: true });
  });

  app.post('/api/v1/notifications/push/unsubscribe', requireAuth, (req, res) => {
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
    db.deletePushSubscription(endpoint, req.auth!.user.id);
    res.json({ success: true });
  });

  app.post(
    '/api/v1/notifications/test-device',
    requireAuth,
    notifyTestLimiter,
    wrap(async (req, res) => {
      const endpoint = req.body?.endpoint;
      if (typeof endpoint !== 'string' || !allowedPushEndpoint(endpoint)) throw new HttpError(400, 'اشتراك التنبيهات غير صالح');
      const userId = req.auth!.user.id;
      const trial = typeof req.body?.trial === 'string' && /^trial-[a-z0-9-]{5,50}$/.test(req.body.trial) ? req.body.trial : '';
      const result = await sendPush(db, config, userId, {
        title: 'تنبيه تجريبي من مدار',
        body: 'وصل التنبيه التجريبي إلى هذا الجهاز.',
        url: trial ? '/?open=%2Falerts&deviceTest=' + trial : '/',
        tag: trial ? 'madar-device-test-' + trial : 'madar-device-test',
      }, { endpoint, expiresAt: Date.now() + 60_000 });
      if (result === null) throw new HttpError(404, 'هذا الجهاز غير مسجّل لحسابك', 'PUSH_DEVICE_NOT_FOUND');
      res.json({ ok: true, accepted: result > 0 });
    }),
  );

  app.post(
    '/api/v1/notifications/test',
    requireAuth,
    notifyTestLimiter,
    wrap(async (req, res) => {
      const user = req.auth!.user;
      const channel = req.body?.channel === 'email' ? 'email' : 'push';
      if (channel === 'push') {
        const sent = await sendPush(db, config, user.id, { title: 'تنبيه تجريبي من مدار', body: 'وصلت التنبيهات إلى هذا الجهاز بنجاح.', url: '/', tag: 'test' });
        if (!sent) throw new HttpError(422, 'لم يصل التنبيه: لا يوجد جهاز مسجّل أو رفضه متصفحك', 'PUSH_FAILED');
        res.json({ success: true, data: { sent } });
        return;
      }
      if (!mailEnabled(config)) throw new HttpError(422, 'البريد غير مهيأ على الخادم (SMTP_HOST)', 'MAIL_DISABLED');
      try {
        await sendEmail(config, user.email, notificationEmail({ title: 'رسالة تجريبية', message: 'وصل بريد التنبيهات إليك بنجاح.', category: 'system' }, config));
      } catch (err: any) {
        throw new HttpError(502, `تعذر إرسال البريد: ${String(err?.message || err).slice(0, 200)}`, 'MAIL_FAILED');
      }
      res.json({ success: true, data: { sent: 1 } });
    })
  );

  const aiService = (hold = false) => {
    try { return effectiveAiServiceConfig(db, config, hold); }
    catch { throw new HttpError(503, 'تعذّر قراءة إعدادات خدمة المساعد.', 'AI_SERVICE_SETTINGS_UNAVAILABLE'); }
  };
  const aiConfig = () => aiService().config;
  app.use(aiServicePreferencesRouter(db, config));
  const providerCatalog = aiProviderCatalogRouter(db, config, aiConfig);
  app.use('/api/v1/admin/ai/providers', (req, res, next) => {
    if (aiConfig().aiProviderCatalogEnabled) return providerCatalog(req, res, next);
    next();
  });
  for (const provider of AI_HOSTED_PROVIDERS) {
    app.use(providerConnectionCheckRouter(db, config, provider, aiConfig));
    app.use(providerModelDirectoryRouter(db, config, provider, aiConfig));
  }
  app.use(openRouterCreditsRouter(db, config, aiConfig));
  const personalUsage = aiPersonalUsageRouter(db);
  app.use('/api/v1/ai/usage', (req, res, next) => {
    if (aiConfig().aiPersonalUsageSummaryEnabled) return personalUsage(req, res, next);
    next();
  });
  app.use(AI_USAGE_REPORT_ENDPOINT, aiAdminUsageRouter(db, () => aiConfig().aiAdminUsageReportEnabled, sync));

  // --- AI co-pilot ----------------------------------------------------------

  const aiRole = (auth: NonNullable<Request['auth']>) => findUserRole(auth.user, auth.roles)?.roleCode ?? auth.user.role;
  const mayUseCopilot = (auth: NonNullable<Request['auth']>, mode: CopilotMode, workspace?: CopilotWorkspace) =>
    (!workspace || canOpenScreen(workspace === 'newsroom' ? 'news-preparation' : 'programmes-preparation',
      findUserRole(auth.user, auth.roles), auth.can, auth.user.role === 'SUPER_ADMIN')) &&
    canUseCopilot(mode, permission => auth.can(permission) &&
      (workspace !== 'newsroom' || permission.startsWith('news.')) &&
      (workspace !== 'programmes' || permission.startsWith('episodes.')) &&
      (permission !== 'cards.work' || moduleAllowed(auth, 'assignments')) &&
      (!permission.startsWith('news.') || moduleAllowed(auth, 'editorialAi')) &&
      (!permission.startsWith('episodes.') || moduleAllowed(auth, 'programmeAi')));
  const defaultCopilotWorkspace = (auth: NonNullable<Request['auth']>, mode: CopilotMode): CopilotWorkspace =>
    mayUseCopilot(auth, mode, 'programmes') && !mayUseCopilot(auth, mode, 'newsroom') ? 'programmes' : 'newsroom';
  app.use('/api/v1/ai/document', aiFieldDocumentRouter(db, config, aiLimiter,
    (actor, workspace) => !!actor.moduleAllowsNewWork?.(workspace === 'programmes' ? 'programmeAi' : 'editorialAi', actor.user.stationId)
      && COPILOT_MODES.some(mode => mayUseCopilot(actor, mode, workspace)),
    aiRole));
  const featureRoute = (active: ReturnType<typeof aiService>, workspace: CopilotWorkspace, mode: CopilotMode): AiServiceTextRoute | null | undefined =>
    (active.featureRoutes[workspace] as AiServiceFeatureStatus | undefined)?.[mode];
  app.use(googleAiRouter(
    db, config,
    (actor, workspace) => COPILOT_MODES.some(mode => mayUseCopilot(actor, mode, workspace)),
    (actor, ip) => audit(actor, 'AI_GOOGLE_SETTINGS_UPDATED', 'settings', SINGLETON_ID, 'INFO', 'تعديل إعداد ربط Gemini عبر Google', ip),
  ));
  const accessChanged = () =>
    new HttpError(403, 'تغيّرت صلاحية استخدام المساعد التحريري أثناء الطلب.', 'AI_ACCESS_CHANGED');
  const aiPolicyChanged = () =>
    new HttpError(409, 'تغيّرت إعدادات خدمة المساعد. أعد تحميلها قبل الإرسال.', 'AI_SERVICE_SETTINGS_CHANGED');
  const quotaNoticeStation = (auth: NonNullable<Request['auth']>, config: AppConfig) => {
    const stationId = auth.user.stationId;
    if (stationId && config.aiUsage.scopedRequestLimits.station &&
        stationsOf(db.getRow('settings', SINGLETON_ID)?.d).some(station => station.id === stationId)) return stationId;
  };
  app.get('/api/v1/ai/status', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const requestedWorkspace = req.query.workspace;
    const workspace = requestedWorkspace === 'newsroom' || requestedWorkspace === 'programmes' ? requestedWorkspace : undefined;
    if (requestedWorkspace !== undefined && !workspace) throw new HttpError(400, 'مساحة استخدام المساعد غير معروفة');
    const active = aiService();
    const config = active.config;
    const isReady = (id: AiProvider, scope: CopilotWorkspace) => getCopilotVaultPin(db, id, config.aiCopilotVaultProfiles[id], scope);
    const readyVaultProviders = AI_PROVIDERS.filter(id => workspace ? isReady(id, workspace) : isReady(id, 'newsroom') || isReady(id, 'programmes'));
    const managedVaultProviders=AI_PROVIDERS.filter(id=>hasAiVaultSelection(db,id,'copilot'));
    const auth = req.auth!;
    const station = COPILOT_MODES.some(mode => mayUseCopilot(auth, mode)) ? quotaNoticeStation(auth, config) : undefined;
    const status = getAiStatus(config, readyVaultProviders,managedVaultProviders);
    const google = config.aiProviderEnabled.gemini && COPILOT_MODES.some(mode => mayUseCopilot(auth, mode, workspace))
      ? googleAiGrant(db, config, auth.user.id) : null;
    const featureProviders: AiServiceFeatureStatus = {};
    for (const mode of COPILOT_MODES) {
      if (!mayUseCopilot(auth, mode, workspace)) continue;
      const scope = workspace ?? defaultCopilotWorkspace(auth, mode);
      const route = featureRoute(active, scope, mode);
      if (route === undefined) continue;
      const available = route && active.generationEnabled && config.aiProviderEnabled[route.provider] && aiAdapterHasDestination(config, route.provider) &&
        (isReady(route.provider, scope) || (!managedVaultProviders.includes(route.provider) &&
          !config.aiCopilotVaultProfiles[route.provider] && hasAiEnvironmentConnection(config, route.provider)));
      featureProviders[mode] = available ? route : null;
    }
    const providers = !active.generationEnabled ? [] : google ? [...status.providers, { id: 'google-account', model: google.saved.model }] : status.providers;
    const availableModels = [
      ...providers.map(item => ({ provider: item.id === 'google-account' ? 'gemini' : item.id, model: item.model })),
      ...Object.values(featureProviders).filter(route => route !== null),
    ];
    const now = Date.now();
    const trustedBound = config.aiUsageTextTariffs.some(tariff => {
      const bound = aiAttemptCostCeiling(tariff, now);
      return bound && availableModels.some(model => model?.provider === tariff.provider && model.model === tariff.modelId) &&
        !isAiCostCeilingBlocked(db, bound);
    });
    const aiBudget = createAiBudget(db, config.aiUsage, trustedBound);
    res.json({ success: true, ...status, ...(!active.generationEnabled && { defaultProvider: null }), configured: providers.length > 0, providers,
      ...(Object.keys(featureProviders).length > 0 && { featureProviders, featurePolicyRevision: active.revision }),
      budget: aiBudget.status(auth.user.id, aiRole(auth), now, station) });
  });

  app.get('/api/v1/ai/request-key', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const auth = req.auth!;
    if (!COPILOT_MODES.some(mode => mayUseCopilot(auth, mode) ||
        mayUseCopilot(auth, mode, 'newsroom') || mayUseCopilot(auth, mode, 'programmes'))) {
      throw new HttpError(403, 'لا تملك صلاحية استخدام المساعد التحريري.', 'AI_ACCESS_CHANGED');
    }
    res.json({ success: true, data: { key: Date.now() + '.' + randomUUID() } });
  });

  const copilotClaimContextSchema = z.strictObject({
    claims: z.array(z.string().trim().min(1).max(400)).min(1).max(12),
    sources: z.array(z.strictObject({
      wireId: z.string().trim().min(1).max(120),
      source: z.string().trim().min(1).max(120),
      excerpts: z.array(z.string().trim().min(1).max(400)).min(1).max(8),
    })).min(1).max(8),
  });
  const RETRYABLE_COPILOT_FAILURES = new Set(['rate-limited', 'provider-failure', 'upstream-timeout', 'delivery-unknown']);

  async function executeCopilotRequest(req: ApiRequest, res: Response) {
    const mode = req.body?.mode as CopilotMode;
    const workspace = req.body?.workspace;
    if (workspace !== undefined && workspace !== 'newsroom' && workspace !== 'programmes') {
      throw new HttpError(400, 'مساحة استخدام المساعد غير معروفة');
    }
    const auth = req.auth!;
    if (!mayUseCopilot(auth, mode, workspace)) {
      throw new HttpError(403, 'لا تملك صلاحية استخدام المساعد التحريري');
    }
    if (!COPILOT_MODES.includes(mode)) throw new HttpError(400, 'وضع غير مدعوم');
    const useGoogle = req.body?.provider === 'google-account';
    const provider = (useGoogle ? 'gemini' : req.body?.provider) as AiProvider | undefined;
    if (provider !== undefined && !AI_PROVIDERS.includes(provider)) throw new HttpError(400, 'خدمة ذكاء اصطناعي غير معروفة');
    if (req.body?.model !== undefined) throw new HttpError(400, 'يُحدَّد نموذج الذكاء الاصطناعي في إعدادات الخادم');
    if (req.body?.profileId !== undefined || req.body?.credentialProfileId !== undefined || req.body?.apiKey !== undefined ||
        req.body?.endpoint !== undefined || req.body?.baseUrl !== undefined || req.body?.headers !== undefined) {
      throw new HttpError(400, 'يُحدَّد مرجع الاتصال في إعدادات الخادم.', 'AI_CREDENTIAL_SERVER_SELECTED');
    }
    if (req.body?.sensitive === true) throw new HttpError(400, 'المادة مصنّفة حساسة ولا يمكن إرسالها إلى المزوّد', 'AI_SENSITIVE_CONTENT');
    const evidence = req.body?.publishedEvidence === undefined ? undefined
      : publishedStudioEvidenceSelection.safeParse(req.body.publishedEvidence);
    if (evidence && (!evidence.success || !workspace || !['IDEAS', 'QUESTIONS', 'GUESTS'].includes(mode))) {
      throw new HttpError(400, 'اختر أخبارًا منشورة ووافق على إرسال مقتطفاتها من مساحة الإعداد.', 'AI_PUBLISHED_EVIDENCE_INVALID');
    }
    const formatCodeRaw = req.body?.formatCode;
    const formatCode = formatCodeRaw === undefined ? undefined
      : ['VO', 'SOT', 'VOSOT', 'PKG'].includes(String(formatCodeRaw)) ? (formatCodeRaw as 'VO' | 'SOT' | 'VOSOT' | 'PKG') : null;
    if (formatCode === null) throw new HttpError(400, 'صيغة القالب غير صالحة.');
    const targetSecondsRaw = req.body?.targetSeconds;
    const targetSeconds = targetSecondsRaw === undefined ? undefined
      : Number.isInteger(Number(targetSecondsRaw)) && Number(targetSecondsRaw) >= 10 && Number(targetSecondsRaw) <= 300
        ? Number(targetSecondsRaw) : null;
    if (targetSeconds === null) throw new HttpError(400, 'المدة المستهدفة غير صالحة.');
    const diacriticsRaw = req.body?.diacritics;
    if (diacriticsRaw !== undefined && (diacriticsRaw !== 'full' || mode !== 'PROMPTER_POLISH')) throw new HttpError(400, 'مستوى التشكيل غير صالح.');
    const parsedClaimContext = req.body?.claimContext === undefined ? undefined
      : copilotClaimContextSchema.safeParse(req.body.claimContext);
    if (parsedClaimContext && !parsedClaimContext.success) {
      throw new HttpError(400, 'بيانات مقارنة الادعاءات غير صالحة.');
    }
    const evidenceRefs = evidence?.success ? evidence.data.references : undefined;
    const requestKey = req.get('Idempotency-Key');
    if (requestKey !== undefined && !isCopilotRequestKey(requestKey)) {
      throw new HttpError(400, 'معرّف طلب المساعد غير صالح.', 'AI_REQUEST_KEY_INVALID');
    }
    const text = (value: unknown) => typeof value === 'string' ? value : undefined;
    let dispatchedProvider: AiProvider | undefined;
    try {
      const active = aiService();
      const config = active.config;
      if (req.body?.featurePolicyRevision !== undefined && req.body.featurePolicyRevision !== active.revision) {
        throw aiPolicyChanged();
      }
      if (!active.generationEnabled) throw new HttpError(503, 'أوقف مسؤول النظام التوليد من إعدادات الخدمة.', 'AI_SERVICE_DISABLED');
      const scope = workspace ?? defaultCopilotWorkspace(auth, mode);
      const route = featureRoute(active, scope, mode);
      if (route === null) throw new HttpError(503, 'أوقف مسؤول النظام التوليد لهذه الوظيفة.', 'AI_FEATURE_DISABLED');
      if (route && (useGoogle || (provider !== undefined && provider !== route.provider))) {
        throw new HttpError(409, 'تغيّر المزوّد المسموح لهذه الوظيفة. أعد تحميل إعدادات المساعد.', 'AI_FEATURE_ROUTE_CONFLICT');
      }
      const ready = AI_PROVIDERS.filter(id => getCopilotVaultPin(db, id, config.aiCopilotVaultProfiles[id], scope));
      const managed = AI_PROVIDERS.filter(id => hasAiVaultSelection(db, id, 'copilot'));
      const selected = route?.provider ?? provider ?? config.defaultAiProvider ?? getAiStatus(config, ready, managed).defaultProvider ?? undefined;
      dispatchedProvider = selected;
      if (selected && !config.aiProviderEnabled[selected]) {
        throw new HttpError(503, 'أوقف مسؤول النظام استخدام هذا المزوّد.', 'AI_PROVIDER_DISABLED');
      }
      const googleGrant = useGoogle ? googleAiGrant(db, config, auth.user.id) : null;
      if (useGoogle && !googleGrant) throw new HttpError(409, 'أعد ربط حساب Google من مركز المساعد.', 'AI_GOOGLE_RECONNECT');
      const profileId = !useGoogle && selected && config.aiCopilotVaultProfiles[selected];
      const pin = !useGoogle && selected ? getCopilotVaultPin(db, selected, profileId, scope) : undefined;
      const managedSelection = !useGoogle && selected ? hasAiVaultSelection(db, selected, 'copilot') : false;
      const credentialUnavailable = () =>
        new HttpError(503, 'تعذّر التحقق من مرجع اتصال المزوّد المحدّد على الخادم.', 'AI_CREDENTIAL_UNAVAILABLE');
      const credentialChanged = () =>
        new HttpError(409, 'تغيّر مرجع اتصال المزوّد أثناء الطلب. أعد المحاولة.', 'AI_CREDENTIAL_CHANGED');
      if ((profileId || pin || managedSelection) && !pin) throw credentialUnavailable();
      if (!selected || !aiAdapterHasDestination(config, selected) ||
        (!useGoogle && !pin && !managedSelection && !hasAiEnvironmentConnection(config, selected))) throw new Error('AI_NOT_CONFIGURED');
      const matchesGoogle = (hold = false) => {
        if (!googleGrant) return true;
        const current = googleAiGrant(db, config, auth.user.id, hold);
        return current?.linked.id === googleGrant.linked.id && current.saved.revision === googleGrant.saved.revision;
      };
      const actor = { userId: auth.user.id, sessionId: auth.sessionId };
      const resolveCurrentActor = (holdSession = false) => {
        const session = db.getSession(actor.sessionId, holdSession);
        if (session?.userId !== actor.userId || !(Date.parse(session.expiresAt) > Date.now())) return;
        const current = currentBusinessActor(db, actor);
        if (current && current.user.stationId === auth.user.stationId &&
          current.user.departmentId === auth.user.departmentId && mayUseCopilot(current, mode, workspace) &&
          (workspace || defaultCopilotWorkspace(current, mode) === scope)) {
          return current;
        }
      };
      const resolveCurrentRole = (hold = false) => {
        const current = resolveCurrentActor(hold);
        return current && aiRole(current);
      };
      const evidenceChanged = () => new HttpError(409, 'تغيّرت المقتطفات المنشورة أو صلاحية قراءتها. أعد اختيارها ومراجعتها.', 'AI_PUBLISHED_EVIDENCE_CHANGED');
      const { publishedEvidence, editorialGuidance, stationPolicy } = db.transaction(() => {
        const current = resolveCurrentActor();
        if (!current) throw accessChanged();
        const resolvedEvidence = evidenceRefs ? resolvePublishedStudioEvidence(db, current, evidenceRefs) : undefined;
        if (evidenceRefs && !resolvedEvidence) throw evidenceChanged();
        const guidanceDomain = scope === 'programmes' ? 'programmes' : 'news';
        const guidance = buildEditorialStyleGuidance(db, current, guidanceDomain);
        return { publishedEvidence: resolvedEvidence, editorialGuidance: guidance.combined || undefined, stationPolicy: guidance.policy };
      });
      const evidenceCurrent = (current: NonNullable<Request['auth']>) => !evidenceRefs ||
        JSON.stringify(resolvePublishedStudioEvidence(db, current, evidenceRefs)) === JSON.stringify(publishedEvidence);
      let reservedRole: string | undefined;
      const policyCurrent = (hold = false) => aiService(hold).revision === active.revision &&
        (!stationPolicy || activeStationPolicy(db, stationPolicy.stationId, stationPolicy.domain, hold).revision === stationPolicy.revision);
      const requireCurrentAccess = () => {
        if (!policyCurrent()) throw aiPolicyChanged();
        let role: string | undefined;
        try { role = db.transaction(() => resolveCurrentRole()); }
        catch {
          throw new HttpError(503, 'تعذّر التحقق من صلاحية استخدام المساعد التحريري.', 'AI_ACCESS_UNVERIFIED');
        }
        if (role === undefined || role !== reservedRole) throw accessChanged();
      };
      const costUnverified = () => new HttpError(503, 'تعذّر تحديد تكلفة محاولة المساعد وفق سياسة النظام.', 'AI_COST_UNVERIFIED');

      const attemptProvider = async (
        targetProvider: AiProvider,
        targetModelId: string,
        targetPin: ReturnType<typeof getCopilotVaultPin>,
        targetGoogleGrant: typeof googleGrant,
        attemptRequestKey: string | undefined,
        routedModelOverride?: string,
      ) => {
        let staleCredential = false;
        let stalePolicy = false;
        const { accounting, take, canDispatchMonetary } = prepareAiAttemptRuntime(db, config, {
          actorId: actor.userId, stationId: auth.user.stationId ?? null, departmentId: auth.user.departmentId ?? null,
          feature: mode, provider: targetProvider, modelId: targetModelId,
        });
        const { allowed, budget, denial, retryAt } = take(aiRole(auth), {
          requestKey: attemptRequestKey,
          scope: { stationId: auth.user.stationId, departmentId: auth.user.departmentId, feature: mode },
          noticeStation: quotaNoticeStation(auth, config),
          reauthorize: () => {
            if (!policyCurrent()) {
              stalePolicy = true;
              return;
            }
            reservedRole = resolveCurrentRole();
            if (reservedRole !== undefined && ((targetPin && !matchesCopilotVaultPin(db, targetPin)) || !matchesGoogle())) {
              staleCredential = true;
              return;
            }
            return reservedRole;
          },
        });
        if (stalePolicy) throw aiPolicyChanged();
        if (staleCredential) throw credentialChanged();
        if (denial === 'access-changed') throw accessChanged();
        if (denial === 'request-expired') {
          throw new HttpError(409, 'انتهت صلاحية معرّف الطلب. يمكنك بدء محاولة جديدة.', 'AI_REQUEST_KEY_EXPIRED');
        }
        if (denial === 'request-repeated') {
          throw new HttpError(409, 'سُجّل هذا الطلب سابقًا ولم يُرسل مرة أخرى. يمكنك بدء محاولة جديدة.', 'AI_REQUEST_ALREADY_RESERVED');
        }
        if (!allowed) {
          if (denial === 'monetary-exhausted' && retryAt) {
            res.setHeader('Retry-After', String(Math.max(1, Math.ceil((Date.parse(retryAt) - Date.now()) / 1000))));
            throw new HttpError(429, 'بلغت خدمة المساعد سقف الإنفاق. ينتهي التقييد عند تجديد السقف.', 'AI_MONETARY_BUDGET');
          }
          if ((denial === 'scope-exhausted' || denial === 'points-exhausted') && retryAt) {
            res.setHeader('Retry-After', String(Math.max(1, Math.ceil((Date.parse(retryAt) - Date.now()) / 1000))));
            const renewal = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(Date.parse(retryAt));
            if (denial === 'points-exhausted') throw new HttpError(429, 'نفد رصيد النقاط. موعد التجديد ' + renewal + ' UTC.', 'AI_POINTS_BUDGET');
            throw new HttpError(429, 'بلغت الحصة المقررة لاستخدام المساعد. موعد التجديد ' + renewal + ' UTC.', 'AI_SCOPED_BUDGET');
          }
          if (budget.blocked === 'unverified-cost') {
            throw costUnverified();
          }
          if (budget.blocked === 'unverified-ledger') {
            throw new HttpError(503, 'تعذّر التحقق من رصيد المساعد. راجع مسؤول النظام.', 'AI_BUDGET_UNVERIFIED');
          }
          res.setHeader('Retry-After', String(Math.max(1, Math.ceil((Date.parse(budget.resetsAt) - Date.now()) / 1000))));
          throw new HttpError(429, 'بلغت الحد اليومي لطلبات المساعد. حاول بعد موعد تجديد الرصيد.', 'AI_DAILY_BUDGET');
        }
        const startAuthorized = createAiDispatchGate({
          transaction: <T,>(work: () => T) => db.transaction(work),
          policyCurrent,
          actorForDispatch: resolveCurrentActor,
          roleOf: aiRole,
          expectedRole: () => reservedRole,
          evidenceCurrent,
          canDispatchMonetary,
          onDispatched: accounting?.markDispatched,
          errors: {
            connectionChanged: credentialChanged,
            policyChanged: aiPolicyChanged,
            accessChanged,
            evidenceChanged,
            costUnverified,
          },
        });
        const result = await withAiAttemptSettlement(accounting, () => {
          requireCurrentAccess();
          return runCopilot(config, {
            mode,
            provider: targetProvider,
            tone: text(req.body?.tone),
            title: text(req.body?.title),
            summary: text(req.body?.summary),
            content: text(req.body?.content),
            instruction: text(req.body?.instruction),
            ...(formatCode ? { formatCode } : {}),
            ...(targetSeconds ? { targetSeconds } : {}),
            ...(diacriticsRaw === 'full' ? { diacritics: 'full' as const } : {}),
            ...(parsedClaimContext?.success ? { claimContext: parsedClaimContext.data } : {}),
          }, targetPin ? start => {
            let blockedAtDispatch = false;
            let staleEvidence = false;
            const outcome = dispatchVaultCopilot(db, targetPin, () => {
              if (!policyCurrent(true)) {
                stalePolicy = true;
                return;
              }
              const current = resolveCurrentActor(true);
              if (current && aiRole(current) === reservedRole) {
                staleEvidence = !evidenceCurrent(current);
                if (!staleEvidence) return current;
              }
            }, secret => {
              if (!canDispatchMonetary()) {
                blockedAtDispatch = true;
                throw costUnverified();
              }
              accounting?.markDispatched();
              return start(secret);
            });
            if (blockedAtDispatch) throw costUnverified();
            if (stalePolicy) throw aiPolicyChanged();
            if (staleEvidence) throw evidenceChanged();
            if (outcome.kind === 'forbidden') throw accessChanged();
            if (outcome.kind === 'stale') throw credentialChanged();
            if (outcome.kind !== 'started') throw credentialUnavailable();
            return outcome.response;
          } : undefined, {
            dispatchEnvironment: start => startAuthorized(start, config[targetProvider].apiKey ?? '', () => lockUnmanagedCopilotCredential(db, targetProvider)),
            routedModel: routedModelOverride, observeUsage: accounting?.observe, managedCredential: !!targetPin,
            editorialGuidance, publishedEvidence,
            googleAccount: targetGoogleGrant ? {
              model: targetGoogleGrant.saved.model, projectId: targetGoogleGrant.saved.projectId,
              dispatch: async start => {
                const token = await refreshGoogleAiGrant(db, config, auth.user.id, targetGoogleGrant);
                return startAuthorized(start, token, () => matchesGoogle(true));
              },
            } : undefined,
          });
        }, result => 'suggestions' in result && result.suggestions.length === 0);
        return { result, budget };
      };

      const modelId = googleGrant?.saved.model ?? route?.model ?? config[selected].model;
      let outcome: { result: Awaited<ReturnType<typeof runCopilot>>; budget: ReturnType<ReturnType<typeof createAiBudget>['status']> };
      let fallbackUsed: { from: AiProvider; to: AiProvider } | undefined;
      try {
        outcome = await attemptProvider(selected, modelId, pin, googleGrant, requestKey, route?.model);
      } catch (primaryErr) {
        const retryable = primaryErr instanceof CopilotConnectorError && RETRYABLE_COPILOT_FAILURES.has(primaryErr.classification);
        const candidates = !useGoogle && retryable ? config.aiFallbackProviders.filter(candidate => candidate !== selected && candidate !== 'ollama') : [];
        let fallbackSuccess: typeof outcome | undefined;
        let lastFallbackError: unknown;
        for (const fbProvider of candidates) {
          if (!config.aiProviderEnabled[fbProvider] || !aiAdapterHasDestination(config, fbProvider)) continue;
          const fbProfileId = config.aiCopilotVaultProfiles[fbProvider];
          const fbPin = getCopilotVaultPin(db, fbProvider, fbProfileId, scope);
          const fbManaged = hasAiVaultSelection(db, fbProvider, 'copilot');
          if ((fbProfileId || fbPin || fbManaged) && !fbPin) continue;
          if (!fbPin && !fbManaged && !hasAiEnvironmentConnection(config, fbProvider)) continue;
          dispatchedProvider = fbProvider;
          try {
            fallbackSuccess = await attemptProvider(fbProvider, config[fbProvider].model, fbPin, null, undefined, undefined);
            fallbackUsed = { from: selected, to: fbProvider };
            audit(auth.user, 'AI_COPILOT_FALLBACK', 'ai', mode, 'INFO', `تحويل احتياطي من ${selected} إلى ${fbProvider}`, req.ip);
            break;
          } catch (fbErr) {
            lastFallbackError = fbErr;
            if (fbErr instanceof HttpError || (fbErr instanceof CopilotConnectorError &&
                !RETRYABLE_COPILOT_FAILURES.has(fbErr.classification))) throw fbErr;
          }
        }
        if (!fallbackSuccess) throw lastFallbackError ?? primaryErr;
        outcome = fallbackSuccess;
      }

      requireCurrentAccess();
      if (!matchesGoogle()) throw credentialChanged();
      if (publishedEvidence) db.transaction(() => {
        const current = resolveCurrentActor();
        if (!current) throw accessChanged();
        if (!evidenceCurrent(current)) throw evidenceChanged();
      });
      const notices = policyMatches(stationPolicy?.rules ?? [], outcome.result);
      return {
        success: true as const,
        data: outcome.result,
        ...(notices.length && { editorialNotices: notices }),
        budget: outcome.budget,
        ...(fallbackUsed ? { fallbackUsed } : {}),
      };
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (err instanceof GoogleAiCredentialRejected) {
        throw new HttpError(409, 'انتهى إذن حساب Google. أعد ربطه من مركز المساعد.', 'AI_GOOGLE_RECONNECT');
      }
      if (err instanceof Error && err.message === 'AI_NOT_CONFIGURED') {
        throw new HttpError(503, 'خدمة الذكاء الاصطناعي المحددة غير مفعّلة على الخادم', 'AI_NOT_CONFIGURED');
      }
      const notice = copilotProviderNotice(err);
      if (notice && err instanceof CopilotConnectorError) {
        throw new HttpError(502, notice, err.classification === 'insufficient-credit'
          ? 'AI_PROVIDER_INSUFFICIENT_CREDIT' : 'AI_PROVIDER_RATE_LIMITED');
      }
      const badResponse = err instanceof Error && err.message === 'AI_BAD_RESPONSE';
      logger.error('AI copilot request failed', {
        provider: dispatchedProvider,
        mode,
        reason: badResponse ? 'bad-response' : 'upstream-failure',
      });
      throw new HttpError(502, 'تعذر الحصول على رد من خدمة الذكاء الاصطناعي، حاول مجدداً', badResponse ? 'AI_BAD_RESPONSE' : undefined);
    }
  }

  app.post(
    '/api/v1/ai/copilot',
    requireAuth,
    aiLimiter,
    wrap(async (req: ApiRequest, res) => {
      const payload = await executeCopilotRequest(req, res);
      res.setHeader('Cache-Control', 'no-store');
      res.json(payload);
    }),
  );

  app.post(
    '/api/v1/ai/copilot/stream',
    requireAuth,
    aiLimiter,
    async (req: ApiRequest, res) => {
      res.set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'X-Accel-Buffering': 'no',
        'Cache-Control': 'private, no-store, no-transform',
      });
      res.flushHeaders();
      const sendEvent = (event: object) => {
        if (!res.destroyed && !res.writableEnded) res.write('data: ' + JSON.stringify(event) + '\n\n');
      };
      sendEvent({ type: 'accepted' });
      try {
        const payload = await executeCopilotRequest(req, res);
        sendEvent({ type: 'result', ...payload });
        sendEvent({ type: 'complete' });
      } catch (err) {
        const message = err instanceof HttpError ? err.message : 'تعذر الحصول على رد من خدمة الذكاء الاصطناعي، حاول مجدداً';
        const code = err instanceof HttpError ? err.code : undefined;
        const status = err instanceof HttpError ? err.status : 502;
        sendEvent({ type: 'error', status, code, message });
      } finally {
        if (!res.writableEnded) res.end();
      }
    },
  );

  // --- Database administration ---------------------------------------------

  app.use(databaseAdministrationRouter({ db, sync, config, audit, HttpError, broadcastActive,
    isDraining: () => draining, changed: () => changeBus.emit('rev', db.currentRev()) }));

  // --- Stations: removing one moves its people and open work ---------------------

  app.get('/api/v1/admin/stations/:id/usage', requirePermission('system.settings'), (req: ApiRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: stationUsage(db, req.params.id) });
  });

  app.post('/api/v1/admin/stations/:id/remove', requirePermission('system.settings'), async (req: ApiRequest, res) => {
    const replacementId = typeof req.body?.replacementId === 'string' && req.body.replacementId ? req.body.replacementId : undefined;
    const data = await sync.runBusiness(req.auth!, { kind: 'removeStation', input: { id: req.params.id, replacementId } }, req.ip);
    res.json({ success: true, data });
  });

  registerStorageRoutes(app, { db, config, HttpError, wrap, audit });

  app.use('/api', (_req, res) => {
    res.status(404).json({ success: false, error: 'المسار غير موجود', code: 'NOT_FOUND' });
  });

  // Central error handler: never leak internals to clients.
  app.use('/api', (err: any, req: Request, res: Response, _next: NextFunction) => {
    if (res.destroyed) return;
    if (res.headersSent) return _next(err);
    if (err instanceof PostgresCommandTimeout) {
      logger.warn('PostgreSQL command response deadline exceeded');
      sendErrorAfterDrain(req, res, 503, { success: false, error: 'تعذر تأكيد نتيجة العملية. حدّث الحالة قبل إعادة المحاولة.', code: 'DATABASE_TIMEOUT' });
      return;
    }
    if (err instanceof BusinessWriteError) {
      res.status(err.status).json({ success: false, error: err.message, ...(err.code && { code: err.code }) });
      return;
    }
    if (err instanceof DatabaseMaintenanceBusy) {
      res.setHeader('Retry-After', '5');
      sendErrorAfterDrain(req, res, 503, { success: false, error: 'قاعدة البيانات مشغولة؛ أعد المحاولة بعد لحظات', code: 'DATABASE_BUSY' });
      return;
    }
    if (err instanceof HttpError) {
      sendErrorAfterDrain(req, res, err.status, { success: false, error: err.message, code: err.code });
      return;
    }
    if (err instanceof StoredSecretConfigurationError) {
      sendErrorAfterDrain(req, res, 409, { success: false, error: err.message, code: 'STORED_SECRETS_KEY_REQUIRED' });
      return;
    }
    if (err?.type === 'entity.too.large') {
      sendErrorAfterDrain(req, res, 413, { success: false, error: 'حجم الطلب أكبر من المسموح', code: 'TOO_LARGE' });
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      sendErrorAfterDrain(req, res, 400, { success: false, error: 'صيغة JSON غير صالحة', code: 'BAD_JSON' });
      return;
    }
    logger.error('unhandled error', { path: req.path, error: String(err?.stack || err) });
    sendErrorAfterDrain(req, res, 500, { success: false, error: 'حدث خطأ داخلي في الخادم', code: 'INTERNAL' });
  });

  return { app, limiters: { apiLimiter, loginAccountLimiter, loginIpLimiter, aiLimiter } };
}

export { CSRF_HEADER };
