import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { assignmentScope } from '../shared/assignmentScope';
import { stationsOf } from '../shared/stations';
import { departmentsOf } from '../shared/departments';
import { cgDisplayCandidate, cgHistoryCategories, historyPeriod, type CgHistoryItem, type CgHistoryStamp } from '../shared/cgHistory';
import { stationTimeZone } from '../shared/dates';
import type { User } from '../types';
import { type AuthContext, currentBusinessActor } from './auth';
import { cgCommandAccess, cgModuleFor, cgUploads, isCgCaptureFile, CG_MODULES } from './cgBridgeContract';
import { cgOperatorLabel, cgOrigin, cgRequest } from './cgBridgeHttp';
import { CgBridgeClock } from './cgBridgeClock';
import { cgWorkReviewRouter } from './cgWorkReview';
import { SyncService } from './sync';
import { defaultCgWorkCounting, cgWorkEvidenceInput } from './cgWorkLog';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { reportOversight } from './reportOversight';
import { cgActorVisibility } from './cgReportScope';

const metaKey = 'integrations.cg.credentials';
const configInput = z.object({
  url: z.url().max(500),
  token: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  allowAir: z.boolean(),
  identityMode: z.enum(['service', 'linked']).optional(),
  captureEnabled: z.boolean().optional(),
  workCounting: z.object({ mode: z.enum(['automatic', 'manual']), urgentThreshold: z.number().int().min(1).max(100), tickerCounts: z.boolean(), bulletinCounts: z.boolean().optional() }).optional(),
  modules: z.array(z.enum(CG_MODULES)).max(CG_MODULES.length),
}).strict();
type CgConfig = z.infer<typeof configInput>;
type StationConfig = CgConfig & { token: string };
type Audit = (actor: User, action: string, entity: string, id: string, severity: string, details: string, ip?: string, cgHistory?: CgHistoryStamp) => void;
const historyQuery = z.object({
  output: z.literal('csv').optional(),
  basis: z.enum(['utc', 'station']).optional(),
  category: z.enum(cgHistoryCategories).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
}).strict();
const previewAction = /(^|[-_])(preview|review|inspect)([-_]|$)|^(previewExit|inspectExit|options|rehearse)$/;
// These endpoints accept a body without validating an action string; audit their fixed operation instead.
const fixedAuditAction: Record<string, string> = {
  '/bulletins/photo': 'upload', '/bulletins/photo-row': 'upload', '/bulletins/photo-row/insert': 'insert-image', '/ticker/txt': 'upload',
  '/bulletins/scene-images': 'save-image', '/bulletins/management/review': 'review',
  '/bulletins/after-urgent/review': 'review', '/bulletins/management/confirm': 'confirm',
  '/bulletins/after-urgent/confirm': 'confirm', '/output/captures': 'capture',
};

function capabilities(auth: AuthContext) {
  const canConfigure = auth.can('system.settings');
  const canAir = auth.can('cg.air');
  const canEdit = auth.can('cg.edit') || canAir;
  const canCapture = auth.can('cg.capture');
  return { canConfigure, canEdit, canAir, canCapture, canView: auth.can('cg.view') || canEdit || canConfigure };
}

// This is a ceiling for air commands only. It never grants a station, module or role.
function withinAirScope(user: User, stationId: string) {
  return user.cgAirStationIds == null || (Array.isArray(user.cgAirStationIds) && user.cgAirStationIds.includes(stationId));
}

function externalSubject(user: User): string {
  const id = user.id;
  if (id.length > 0 && id.length <= 122 && !/[^a-zA-Z0-9_.:@-]/.test(id)) return 'madar:' + id;
  return 'madar-sha256:' + createHash('sha256').update(id).digest('hex');
}

const identityMode = (config?: StationConfig) => config?.identityMode ?? 'service';
const captureEnabled = (config?: StationConfig) => !!config && (config.captureEnabled ?? (identityMode(config) === 'service'));

// A service key is shared upstream. Bind each returned capture ID to its Madar requester.
function serviceCaptureReceipt(config: StationConfig, stationId: string, userId: string, id: string) {
  return createHmac('sha256', config.token).update(JSON.stringify(['madar-cg-capture-v1', config.url, stationId, userId, id])).digest('hex');
}
const captureIdPattern = /^[a-fA-F0-9]{32}$/;

const stateFor = (route: string) => {
  if (route === '/urgent/manual' || route === '/urgent/on-air' || route.startsWith('/urgent/layers/')) return 'urgent-manual';
  if (route === '/urgent/playback') return 'urgent-playback';
  if (route === '/urgent/timing') return 'urgent-timing';
  if (route.startsWith('/bulletins/') && route.endsWith('/playback')) return 'bulletin-playback';
  if (route.startsWith('/bulletins/') && route.endsWith('/schedule')) return 'bulletin-schedule';
  if (route.startsWith('/bulletins/after-urgent/')) return 'bulletin-schedule';
  if (route.startsWith('/bulletins/management/')) return 'bulletin-library';
  if (route === '/bulletins') return 'bulletin-library';
  return 'ticker';
};
const stateReads = new Set(['/urgent/manual', '/urgent/on-air', '/urgent/playback', '/urgent/timing', '/bulletins', '/ticker/published']);
const urgentMonitorRoutes = new Set(['/urgent', '/urgent/on-air', '/urgent/manual', '/urgent/playback']);
const monitorWindowMs = 1000;
type BridgeRead = ReturnType<typeof cgRequest>;

// Polling is opt-in. Only the service account's board and layer metadata can
// outlive the request. Operator-specific reads are scoped to a single session
// while in flight so a live review can never be handed to another operator.
function urgentMonitor() {
  const reads = new Map<string, { at: number; request: BridgeRead }>();
  const poll = async (key: string, reusable: boolean, read: () => BridgeRead) => {
    const at = Date.now();
    const prior = reads.get(key);
    if (prior && at >= prior.at && at - prior.at < monitorWindowMs) return prior.request;
    if (reads.size >= 64) return read();
    const request = read();
    reads.set(key, { at, request });
    const discard = () => {
      if (reads.get(key)?.request === request) reads.delete(key);
    };
    let retain = false;
    try {
      const reply = await request;
      retain = reusable && reply.status === 200 && /application\/json/i.test(reply.contentType)
        && reply.body.length <= 256 * 1024 && Date.now() - at < monitorWindowMs;
      return reply;
    } finally {
      if (retain) setTimeout(discard, Math.max(0, at + monitorWindowMs - Date.now())).unref();
      else discard();
    }
  };
  return { poll, invalidate: () => reads.clear() };
}
const uploadType = /^(multipart\/form-data;|(?:text\/plain|application\/octet-stream)(?:;|$))/i;
const controlStatus = /^\/bulletins\/[a-zA-Z0-9_-]+\/(playback|schedule)$/;
const queryFields = new Set(['page', 'search', 'pausedPage', 'id', 'rowId', 'beforeRowId', 'field', 'revision', 'from', 'to', 'limit', 'stamp', 'createRow', 'period', 'scope', 'action', 'review']);
// Only the server can identify the operator. Keep template fields inside values/row untouched.
const reservedCommandField = /^(?:actor|subject|userId|operatorName|operatorDisplayName|integrationOperatorName|integrationExpiresAt|x-newsroom-subject|x-newsroom-operator-name|x-command-expires-at)$/i;
const linkedIdentityError = { code: 'cg_identity_unavailable', error: 'تعذّر اعتماد حسابك في الجسر. اطلب من مسؤول المحطة مراجعة ربط حساب مدار وصلاحية مفتاح التكامل.' };
const errorMessages: Record<string, string> = {
  ticker_lock_pending: 'يوجد طلب تسليم قيد الانتظار. راجع حالة المسودة قبل إعادة الطلب.',
  ticker_stale: 'تغيّرت نسخة الشريط. راجع المسودة المحدّثة قبل المتابعة.',
  ticker_locked: 'المسودة محجوزة لمحرّر آخر. راجع حالة التسليم.',
  ticker_scheduled_readonly: 'المسودة المشتركة مجدولة. يقتصر تحريرها على المشرف.',
  integration_air_disabled: 'أوامر البث معطّلة في الجسر.',
  integration_key_scope: 'مفتاح الجسر لا يملك صلاحية هذا الإجراء.',
  live_timer_unverified: 'تعذّر التحقق من هوية المشهد الحالي لضبط المؤقّت.',
  live_timer_stale: 'تغيّر المشهد أو انتهت المراجعة. اقرأ الحالة وراجع المؤقّت من جديد.',
  live_timer_exit_capped: 'تتجاوز المدة موعد الإخفاء المسموح للمشهد الحالي.',
  cg_exit_timer_unavailable: 'مسار مؤقّت الخروج غير متاح على هذا الجسر. اطلب من مسؤول المحطة مراجعة إصدار الجسر ومسار التكامل.',
  live_timer_managed: 'الطبقة ضمن تشغيل يديره الجسر ولا تقبل مؤقّت خروج فرديًا.',
  live_timer_invalid: 'طلب مؤقّت الخروج غير صالح. أعد مراجعة المدة.',
  live_text_stale: 'تغيّر المشهد أو انتهت المراجعة. حدّث حالة العرض وأعد مراجعة النص.',
  live_text_conflict: 'تعذّر عزل حقول النص عن مشهد آخر. لم يطبّق الجسر التصحيح. تحقّق من الطبقات في الجسر ثم راجع التصحيح مجددًا.',
  live_text_unverified: 'تعذّر التحقق من المشهد الحالي لتعديل نصه.',
  live_text_invalid: 'راجع حقول النص وقيمها ثم أعد معاينة التعديل.',
  live_text_required: 'أحد حقول النص إلزامي. أكمله ثم أعد المعاينة.',
  live_text_too_long: 'تجاوز أحد الحقول الطول المسموح في القالب. اختصره ثم أعد المعاينة.',
  live_text_managed: 'المشهد ضمن تشغيل يديره الجسر ولا يقبل تصحيحًا فرديًا الآن.',
  live_text_busy: 'الطبقة مشغولة بعملية أخرى. انتظر ثم أعد فحص النص.',
  live_text_no_fields: 'لا يحتوي المشهد على حقول نصية قابلة للتصحيح.',
  live_text_refused: 'رفض محرك العرض تعديل النص. تحقّق من المشهد ثم أعد المراجعة.',
  layer_removal_stale: 'تغيّر المشهد أو انتهت المراجعة. حدّث حالة العرض وأعد مراجعة الإجراء.',
  layer_removal_unverified: 'تعذّر التحقق من المشهد الحالي.',
  layer_removal_ambiguous: 'تعذّر تحديد المشهد المقصود. راجع حالة العرض.',
  capture_disabled: 'التقاط خرج البث معطّل في الجسر.',
  capture_busy: 'هناك طلب التقاط قيد التنفيذ. انتظر ثم أعد المحاولة.',
  capture_capacity: 'بلغ الجسر الحد المتاح لطلبات الالتقاط. أعد المحاولة بعد قليل.',
  capture_actor_capacity: 'بلغ حسابك الحد المتاح لطلبات الالتقاط. أعد المحاولة بعد قليل.',
  capture_no_source: 'لا يوجد مصدر بث متاح للالتقاط.',
  capture_no_encoder: 'أداة التقاط الصورة غير متاحة في الجسر.',
  capture_bad_input: 'تعذّر قراءة مصدر البث لإجراء الالتقاط.',
  capture_start_failed: 'تعذّر بدء الالتقاط من خرج البث.',
  integration_expired: 'انتهت مهلة أمر البث قبل تنفيذه. حدّث الحالة وأعد المراجعة.',
  integration_expiry_invalid: 'رفض الجسر توقيت الأمر قبل التنفيذ. حدّث الحالة وأعد المعاينة. إذا تكرر الرفض، راجع مزامنة ساعة الجسر.',
};

const UNCERTAIN_TTL_MS = 24 * 3600_000;
const MAX_UNCERTAIN_ENTRIES = 500;

export function cgBridgeRouter(db: NewsroomDatabase, audit: Audit, transport = cgRequest, sync = new SyncService(db, db.dataDir)): Router {
  const router = Router();
  const monitor = urgentMonitor();
  const clock = new CgBridgeClock();
  const stationRevisions = new Map<string, symbol>();
  const uncertain = new Map<string, { token: symbol; at: number }>();
  const pending = new Set<string>();
  const readUncertain = (key: string) => {
    const entry = uncertain.get(key);
    if (!entry) return undefined;
    if (Date.now() - entry.at > UNCERTAIN_TTL_MS) {
      uncertain.delete(key);
      return undefined;
    }
    return entry.token;
  };
  const markUncertain = (key: string) => {
    const now = Date.now();
    for (const [k, entry] of uncertain) {
      if (now - entry.at > UNCERTAIN_TTL_MS) uncertain.delete(k);
    }
    uncertain.delete(key);
    uncertain.set(key, { token: Symbol(), at: now });
    while (uncertain.size > MAX_UNCERTAIN_ENTRIES) {
      const oldest = uncertain.keys().next().value;
      if (oldest === undefined) break;
      uncertain.delete(oldest);
    }
  };
  const settings = () => db.getRow('settings', 'singleton')?.d;
  const configs = (): Record<string, StationConfig> => JSON.parse(db.getMeta(metaKey) || '{}');
  const allowedStations = (auth: AuthContext) => {
    const config = settings();
    const scope = assignmentScope(auth.user, config).stations;
    return stationsOf(config).filter(station => scope.has(station.id) &&
      (capabilities(auth).canConfigure || moduleAllowed(auth, 'news', station.id)));
  };
  const chosen = (auth: AuthContext, id: string) => allowedStations(auth).find(station => station.id === id);
  const canReadHistory = (auth: AuthContext, id: string, rule: ReturnType<typeof reportOversight>) => capabilities(auth).canView &&
    auth.can('audit.view') && moduleAllowed(auth, 'news', id) && (!rule || (rule.active && rule.stations.includes(id)));
  const presentation = (config?: StationConfig) => ({
    url: config?.url ?? '', hasToken: !!config?.token, allowAir: config?.allowAir ?? false,
    modules: config?.modules ?? [...CG_MODULES], workCounting: config?.workCounting ?? defaultCgWorkCounting,
    identityMode: identityMode(config), captureEnabled: captureEnabled(config),
  });
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use('/work-review', cgWorkReviewRouter(db, sync));
  router.get('/', (req, res) => {
    const auth = req.auth!;
    const access = capabilities(auth);
    if (!access.canView && !access.canCapture) { res.json({ ...access, stations: [] }); return; }
    const saved = configs();
    const rule = reportOversight(db, auth, 'graphics');
    res.json({ ...access, externalSubject: externalSubject(auth.user), stations: allowedStations(auth).map(station => {
      const config = saved[station.id];
      return { id: station.id, name: station.name, configured: !!config?.token,
        allowAir: !!config?.allowAir && withinAirScope(auth.user, station.id), modules: access.canView ? (config?.modules ?? []) : [],
        identityMode: identityMode(config), captureEnabled: captureEnabled(config), canReadHistory: canReadHistory(auth, station.id, rule) };
    }) });
  });
  router.get('/:stationId/settings', (req, res) => {
    const auth = req.auth!;
    if (!capabilities(auth).canConfigure || !chosen(auth, req.params.stationId)) {
      res.status(403).json({ error: 'إعداد اتصال المحطة غير متاح لحسابك.' }); return;
    }
    res.json(presentation(configs()[req.params.stationId]));
  });
  router.put('/:stationId/settings', (req, res) => {
    const auth = req.auth!;
    const stationId = req.params.stationId;
    if (!capabilities(auth).canConfigure || !chosen(auth, stationId)) {
      res.status(403).json({ error: 'إعداد اتصال المحطة غير متاح لحسابك.' }); return;
    }
    const result = configInput.safeParse(req.body);
    const url = result.success ? cgOrigin(result.data.url) : undefined;
    if (!result.success || !url) {
      res.status(400).json({ error: 'أدخل عنوان HTTPS عامًا للجسر أو رابط API الأساسي للتكامل، ورمز API صالحًا.' }); return;
    }
    const saved = db.transaction(() => {
      const current = configs();
      const old = current[stationId];
      // Changing the destination must never forward an existing secret to a different host.
      const token = result.data.token ?? (old?.url === url ? old.token : undefined);
      if (!token) return undefined;
      const next = {
        ...result.data, url, token, modules: [...new Set(result.data.modules)],
        workCounting: result.data.workCounting ?? old?.workCounting ?? defaultCgWorkCounting,
        identityMode: result.data.identityMode ?? identityMode(old),
        captureEnabled: result.data.captureEnabled ?? old?.captureEnabled ?? ((result.data.identityMode ?? identityMode(old)) === 'service'),
      };
      db.setMeta(metaKey, JSON.stringify({ ...current, [stationId]: next }));
      return next;
    });
    if (!saved) { res.status(400).json({ error: 'أدخل رمز API عند إعداد الاتصال أو تغيير عنوان الجسر.' }); return; }
    monitor.invalidate();
    clock.clear(stationId);
    stationRevisions.set(stationId, Symbol());
    audit(auth.user, 'CG_SETTINGS', 'STATION', stationId, 'SECURITY',
      saved.allowAir ? 'حُفظ اتصال الجسر مع إتاحة أوامر البث' : 'حُفظ اتصال الجسر مع تعطيل أوامر البث', req.ip);
    res.json(presentation(saved));
  });
  router.post(['/:stationId/test', '/:stationId/test-proposed'], async (req, res) => {
    const auth = req.auth!;
    const stationId = req.params.stationId;
    if (typeof stationId !== 'string' || !capabilities(auth).canConfigure || !chosen(auth, stationId)) {
      res.status(403).json({ error: 'اختبار اتصال المحطة غير متاح لحسابك.' }); return;
    }
    const proposed = req.path.endsWith('/test-proposed');
    const stored = configs()[stationId];
    let config = stored;
    if (proposed) {
      const parsed = configInput.safeParse(req.body);
      const url = parsed.success && cgOrigin(parsed.data.url);
      if (!parsed.success || !url) { res.status(400).json({ error: 'راجع عنوان HTTPS والبيانات المقترحة.' }); return; }
      const token = parsed.data.token ?? (stored?.url === url ? stored.token : undefined);
      if (!token) { res.status(400).json({ error: 'يلزم رمز خاص بالوجهة المقترحة.' }); return; }
      config = { ...parsed.data, token, url, allowAir: false, identityMode: parsed.data.identityMode ?? identityMode(stored) };
    }
    if (!config) { res.status(409).json({ error: 'احفظ إعدادات الجسر أولًا.' }); return; }
    let status = 502;
    const subject = identityMode(config) === 'linked' ? externalSubject(auth.user) : undefined;
    const route = subject ? '/identity' : '/' + (config.modules[0] ?? 'urgent');
    try {
      const reply = await transport(config.url, config.token, route, '', undefined, undefined, undefined, { subject });
      if (reply.status === 200 && /application\/json/i.test(reply.contentType)) {
        const identity = JSON.parse(reply.body.toString('utf8'));
        status = !subject || identity?.subject === subject ? 200 : 424;
      } else if (reply.status < 500) status = 424;
    } catch { /* Report the connection error without exposing credentials. */ }
    audit(auth.user, 'CG_TEST', 'STATION', stationId, status === 200 ? 'INFO' : 'WARNING',
      (proposed ? 'فحص الاتصال المقترح · ' : 'فحص الاتصال المحفوظ · ') + status, req.ip);
    res.status(status).json(status === 200 ? { ok: true, connected: true } :
      subject && status === 424 ? linkedIdentityError : { error: 'تعذّر التحقق من الجسر. راجع واجهة التكامل ورمز API وصلاحيات حساب الجسر.' });
  });
  const observation = z.object({
    evidenceId: z.string().min(1).max(180).optional(),
    source: z.enum(['main', 'backup', 'recording']),
    decision: z.enum(['observed', 'absent', 'unresolved']),
    display: z.strictObject({ layer: z.int().nonnegative().max(2147483647),
      shownAt: z.iso.datetime(), hiddenAt: z.iso.datetime().optional() }).optional(),
  }).strict();
  const lastObservation = (id: string) => db.listAuditEntriesForTarget('CG_REVIEW', id, 1)[0]?.d;
  router.post('/:stationId/history/:id/observation', (req, res) => {
    const auth = req.auth!;
    const { stationId, id } = req.params;
    const rule = reportOversight(db, auth, 'graphics');
    if (!chosen(auth, stationId) || !canReadHistory(auth, stationId, rule) || !capabilities(auth).canAir || !withinAirScope(auth.user, stationId)) {
      res.status(403).json({ error: 'تحتاج صلاحية البث ومراجعة سجل المحطة.' }); return;
    }
    const entry = db.getRow('auditLogs', id)?.d;
    const stamp = entry?.cgHistory;
    if (entry?.actionType !== 'CG_COMMAND' || entry.stationId !== stationId || stamp?.stationId !== stationId ||
        (rule && !rule.allows(stationId, stamp.actorDepartmentId)) ||
        stamp.category !== 'send' || (stamp.outcome !== 'uncertain' && !cgDisplayCandidate(stamp, entry.targetId)) ||
        (entry.userId !== auth.user.id && !auth.can('audit.view_all'))) {
      res.status(404).json({ error: 'الأمر غير متاح للمراجعة.' }); return;
    }
    const parsed = observation.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'اختر مصدر التحقق ونتيجة المراجعة.' }); return; }
    if (lastObservation(id)) { res.status(409).json({ error: 'تمت مراجعة الأمر. حدّث السجل.' }); return; }
    const { evidenceId, source, decision, display } = parsed.data;
    if (display && (!cgDisplayCandidate(stamp, entry.targetId) || decision !== 'observed' || source === 'backup' ||
        !Number.isFinite(Date.parse(entry.timestamp)) || Date.parse(display.shownAt) < Date.parse(entry.timestamp) - 12000 ||
        Date.parse(display.shownAt) > Date.now() || (display.hiddenAt && (Date.parse(display.hiddenAt) > Date.now() ||
          Date.parse(display.hiddenAt) <= Date.parse(display.shownAt))))) {
      res.status(400).json({ error: 'راجع مصدر التحقق وتوقيت العرض والإخفاء للمادة على الطبقة نفسها.' }); return;
    }
    const capture = evidenceId ? db.getRow('auditLogs', evidenceId)?.d : null;
    if (evidenceId && (!capture || capture.actionType !== 'CG_COMMAND' || capture.stationId !== stationId ||
        capture.cgHistory?.stationId !== stationId || capture.cgHistory.category !== 'capture' ||
        (rule && !rule.allows(stationId, capture.cgHistory.actorDepartmentId)) ||
        capture.cgHistory.action !== 'read-file' || capture.cgHistory.outcome !== 'accepted' ||
        !capture.cgHistory.captureDigest || capture.timestamp < entry.timestamp ||
        (capture.userId !== auth.user.id && !auth.can('audit.view_all')))) {
      res.status(409).json({ error: 'لقطة التحقق غير متاحة لهذا الأمر أو تسبق وقت إرساله.' }); return;
    }
    const evidence = capture && { id: evidenceId, sha256: capture.cgHistory.captureDigest, at: capture.timestamp };
    audit(auth.user, 'CG_OBSERVATION', 'CG_REVIEW', id, 'SECURITY',
      [stationId, source, decision].join(' · '), undefined, { ...stamp, observation: { source, decision, display, ...(evidence && { evidence }) } });
    res.json({ ok: true });
  });
  router.get('/:stationId/history', (req, res) => {
    const auth = req.auth!;
    const stationId = req.params.stationId;
    const canReadAll = auth.can('audit.view_all');
    const canReadStation = auth.can('audit.view_station');
    const rule = reportOversight(db, auth, 'graphics');
    const canExport = auth.can('reports.export') && (!rule || rule.exportable);
    if (!chosen(auth, stationId) || !canReadHistory(auth, stationId, rule) || (req.query.output && !canExport)) {
      res.status(403).json({ error: 'سجل الجرافيك لهذه المحطة غير متاح لحسابك.' }); return;
    }
    const query = historyQuery.safeParse(req.query);
    if (!query.success || (query.data.from && query.data.to && query.data.from > query.data.to)) {
      res.status(400).json({ error: 'راجع نوع الإجراء أو نطاق التاريخ.' }); return;
    }
    const { category, from, to, limit, offset } = query.data;
    const settings = db.getRow('settings', 'singleton')?.d;
    const zone = query.data.basis === 'station' ? stationTimeZone(settings?.defaultTimezone) || 'UTC' : 'UTC';
    const actorScope = new Set([...assignmentScope(auth.user, settings).stations].filter(id => moduleAllowed(auth, 'news', id)));
    const stations = new Map(stationsOf(settings).map(station => [station.id, station.name]));
    const teams = new Map(departmentsOf(settings).map(team => [team.id, team.name]));
    const rows = db.listCgHistory({ stationId, actor: canReadAll ? null : auth.user.id, stationActivity: canReadStation ? 1 : 0, category: category ?? null,
      ...historyPeriod(from, to, zone), limit: limit + 1, offset }, rule ? {
        departments: [...teams.keys()].filter(id => rule.allows(stationId, id)), unattributed: rule.allows(stationId),
      } : undefined);
    const items: CgHistoryItem[] = rows.slice(0, limit).map(({ d }) => {
      const { actorStationId, actorDepartmentId } = d.cgHistory;
      const { identified, affiliation } = cgActorVisibility(auth, actorScope, stations.size, rule, d.userId, d.cgHistory);
      const reviewable = identified && d.cgHistory.category === 'send' &&
        (d.cgHistory.outcome === 'uncertain' || cgDisplayCandidate(d.cgHistory, d.targetId));
      const review = reviewable && lastObservation(d.id);
      return {
        id: d.id, stationId, actorName: identified ? d.userName : 'عضو الفريق', at: d.timestamp,
        ...(affiliation && { actorStationName: d.cgHistory.actorStationName || stations.get(actorStationId),
          actorDepartmentName: d.cgHistory.actorDepartmentName || teams.get(actorDepartmentId) }),
        ...(identified && d.cgHistory.captureDigest && { captureDigest: d.cgHistory.captureDigest }),
        action: d.cgHistory.action, category: d.cgHistory.category, entity: d.cgHistory.entity, outcome: d.cgHistory.outcome,
        targetId: identified && d.targetId !== stationId ? d.targetId : undefined,
        ...(reviewable && { canReview: !review && capabilities(auth).canAir && withinAirScope(auth.user, stationId) }),
        ...(review && { reviewed: { ...review.cgHistory.observation, at: review.timestamp,
          by: rule && review.userId !== auth.user.id ? 'مراجع مخوّل' : review.userName } }),
      };
    });
    res.json({ items, canExport, hasMore: rows.length > limit && offset + limit <= 10_000 });
  });
  router.all('/:stationId/*target', express.raw({
    type: req => uploadType.test(req.headers['content-type'] ?? ''),
    limit: '12mb',
  }), async (req, res) => {
    const auth = req.auth!;
    const stationId = req.params.stationId;
    const route = req.path.slice(stationId.length + 1);
    const module = cgModuleFor(route);
    const identity = route === '/identity';
    const capture = route.startsWith('/output/captures');
    const access = capabilities(auth);
    const body: Record<string, unknown> = req.body && !Buffer.isBuffer(req.body) && !Array.isArray(req.body) && typeof req.body === 'object'
      ? Object.fromEntries(Object.entries(req.body).filter(([key]) => !reservedCommandField.test(key))) : {};
    const command = cgCommandAccess(req.method, route, body);
    const canAccessRoute = access.canView || ((capture || identity) && access.canCapture);
    if (!canAccessRoute || (route.startsWith('/reports/') && !access.canEdit && !access.canConfigure)) {
      res.status(403).json({ error: 'صلاحياتك لا تسمح بفتح بيانات الجسر المطلوبة.' }); return;
    }
    if (!command || (!module && !identity && !capture)) { res.status(404).json({ error: 'عملية الجسر غير متاحة.' }); return; }
    if (!chosen(auth, stationId) || !moduleAllowed(auth, 'news', stationId)) {
      res.status(403).json({ error: 'هذه المحطة خارج نطاق صلاحياتك.' }); return;
    }
    const config = configs()[stationId];
    if (!config || (module && !config.modules.includes(module))) {
      res.status(409).json({ code: 'cg_unconfigured', error: 'اتصال هذه الوحدة غير مفعّل للمحطة.' }); return;
    }
    const subject = identityMode(config) === 'linked' ? externalSubject(auth.user) : undefined;
    const stationRevision = stationRevisions.get(stationId);
    if (identity && !subject) {
      res.status(409).json({ code: 'cg_identity_mode', error: 'تتوفّر هوية المشغّل بعد تفعيل ربط الحسابات في إعدادات المحطة.' }); return;
    }
    if (capture && (!captureEnabled(config) || !access.canCapture)) {
      res.status(403).json({ code: 'cg_capture_disabled', error: 'التقاط صورة البث غير متاح لهذا الحساب أو المحطة.' }); return;
    }
    const requestedCapture = capture && command === 'read' ? route.split('/')[3] : undefined;
    if (requestedCapture && !subject) {
      const receipt = req.get('X-NRCS-Capture') ?? '';
      const expected = serviceCaptureReceipt(config, stationId, auth.user.id, requestedCapture);
      if (!/^[a-f0-9]{64}$/.test(receipt) || !timingSafeEqual(Buffer.from(receipt, 'hex'), Buffer.from(expected, 'hex'))) {
        res.status(404).json({ code: 'not_found', error: 'اللقطة غير متاحة لهذا الحساب أو انتهت صلاحيتها.' }); return;
      }
    }
    if ((command === 'edit' && !access.canEdit) || (command === 'air' && (!access.canAir || !config.allowAir || !withinAirScope(auth.user, stationId)))) {
      res.status(403).json({ code: 'cg_air_disabled', error: command === 'air' ? 'أوامر البث غير متاحة لهذا الحساب أو المحطة.' : 'صلاحية تحرير الجسر مطلوبة.' }); return;
    }
    const airText = route.startsWith('/urgent/layers/') && route.endsWith('/text');
    if (airText && body.action !== 'inspect') {
      // Cinegy fingerprints the exact field names and values. An optional field
      // may be deliberately cleared, so never trim or drop empty strings here.
      const values = body.values && typeof body.values === 'object' && !Array.isArray(body.values)
        ? Object.values(body.values) : [];
      if (!values.length || values.length > 40 || values.some(value => typeof value !== 'string')) {
        res.status(400).json({ code: 'live_text_invalid', error: errorMessages.live_text_invalid }); return;
      }
      if (body.action === 'apply' && (typeof body.review !== 'string' || !body.review.trim())) {
        res.status(400).json({ code: 'live_text_stale', error: 'أعد معاينة النص للحصول على مراجعة صالحة.' }); return;
      }
    }
    const upload = cgUploads.has(route);
    const type = req.get('content-type') ?? '';
    if (upload && (!Buffer.isBuffer(req.body) || !uploadType.test(type))) {
      res.status(415).json({ error: 'صيغة رفع الملف غير مدعومة.' }); return;
    }
    const pendingKey = JSON.stringify([stationId, stateFor(route)]);
    const commandKey = JSON.stringify([stationId, stateFor(route), subject]);
    const uncertaintyBeforeRead = readUncertain(commandKey);
    if (command === 'air' && (uncertaintyBeforeRead || pending.has(pendingKey))) {
      res.status(409).json({ code: 'cg_verify_first', outcome: 'uncertain', error: 'حدّث حالة الجسر قبل إرسال أمر بث آخر.' }); return;
    }
    const query = new URLSearchParams();
    if (!identity && !capture) {
      for (const [key, value] of Object.entries(req.query)) {
        if (queryFields.has(key) && typeof value === 'string' && value.length <= 500) query.set(key, value);
      }
    }
    const action = typeof body.action === 'string' ? body.action : route.split('/').at(-1) ?? '';
    const file = isCgCaptureFile(route);
    const pathTarget = route.match(/^\/urgent\/layers\/(\d+)\//)?.[1] ?? (file ? route.split('/')[3] : undefined);
    const target = pathTarget ?? [body.id, body.itemId, body.runId].find(value => typeof value === 'string');
    const auditAction = Object.hasOwn(fixedAuditAction, route) ? fixedAuditAction[route] : file ? 'read-file' : action;
    const category = capture ? 'capture' : previewAction.test(auditAction) ? 'preview' : command === 'air' ? 'send' : 'edit';
    const entity = route.replace(/^\/urgent\/layers\/\d+(?=\/)/, '/urgent/layers')
      .replace(/^\/bulletins\/[a-zA-Z0-9_-]+(?=\/(playback|schedule)$)/, '/bulletins')
      .replace(/^\/output\/captures\/[a-fA-F0-9]{32}(?=\/file$)/, '/output/captures');
    let delivery: CgHistoryStamp['delivery'] = 'local';
    let operationId: string | undefined;
    const ref = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value) && value !== config.token
      ? (/^[a-zA-Z0-9_-]{1,24}$/.test(value) ? value : 'ref-' + createHash('sha256').update(value).digest('hex').slice(0, 16))
      : undefined;
    const selectedRefs = route === '/urgent/playback' && action === 'start-selected' && Array.isArray(body.selectedIds)
      ? [...new Set(body.selectedIds.slice(0, 100).map(ref).filter((id): id is string => !!id))] : undefined;
    const detail = (outcome: CgHistoryStamp['outcome'], id = target, captureDigest?: string) => {
      // Keep a small identifier or a digest, never a long opaque request value or bridge token.
      const targetId = (!capture && ref(id)) || stationId;
      try {
        audit(auth.user, 'CG_COMMAND', 'CG', targetId, command === 'air' || capture ? 'SECURITY' : 'INFO',
          [stationId, entity, auditAction, outcome].join(' · '), undefined, {
            stationId, category, entity, action: auditAction, outcome, delivery,
            ...(operationId && { operationId }), ...(captureDigest && { captureDigest }),
            ...(selectedRefs && { selectedRefs, selectionTruncated: Array.isArray(body.selectedIds) && body.selectedIds.length > 100 }),
          });
      } catch {
        // A logging failure is not an upstream failure. Never change success or replay a submitted command.
        console.warn('Graphics audit entry could not be stored');
      }
    };
    const operatorDisplayName = command === 'air' ? cgOperatorLabel(auth.user.fullName) : undefined;
    if (command === 'air') pending.add(pendingKey);
    const sent = command === 'read' || command === 'capture' ? undefined :
      upload ? req.body as Buffer : Buffer.from(JSON.stringify(body));
    const changesState = command === 'air' || (command === 'edit' && !previewAction.test(auditAction));
    if (changesState) monitor.invalidate();
    try {
      const confirmedAt = performance.now();
      let expiresAt = command === 'air' ? clock.deadline(stationId, config.url, confirmedAt) : undefined;
      if (command === 'air' && expiresAt === undefined) {
        // A dormant pane may have stopped polling. Only read the same module
        // as the same operator. The time spent here counts against the deadline.
        const check = module === 'urgent' ? '/urgent/on-air' : module === 'ticker' ? '/ticker/published' : '/bulletins';
        try {
          const sample = await transport(config.url, config.token, check, '', undefined, undefined, undefined, { subject });
          const actor = currentBusinessActor(db, { userId: auth.user.id, sessionId: auth.sessionId });
          const current = configs()[stationId];
          if (!actor?.can('cg.air') || !withinAirScope(actor.user, stationId) || !chosen(actor, stationId) || !moduleAllowed(actor, 'news', stationId)
            || !current?.allowAir || !module || !current.modules.includes(module) || current.url !== config.url
            || current.token !== config.token || identityMode(current) !== identityMode(config)
            || stationRevision !== stationRevisions.get(stationId)) {
            detail('rejected');
            res.status(403).json({ code: 'cg_air_disabled', error: 'تغيّر اتصال المحطة أو صلاحية البث. لم يُرسل الأمر.' });
            return;
          }
          const received = performance.now();
          if (sample.status === 200 && received - confirmedAt <= 3000) {
            clock.observe(stationId, config.url, sample.bridgeTimeMs, confirmedAt, received);
            const deadline = clock.deadline(stationId, config.url, received);
            if (deadline !== undefined) expiresAt = deadline - Math.ceil(received - confirmedAt);
          }
        } catch { /* No air request has been made. */ }
        if (expiresAt === undefined) {
          detail('rejected');
          res.status(409).json({ code: 'cg_clock_stale', error: 'لم يُرسل الأمر. حدّث حالة الجسر ثم افتح مراجعة جديدة للتحقق من التوقيت.' });
          return;
        }
      }
      const send = async () => {
        const started = performance.now();
        delivery = 'sent';
        const response = await transport(config.url, config.token, route, query.toString(), sent, upload ? type : undefined, expiresAt, {
          subject,
          ...(operatorDisplayName && { operatorDisplayName }),
          ...(command === 'capture' && { method: 'POST' }),
        });
        // Record once per actual network response, never on a shared poll hit.
        if (response.status >= 200 && response.status < 300 && stationRevision === stationRevisions.get(stationId)) {
          clock.observe(stationId, config.url, response.bridgeTimeMs, started);
        }
        return response;
      };
      const polling = command === 'read' && req.get('X-Madar-Monitor') === 'urgent' && urgentMonitorRoutes.has(route)
        && !uncertaintyBeforeRead && !pending.size
        && [...query.keys()].every(key => route === '/urgent' && (key === 'page' || key === 'search'));
      const reusable = !subject && (route === '/urgent' || route === '/urgent/on-air');
      const reply = polling ? await monitor.poll(createHash('sha256').update(JSON.stringify([
        stationId, config.url, config.token, subject, route, query.toString(), reusable ? null : [auth.user.id, auth.sessionId],
      ])).digest('hex'), reusable, send) : await send();
      if (reply.status === 429) {
        if (command !== 'read' || file) detail('rejected');
        res.status(429).json({ code: 'cg_busy', error: 'الجسر مشغول لكثرة الطلبات. انتظر قليلًا ثم حدّث الحالة.' });
        return;
      }
      if (subject && reply.status === 401) {
        if (command !== 'read' || file) detail('rejected');
        res.status(424).json(linkedIdentityError); return;
      }
      if (!identity && !capture && !airText && reply.status === 204) {
        if (command !== 'read') detail('accepted');
        res.sendStatus(204); return;
      }
      const successful = reply.status >= 200 && reply.status < 300;
      if (file && successful) {
        if (reply.status !== 200 || !/^image\/jpeg(?:;|$)/i.test(reply.contentType) ||
            reply.body.length < 4 || !reply.body.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
          detail('rejected');
          res.status(502).json({ code: 'cg_capture_invalid', error: 'تعذّر عرض اللقطة لأن الجسر لم يُرجع صورة JPEG سليمة.' }); return;
        }
        detail('accepted', target, createHash('sha256').update(reply.body).digest('hex'));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.type('jpeg').send(reply.body); return;
      }
      if (successful && /^image\/(png|jpeg|webp|gif|bmp)(?:;|$)/i.test(reply.contentType) && route === '/bulletins/preview-image') {
        res.setHeader('Content-Type', reply.contentType);
        res.send(reply.body); return;
      }
      const json = /application\/json/i.test(reply.contentType) ? JSON.parse(reply.body.toString('utf8')) : null;
      // Correlate retries only with the bridge's operation identifier. Never use the
      // request body's review token, title, time window or a client-provided ID.
      if (command === 'air' && typeof json?.operationId === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(json.operationId)) {
        operationId = createHash('sha256').update(json.operationId).digest('hex');
      }
      const unconfirmedText = airText && command === 'air' && json?.accepted !== true;
      if (!successful || !json || unconfirmedText) {
        // Cinegy's ErrorResponse carries the machine code in "error". Older adapters use "code".
        const upstreamCode = [json?.code, json?.error].find((value): value is string =>
          typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(value));
        const timerUnavailable = route.endsWith('/exit-timer') && [404, 405].includes(reply.status) && !upstreamCode;
        const code = upstreamCode ?? (timerUnavailable ? 'cg_exit_timer_unavailable' : 'cg_bridge_error');
        const translated = Object.hasOwn(errorMessages, code) ? errorMessages[code] : undefined;
        const ambiguous = command !== 'read' && ((successful && (!json || unconfirmedText)) ||
          (reply.status >= 500 && (command !== 'capture' || !translated)));
        if (ambiguous && command === 'air') markUncertain(commandKey);
        if (command !== 'read' || file) detail(ambiguous ? 'uncertain' : 'rejected');
        res.status(ambiguous || reply.status < 400 || reply.status >= 500 ? 502 : reply.status === 401 ? 424 : reply.status).json({ ...json, code,
          ...(ambiguous && { outcome: 'uncertain' }),
          error: ambiguous ? 'النتيجة قيد التحقق. حدّث حالة الجسر قبل المحاولة التالية.' :
            capture && (code === 'integration_key_scope' || reply.status === 401) ? 'راجع مفتاح التكامل في الجسر وتحقق من منحه صلاحية التقاط خرج البث.' :
            command === 'capture' && reply.status === 404 ? 'مسار التقاط خرج البث غير متاح في الجسر. تحقّق من تشغيل Cinegy 9.1.29 أو أحدث.' :
            capture && reply.status === 404 ? 'اللقطة غير متاحة لهذا الحساب أو انتهت صلاحيتها.' :
            translated || 'رفض الجسر العملية. راجع الحالة والصلاحيات ثم أعد المراجعة.',
        }); return;
      }
      if (identity && json.subject !== subject) {
        res.status(424).json(linkedIdentityError); return;
      }
      if (command === 'read' && uncertaintyBeforeRead && uncertain.get(commandKey)?.token === uncertaintyBeforeRead &&
          !pending.has(pendingKey) && (stateReads.has(route) || controlStatus.test(route))) uncertain.delete(commandKey);
      if (command === 'capture') {
        if (typeof json.id !== 'string' || !captureIdPattern.test(json.id)) {
          detail('rejected');
          res.status(502).json({ code: 'cg_capture_invalid', error: 'تعذّر التحقق من معرّف اللقطة الذي أعاده الجسر.' }); return;
        }
        detail('accepted');
        const captureReceipt = subject ? undefined : serviceCaptureReceipt(config, stationId, auth.user.id, json.id);
        res.status(reply.status).json({ ...json, captureReceipt }); return;
      }
      if (command !== 'read') {
        const rejected = json?.ok === false || json?.accepted === false;
        try {
          const evidence = rejected ? undefined : cgWorkEvidenceInput(stationId, route, action, body, json, new Date());
          if (evidence) await sync.runBusiness(auth, { kind: 'cgWork', input: evidence }, req.ip);
        }
        catch {
          // The command may already be on air. Never report a failed remote command on a local write failure.
          detail('accepted');
          res.json({ ...json, workLogWarning: 'أكد الجسر العملية وتعذّر توثيقها محليًا.' });
          return;
        }
        detail(rejected ? 'rejected' : 'accepted');
      }
      // The browser may have a third clock. Anchor freshness and countdowns
      // to this same station without altering scene timestamps or review IDs.
      if (route === '/urgent/on-air') {
        res.json({ ...json, bridgeNowMs: clock.time(stationId, config.url) });
        return;
      }
      res.json(json);
    } catch {
      if (command === 'air') markUncertain(commandKey);
      if (command !== 'read' || file) detail('uncertain');
      res.status(502).json(command === 'read' ? { code: 'cg_unavailable', error: 'تعذّر الاتصال بجسر الجرافيك.' } :
        { code: 'cg_uncertain', outcome: 'uncertain', error: 'النتيجة قيد التحقق. حدّث حالة الجسر قبل المحاولة التالية.' });
    } finally {
      if (changesState) monitor.invalidate();
      if (command === 'air') pending.delete(pendingKey);
    }
  });
  return router;
}
