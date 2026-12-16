import { createHash, createPublicKey, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router, type Request, type Response } from 'express';
import type { NewsroomDatabase } from './db';
import { rankArchivePassages, type EvidenceLocalScorer } from './studioEvidenceReplay';
import { currentBusinessActor, requireAuth, requirePermission, type AuthContext } from './auth';
import { moduleAllowed, moduleAllowsRecord, requireModule } from './moduleAccess';
import { canRead, POLICIES, stationBindingVisible } from './policy';
import { archiveProjectBinding, archiveRequest, initializeLegacyArchiveOrigin, legacyArchiveOrigin, publicArchiveSettings, readArchiveConnection, saveArchiveSettings } from './mediaArchiveConnection';
import { archiveAchievementPage, archiveAchievementQuery } from '../shared/archiveAchievements';
import { ENTITY_ID_PATTERN, type CollectionName } from '../shared/collections';
import { sharedMediaProjectSchema, sharedMediaTimeline, sharedMediaTimelineInput } from '../shared/mediaProjects';
import { readWorkFocusCatalog } from './workLogFocus';
import { focusScope } from './workFocusScope';
import { archiveMediaFacets, archiveMediaMetadata, archiveMediaPage, archiveMediaType, archiveTranscriptPage } from './mediaArchiveMedia';

type Target = 'news' | 'tasks' | 'episodes';
interface Attachment { id: string; materialId: string; startMs: number | null; endMs: number | null; addedBy?: string; origin?: string }
const idLike = (value: unknown): value is string => typeof value === 'string' && /^[\w:.-]{1,200}$/.test(value);
const targetLike = (type: unknown): type is Target => type === 'news' || type === 'tasks' || type === 'episodes';
const error = (res: Response, status: number, code: string) => res.status(status).json({ code });
const ms = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 604_800_000;
export function clipRange(start: unknown, end: unknown) {
  if (start != null && !ms(start)) return null;
  if (end != null && (!ms(end) || end <= (start as number | null ?? 0))) return null;
  return { startMs: start ?? null, endMs: end ?? null } as Pick<Attachment, 'startMs' | 'endMs'>;
}

type Audit = (actor: NonNullable<Request['auth']>['user'], action: string, type: string, id: string, severity: string, details: string, ip?: string) => void;

type Connection = ReturnType<typeof readArchiveConnection>;
type MediaAction = 'stream' | 'thumbnail';
type ProxyOptions = {
  media?: MediaAction;
  missingStatus?: number;
  adapt?: (body: unknown) => unknown;
  redactUpstreamErrors?: boolean;
  verifySearchScope?: boolean;
};

function copyHeaders(result: globalThis.Response, res: Response, names: string[]) {
  for (const name of names) {
    const value = result.headers.get(name);
    if (value) res.set(name, value);
  }
}

async function readCapabilities(response: globalThis.Response) {
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    await response.body?.cancel();
    throw new Error('Invalid archive capabilities');
  }
  const data = await response.json();
  if (!data || typeof data.storage !== 'boolean' || typeof data.transcript !== 'boolean' || typeof data.play !== 'boolean') {
    throw new Error('Invalid archive capabilities');
  }
  return { storage: data.storage, transcript: data.transcript, play: data.play,
    ...(typeof data.projects === 'boolean' && { projects: data.projects }),
    ...(typeof data.projectCreate === 'boolean' && { projectCreate: data.projectCreate }),
    ...(typeof data.projectTimeline === 'boolean' && { projectTimeline: data.projectTimeline }),
    ...(typeof data.archiveAchievements === 'boolean' && { archiveAchievements: data.archiveAchievements }) };
}

export function mediaArchiveRouter(db: NewsroomDatabase, audit: Audit, localScorer?: EvidenceLocalScorer) {
  const router = Router();
  initializeLegacyArchiveOrigin(db);
  // An observation, not persisted connection health. Bound it by account, station and
  // configured binding so neither another operator nor a changed key borrows a success.
  const successChecks = new Map<string, string>();
  let connectionGeneration = 0;
  router.use(requireAuth, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  const settings = Router();
  settings.use(requirePermission('system.settings'), requirePermission('system.archive_manage'));
  settings.get('/', (_req, res) => res.json(publicArchiveSettings(db)));
  settings.put('/', (req, res) => {
    const { origin, privateKey } = req.body ?? {};
    if (typeof origin !== 'string' || origin.length > 500 ||
      (privateKey !== undefined && (typeof privateKey !== 'string' || privateKey.length > 8192))) {
      return error(res, 400, 'ARCHIVE_SETTINGS_INVALID');
    }
    const issue = saveArchiveSettings(db, { origin, privateKey });
    if (issue) return error(res, issue === 'ARCHIVE_ENCRYPTION_REQUIRED' ? 409 : 400, issue);
    connectionGeneration++;
    successChecks.clear();
    audit(req.auth!.user, 'ARCHIVE_CONNECTION_UPDATED', 'mediaArchive', 'connection', 'SECURITY', 'تحديث إعداد ربط الأرشيف', req.ip);
    return res.json(publicArchiveSettings(db));
  });
  router.use('/settings', settings);
  router.get('/status', requirePermission('system.settings'), requirePermission('system.archive_manage'), async (req, res) => {
    const connection = readArchiveConnection(db);
    const detailed = req.query.details === '1';
    const { id, stationId } = req.auth!.user;
    const generation = connectionGeneration;
    const scope = detailed && connection.state === 'configured' ? createHash('sha256')
      .update(JSON.stringify([id, stationId ?? null, connection.base.origin]))
      .update(createPublicKey(connection.key).export({ type: 'spki', format: 'der' })).digest('hex') : null;
    const report = (state: 'ready' | 'missing' | 'invalid' | 'denied' | 'unavailable') => {
      if (!detailed) return res.json({ state });
      const checkedAt = new Date().toISOString();
      // Discard an in-flight observation made against a superseded connection.
      if (generation !== connectionGeneration) return res.json({ state: 'unavailable', checkedAt, lastSuccessAt: null });
      if (state === 'ready' && scope) {
        successChecks.delete(scope);
        successChecks.set(scope, checkedAt);
        if (successChecks.size > 128) successChecks.delete(successChecks.keys().next().value!);
      }
      const success = scope ? successChecks.get(scope) : undefined;
      const lastSuccessAt = success && Date.parse(checkedAt) - Date.parse(success) < 24 * 3600_000 ? success : null;
      return res.json({ state, checkedAt, lastSuccessAt });
    };
    if (connection.state !== 'configured') return report(connection.state);
    try {
      const response = await call(req, '/capabilities', connection);
      if (response.ok) {
        await readCapabilities(response);
        return report('ready');
      }
      await response.body?.cancel();
      return report(response.status === 403 ? 'denied' : response.status === 401 ? 'invalid' : 'unavailable');
    } catch {
      return report('unavailable');
    }
  });
  router.use(requirePermission('media.view'), requireModule('media'), (req, res, next) => {
    const auth = req.auth!;
    if (!moduleAllowed(auth, 'media', auth.user.stationId)) {
      error(res, 403, 'ARCHIVE_FORBIDDEN'); return;
    }
    next();
  });
  async function call(req: Request, path: string, connection: Connection, signal?: AbortSignal, project?: unknown, media?: MediaAction) {
    return archiveRequest(connection, req.auth!.user.id, path, {
      signal, body: project, ...(project !== undefined && req.method === 'PUT' && { method: 'PUT' as const }), media: !!media, head: !!media && req.method === 'HEAD',
      range: media === 'stream' ? req.get('Range') : undefined,
    });
  }

  function archiveAccessFence(auth: AuthContext, connection: Connection) {
    const startedAt = { database: db.getMeta('db_id'), databaseGeneration: db.generation, connectionGeneration };
    return () => db.transaction(() => {
      const current = currentBusinessActor(db, { userId: auth.user.id, sessionId: auth.sessionId }, true);
      if (!current || !current.can('media.view') || !moduleAllowed(current, 'media', current.user.stationId) ||
          current.user.stationId !== auth.user.stationId || current.user.departmentId !== auth.user.departmentId) return 403;
      if (db.maintenance.paused || startedAt.database !== db.getMeta('db_id') || startedAt.databaseGeneration !== db.generation ||
          startedAt.connectionGeneration !== connectionGeneration || connection.state !== 'configured') return 409;
      const binding = readArchiveConnection(db);
      if (binding.state !== 'configured' || binding.base.origin !== connection.base.origin ||
          !createPublicKey(binding.key).equals(createPublicKey(connection.key))) return 409;
      return 200;
    });
  }

  function proxy(pathFor: (req: Request, connection: Connection) => string | null,
    { media, missingStatus = 400, adapt, redactUpstreamErrors = false, verifySearchScope = false }: ProxyOptions = {}) {
    return async (req: Request, res: Response) => {
      const connection = readArchiveConnection(db);
      const path = pathFor(req, connection);
      if (!path) return error(res, missingStatus, 'INVALID_ARCHIVE_REQUEST');
      const checkScope = verifySearchScope ? archiveAccessFence(req.auth!, connection) : undefined;
      if (media) db.maintenance.detachRequest();
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 20_000);
      res.once('close', () => abort.abort());
      try {
        const result = await call(req, path, connection, abort.signal, undefined, media);
        if (!result.ok && redactUpstreamErrors) {
          // Search and project errors must not carry restricted records or provider diagnostics.
          await result.body?.cancel();
          if (result.status === 401 || result.status === 403) return error(res, 403, 'ARCHIVE_FORBIDDEN');
          return error(res, 503, 'ARCHIVE_UNAVAILABLE');
        }
        if (!media) {
          const body: unknown = await result.json();
          if (req.aborted || res.destroyed) return;
          const status = checkScope?.() ?? 200;
          if (status !== 200) return error(res, status, status === 403 ? 'ARCHIVE_FORBIDDEN' : 'ARCHIVE_SOURCE_CHANGED');
          copyHeaders(result, res, ['X-Request-Id']);
          const order = req.query.ranking;
          if (result.ok && adapt === archiveTranscriptPage && localScorer && typeof req.query.q === 'string' &&
              req.query.q.length <= 100 && (order === 'semantic' || order === 'hybrid')) {
            const page = archiveTranscriptPage(body);
            const items = await rankArchivePassages(localScorer, req.query.q, page.items, abort.signal, order);
            const fresh = checkScope?.() ?? 403;
            if (fresh !== 200) return error(res, fresh, fresh === 403 ? 'ARCHIVE_FORBIDDEN' : 'ARCHIVE_SOURCE_CHANGED');
            return res.json({ ...page, items, ranking: items === page.items ? 'lexical' : order });
          }
          return res.status(result.status).json(result.ok && adapt ? adapt(body) : body);
        }
        copyHeaders(result, res, ['X-Request-Id']);
        if (!result.ok) {
          if (media === 'stream' && result.status === 416) copyHeaders(result, res, ['Content-Range', 'Accept-Ranges']);
          if (result.headers.get('Content-Type')?.includes('application/json') && result.body) {
            return res.status(result.status).json(await result.json());
          }
          await result.body?.cancel();
          return res.status(result.status).end();
        }
        const type = archiveMediaType(result.headers.get('Content-Type'), media);
        const encoding = result.headers.get('Content-Encoding');
        const compressed = !!encoding && encoding.toLowerCase() !== 'identity';
        if (!type || (result.status === 206 && compressed) || (!result.body && req.method !== 'HEAD')) {
          await result.body?.cancel();
          return error(res, 502, 'ARCHIVE_MEDIA_INVALID');
        }
        res.set({ 'Content-Type': type, 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff' });
        if (!compressed) copyHeaders(result, res, ['Content-Length']);
        if (media === 'stream') copyHeaders(result, res, ['Content-Range', 'Accept-Ranges']);
        res.status(result.status);
        if (req.method === 'HEAD') {
          await result.body?.cancel();
          return res.end();
        }
        clearTimeout(timer);
        await pipeline(Readable.fromWeb(result.body as never), res);
      } catch {
        if (!res.headersSent) return error(res, 503, 'ARCHIVE_UNAVAILABLE');
        if (!res.writableEnded) res.destroy();
      } finally { clearTimeout(timer); }
    };
  }
  function query(req: Request, names: string[], normalizeQuery = false) {
    const values = new URLSearchParams();
    for (const name of names) {
      const value = req.query[name];
      if (typeof value === 'string' && value.length <= 1000) values.set(name, name === 'q' && normalizeQuery ? value.normalize('NFC') : value);
    }
    return '?' + values;
  }
  const filters = ['q', 'state', 'category', 'tag', 'type', 'from', 'to', 'cursor', 'limit'];
  router.get('/capabilities', async (req, res) => {
    const connection = readArchiveConnection(db);
    if (connection.state === 'missing') return res.json({ enabled: false });
    if (connection.state !== 'configured') return res.json({ enabled: false, reason: 'invalid' });
    try {
      const checkScope = archiveAccessFence(req.auth!, connection);
      const result = await call(req, '/capabilities', connection);
      if (result.ok) {
        const capabilities = await readCapabilities(result);
        const status = checkScope();
        if (status !== 200) return error(res, status, status === 403 ? 'ARCHIVE_FORBIDDEN' : 'ARCHIVE_SOURCE_CHANGED');
        return res.json({ ...capabilities, enabled: true, binding: archiveProjectBinding(connection.base),
          ...(capabilities.transcript && localScorer && { localRanking: true }) });
      }
      await result.body?.cancel();
      // Never forward upstream diagnostics or confuse a refused grant with a disabled connector.
      const reason = result.status === 403 ? 'denied' : result.status === 401 ? 'invalid'
        : result.status === 404 ? 'disabled' : result.status === 429 ? 'rate_limited' : null;
      return reason ? res.json({ enabled: false, reason }) : error(res, 503, 'ARCHIVE_UNAVAILABLE');
    } catch { return error(res, 503, 'ARCHIVE_UNAVAILABLE'); }
  });
  router.get('/achievements', async (req, res) => {
    const window = archiveAchievementQuery(req.query);
    if (!window) return error(res, 400, 'INVALID_ARCHIVE_REQUEST');
    const connection = readArchiveConnection(db);
    if (connection.state === 'missing') return error(res, 404, 'ARCHIVE_ACHIEVEMENTS_UNSUPPORTED');
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    try {
      // The signed subject is always the current authenticated Madar ID; no identity is accepted in the query.
      const result = await call(req, '/achievements?' + window.params, connection,
        AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]));
      if (!result.ok) {
        await result.body?.cancel();
        if (result.status === 404 || result.status === 501) return error(res, 404, 'ARCHIVE_ACHIEVEMENTS_UNSUPPORTED');
        if (result.status === 401 || result.status === 403) return error(res, 403, 'ARCHIVE_FORBIDDEN');
        return error(res, 503, 'ARCHIVE_UNAVAILABLE');
      }
      if (!result.headers.get('Content-Type')?.includes('application/json')) {
        await result.body?.cancel();
        return error(res, 502, 'ARCHIVE_ACHIEVEMENTS_INVALID');
      }
      const parsed = archiveAchievementPage.safeParse(await result.json().catch(() => null));
      const lower = Date.parse(window.from), upper = Date.parse(window.to);
      if (!parsed.success || parsed.data.items.length > window.limit ||
          (parsed.data.items.length && window.offset + parsed.data.items.length > parsed.data.total) ||
          parsed.data.items.some(row => Date.parse(row.performedAt) < lower || Date.parse(row.performedAt) >= upper)) {
        return error(res, 502, 'ARCHIVE_ACHIEVEMENTS_INVALID');
      }
      return res.json(parsed.data);
    } catch { return error(res, 503, 'ARCHIVE_UNAVAILABLE'); }
  });
  router.get('/materials', proxy(req => '/materials' + query(req, filters, true), { adapt: archiveMediaPage, verifySearchScope: true }));
  router.get('/project-workspace', (_req, res) => {
    const connection = readArchiveConnection(db);
    const href = connection.state === 'configured' && connection.base.protocol === 'https:'
      ? new URL('/projects', connection.base).href : null;
    res.json({ href, binding: connection.state === 'configured' ? archiveProjectBinding(connection.base) : null });
  });
  function matchesProjectBinding(req: Request, connection: Connection) {
    return connection.state === 'configured' && req.query.binding === archiveProjectBinding(connection.base);
  }
  router.get('/projects', proxy((req, connection) => matchesProjectBinding(req, connection) ? '/projects' : null,
    { missingStatus: 409, verifySearchScope: true, redactUpstreamErrors: true }));
  router.post('/projects', async (req, res) => {
    const project = sharedMediaProjectSchema.safeParse(req.body);
    if (!project.success) return error(res, 400, 'PROJECT_INPUT_INVALID');
    try {
      const connection = readArchiveConnection(db);
      if (!matchesProjectBinding(req, connection)) return error(res, 409, 'ARCHIVE_SOURCE_CHANGED');
      const checkScope = archiveAccessFence(req.auth!, connection);
      const response = await call(req, '/projects', connection, undefined, project.data);
      if (!response.ok) {
        await response.body?.cancel();
        return error(res, response.status === 403 || response.status === 409 ? response.status : 503,
          response.status === 403 ? 'ARCHIVE_FORBIDDEN' : response.status === 409 ? 'PROJECT_ID_CONFLICT' : 'ARCHIVE_UNAVAILABLE');
      }
      const saved = sharedMediaProjectSchema.safeParse(await response.json());
      if (!saved.success || saved.data.id !== project.data.id) return error(res, 503, 'ARCHIVE_UNAVAILABLE');
      // A confirmed remote write may have preceded a local change of scope. Audit it
      // but never send the project back or encourage resubmitting the same request.
      if (response.status === 201) audit(req.auth!.user, 'ARCHIVE_PROJECT_CREATED', 'mediaProjects', saved.data.id, 'INFO', 'أُنشئ مشروع أرشيف مشترك', req.ip);
      const status = checkScope();
      if (status !== 200) return error(res, status, 'PROJECT_ACCESS_CHANGED');
      return res.status(response.status === 201 ? 201 : 200).json(saved.data);
    } catch { return error(res, 503, 'ARCHIVE_UNAVAILABLE'); }
  });
  async function projectTimeline(req: Request, res: Response) {
    const connection = readArchiveConnection(db);
    if (!matchesProjectBinding(req, connection)) return error(res, 409, 'ARCHIVE_SOURCE_CHANGED');
    const parsedId = sharedMediaProjectSchema.shape.id.safeParse(req.params.id);
    if (!parsedId.success) return error(res, 400, 'PROJECT_INPUT_INVALID');
    const input = req.method === 'PUT' ? sharedMediaTimelineInput.safeParse(req.body) : undefined;
    if (input && !input.success) return error(res, 400, 'PROJECT_INPUT_INVALID');
    try {
      const checkScope = archiveAccessFence(req.auth!, connection);
      const response = await call(req, '/projects/' + encodeURIComponent(parsedId.data), connection, undefined, input?.data);
      if (!response.ok) {
        const status = response.status;
        if (status === 422) {
          const issue = await response.json().catch(() => null);
          const code = issue?.code;
          return error(res, 422, code === 'PROJECT_CLIP_UNAVAILABLE' || code === 'DUPLICATE_MEDIA_UNSUPPORTED'
            ? code : 'PROJECT_TIMELINE_UNSUPPORTED');
        }
        await response.body?.cancel();
        const issues = { 403: 'ARCHIVE_FORBIDDEN', 404: 'PROJECT_NOT_FOUND', 409: 'PROJECT_VERSION_CONFLICT' } as const;
        if (status === 403 || status === 404 || status === 409) return error(res, status, issues[status]);
        return error(res, 503, 'ARCHIVE_UNAVAILABLE');
      }
      const parsed = sharedMediaTimeline.safeParse(await response.json());
      if (!parsed.success || parsed.data.id !== parsedId.data) return error(res, 503, 'ARCHIVE_UNAVAILABLE');
      if (input) audit(req.auth!.user, 'ARCHIVE_PROJECT_UPDATED', 'mediaProjects', parsedId.data, 'INFO', 'حُفظ الخط الزمني المشترك', req.ip);
      const status = checkScope();
      if (status !== 200) return error(res, status, input ? 'PROJECT_ACCESS_CHANGED' : status === 403 ? 'ARCHIVE_FORBIDDEN' : 'ARCHIVE_SOURCE_CHANGED');
      return res.json(parsed.data);
    } catch { return error(res, 503, 'ARCHIVE_UNAVAILABLE'); }
  }
  router.get('/projects/:id', projectTimeline);
  router.put('/projects/:id', projectTimeline);
  router.get('/facets', proxy(req => '/facets' + query(req, filters, true), { adapt: archiveMediaFacets, verifySearchScope: true }));
  router.get('/transcripts', proxy((req, connection) => req.query.binding === undefined || matchesProjectBinding(req, connection)
    ? '/transcripts' + query(req, ['q', 'state'], true) : null,
  { missingStatus: 409, adapt: archiveTranscriptPage, redactUpstreamErrors: true, verifySearchScope: true }));
  router.get('/storage/sources', proxy(() => '/storage/sources'));
  router.get('/storage/:source/entries', proxy(req => idLike(req.params.source)
    ? '/storage/' + encodeURIComponent(req.params.source) + '/entries' + query(req, ['q', 'folder', 'cursor', 'deep'], req.query.deep !== '1')
    : null, { adapt: body => archiveMediaPage(body, true) }));
  const materialPath = (req: Request, connection: Connection) => {
    if (!idLike(req.params.id)) return null;
    const binding = req.query.binding;
    if (binding !== undefined && (connection.state !== 'configured' || binding !== archiveProjectBinding(connection.base))) return null;
    return '/materials/' + encodeURIComponent(req.params.id);
  };
  router.get('/materials/:id', proxy(materialPath, { missingStatus: 404, adapt: archiveMediaMetadata }));
  for (const kind of ['materials', 'storage/files']) {
    for (const action of ['thumbnail', 'stream'] as const) {
      router.get('/' + kind + '/:id/' + action, proxy((req, connection) => {
        const path = kind === 'materials' ? materialPath(req, connection) : idLike(req.params.id) ? '/storage/files/' + encodeURIComponent(req.params.id) : null;
        return path ? path + '/' + action : null;
      }, { media: action, missingStatus: 404 }));
    }
  }

  const lookup = (collection: CollectionName, id: unknown) => typeof id === 'string' ? db.getRow(collection, id)?.d : undefined;
  function target(req: Request, locked = false, auth = req.auth!) {
    const { type, id } = req.params;
    if (typeof id !== 'string' || !ENTITY_ID_PATTERN.test(id)) return null;
    if (type === 'workFocus') {
      if (!auth.can('tasks.view') || !moduleAllowed(auth, 'tasks')) return null;
      const focus = readWorkFocusCatalog(db, locked).find(item => item.id === id);
      const settings = lookup('settings', 'singleton');
      const scope = focusScope(auth, settings);
      if (!focus || !scope.visible(focus)) return null;
      const stations = focus.stationIds.length ? focus.stationIds : [auth.user.stationId];
      const visible = (stationId?: string) => stationBindingVisible(auth, stationId, settings) &&
        moduleAllowed(auth, 'media', stationId) && moduleAllowed(auth, 'tasks', stationId);
      if (!stations.some(visible)) return null;
      return { type, id, key: 'media_archive:v1:' + type + ':' + id, editable: focus.state === 'OPEN' && scope.manages(focus) &&
        stations.every(station => visible(station) && auth.moduleAllowsNewWork?.('media', station) !== false) };
    }
    if (!targetLike(type)) return null;
    const record = lookup(type, id);
    if (!record || record.deletedAt || !canRead(auth, type, record, lookup) ||
        !moduleAllowsRecord(auth, 'media', type, record, lookup)) return null;
    const programStation = type === 'episodes' && record.programId ? lookup('programs', record.programId)?.stationId : undefined;
    const stationId = record.stationId ?? record.ownerStationId ?? programStation ??
      lookup('users', record.authorId ?? record.assigneeId ?? record.assignedToId ?? record.producerId)?.stationId;
    const settings = lookup('settings', 'singleton');
    if (!stationBindingVisible(auth, stationId, settings) || !moduleAllowed(auth, 'media', stationId)) return null;
    const denial = POLICIES[type]({ auth, collection: type, kind: 'update', before: record,
      after: { ...record, archiveAttachments: true }, list: collection => db.listCollection(collection).map(row => row.d) });
    return { type, id, key: 'media_archive:v1:' + type + ':' + id,
      editable: !denial && auth.moduleAllowsNewWork?.('media', stationId) !== false };
  }
  function attachments(value: string | null): Attachment[] { return value ? JSON.parse(value) as Attachment[] : []; }
  const reference = ({ id, startMs, endMs }: Attachment) => ({ id, startMs, endMs });
  const attachmentPath = (req: Request, connection: Connection) => {
    if (connection.state !== 'configured') return null;
    const dest = target(req);
    const item = dest && attachments(db.getMeta(dest.key)).find(value => value.id === req.params.attachmentId);
    return item && (item.origin ?? legacyArchiveOrigin(db)) === connection.base.origin
      ? '/materials/' + encodeURIComponent(item.materialId) : null;
  };
  const canRemove = (auth: AuthContext, dest: NonNullable<ReturnType<typeof target>>, item: Attachment) =>
    dest.editable && (dest.type !== 'tasks' || item.addedBy === auth.user.id || auth.can('tasks.create_assign'));
  function currentAttachmentReader(req: Request, lockSession = false) {
    const { user, sessionId } = req.auth!;
    const auth = currentBusinessActor(db, { userId: user.id, sessionId }, lockSession);
    return auth?.can('media.view') && moduleAllowed(auth, 'media') && moduleAllowed(auth, 'media', auth.user.stationId) ? auth : null;
  }
  router.get('/attachments/:type/:id/:attachmentId', proxy(attachmentPath, { missingStatus: 404, adapt: archiveMediaMetadata }));
  router.get('/attachments/:type/:id/:attachmentId/stream', proxy((req, connection) => {
    const path = attachmentPath(req, connection);
    return path ? path + '/stream' : null;
  }, { media: 'stream', missingStatus: 404 }));
  router.get('/attachments/:type/:id', async (req, res) => {
    const dest = target(req);
    if (!dest) return error(res, 404, 'TARGET_NOT_FOUND');
    const items = attachments(db.getMeta(dest.key));
    if (!items.length) return res.json({ items: [], editable: dest.editable });
    const connection = readArchiveConnection(db);
    if (connection.state !== 'configured') return res.json({ items: [], editable: dest.editable });
    const generation = connectionGeneration;
    const legacyOrigin = legacyArchiveOrigin(db);
    const bound = (item: Attachment) => (item.origin ?? legacyOrigin) === connection.base.origin;
    const materials = [...new Set(items.filter(bound).map(item => item.materialId))];
    const visible = new Set<string>();
    const signal = AbortSignal.timeout(20_000);
    try {
      // Apply source read grants. Existing references can be visible to readers without play permission.
      for (let i = 0; i < materials.length; i += 5) {
        await Promise.all(materials.slice(i, i + 5).map(async materialId => {
          const material = await call(req, '/materials/' + encodeURIComponent(materialId), connection, signal);
          if (!material.ok) {
            await material.body?.cancel();
            if ([403, 404].includes(material.status)) return;
            throw new Error('Archive material read failed');
          }
          if ((await material.json())?.materialId !== materialId) throw new Error('Incorrect archive material');
          visible.add(materialId);
        }));
      }
    } catch { return error(res, 503, 'ARCHIVE_UNAVAILABLE'); }
    if (generation !== connectionGeneration) return error(res, 503, 'ARCHIVE_UNAVAILABLE');
    const auth = currentAttachmentReader(req);
    const current = auth ? target(req, false, auth) : null;
    if (!auth || !current) return error(res, 404, 'TARGET_NOT_FOUND');
    return res.json({ items: attachments(db.getMeta(current.key)).filter(item => bound(item) && visible.has(item.materialId))
      .map(item => ({ ...reference(item), removable: canRemove(auth, current, item) })), editable: current.editable });
  });
  router.post('/attachments/:type/:id', async (req, res) => {
    const dest = target(req);
    if (!dest) return error(res, 404, 'TARGET_NOT_FOUND');
    if (!dest.editable) return error(res, 403, 'ATTACHMENT_FORBIDDEN');
    const materialId: unknown = req.body?.materialId;
    const range = clipRange(req.body?.startMs, req.body?.endMs);
    if (!idLike(materialId) || !range) return error(res, 400, 'INVALID_ATTACHMENT');
    const connection = readArchiveConnection(db);
    if (connection.state !== 'configured') return error(res, 503, 'ARCHIVE_UNAVAILABLE');
    const origin = connection.base.origin;
    const generation = connectionGeneration;
    try {
      const material = await call(req, '/materials/' + encodeURIComponent(materialId) + '/availability', connection);
      if (!material.ok) {
        await material.body?.cancel();
        return error(res, material.status, 'MATERIAL_UNAVAILABLE');
      }
      if ((await material.json())?.canPlay !== true) return error(res, 403, 'ATTACHMENT_FORBIDDEN');
    } catch { return error(res, 503, 'ARCHIVE_UNAVAILABLE'); }
    if (generation !== connectionGeneration) return error(res, 409, 'ARCHIVE_SOURCE_CHANGED');
    const result = db.transaction(() => {
      const auth = currentAttachmentReader(req, true);
      const current = auth ? target(req, true, auth) : null;
      if (!auth || !current?.editable) return { status: 403, code: 'ATTACHMENT_FORBIDDEN' } as const;
      const items = attachments(db.lockMeta(current.key, '[]'));
      const existing = items.find(item => (item.origin ?? legacyArchiveOrigin(db)) === origin &&
        item.materialId === materialId && item.startMs === range.startMs && item.endMs === range.endMs);
      if (existing) return { status: 200, item: { ...reference(existing), removable: canRemove(auth, current, existing) } } as const;
      if (items.length >= 50) return { status: 409, code: 'ATTACHMENT_LIMIT' } as const;
      const item = { id: randomUUID(), materialId, ...range, addedBy: auth.user.id, origin };
      db.setMeta(current.key, JSON.stringify([...items, item]));
      audit(auth.user, 'ARCHIVE_ATTACHMENT_ADDED', current.type, current.id, 'INFO', item.id, req.ip);
      return { status: 201, item: { ...reference(item), removable: true } } as const;
    });
    return 'code' in result ? error(res, result.status, result.code) : res.status(result.status).json(result.item);
  });
  router.delete('/attachments/:type/:id/:attachmentId', (req, res) => {
    const result = db.transaction(() => {
      const dest = target(req, true);
      if (!dest) return { status: 404, code: 'TARGET_NOT_FOUND' } as const;
      if (!dest.editable) return { status: 403, code: 'ATTACHMENT_FORBIDDEN' } as const;
      const items = attachments(db.lockMeta(dest.key, '[]'));
      const item = items.find(item => item.id === req.params.attachmentId);
      if (!item) return null;
      if (!canRemove(req.auth!, dest, item)) return { status: 403, code: 'ATTACHMENT_FORBIDDEN' } as const;
      db.setMeta(dest.key, JSON.stringify(items.filter(value => value.id !== item.id)));
      audit(req.auth!.user, 'ARCHIVE_ATTACHMENT_REMOVED', dest.type, dest.id, 'INFO', item.id, req.ip);
      return null;
    });
    return result ? error(res, result.status, result.code) : res.sendStatus(204);
  });
  return router;
}
