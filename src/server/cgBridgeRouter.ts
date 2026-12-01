import express, { Router } from 'express';
import { z } from 'zod';
import { assignmentScope } from '../shared/assignmentScope';
import { stationsOf } from '../shared/stations';
import type { User } from '../types';
import type { AuthContext } from './auth';
import { cgCommandAccess, cgModuleFor, cgUploads, CG_MODULES } from './cgBridgeContract';
import { cgOrigin, cgRequest } from './cgBridgeHttp';
import { cgWorkReviewRouter } from './cgWorkReview';
import { defaultCgWorkCounting, recordCgWork } from './cgWorkLog';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';

const metaKey = 'integrations.cg.credentials';
const configInput = z.object({
  url: z.url().max(500),
  token: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  allowAir: z.boolean(),
  workCounting: z.object({ mode: z.enum(['automatic', 'manual']), urgentThreshold: z.number().int().min(1).max(100), tickerCounts: z.boolean(), bulletinCounts: z.boolean().optional() }).optional(),
  modules: z.array(z.enum(CG_MODULES)).max(CG_MODULES.length),
}).strict();
type CgConfig = z.infer<typeof configInput>;
type StationConfig = CgConfig & { token: string };
type Audit = (actor: User, action: string, entity: string, id: string, severity: string, details: string, ip?: string) => void;

function capabilities(auth: AuthContext) {
  const canConfigure = auth.can('system.settings');
  const canAir = auth.can('cg.air');
  const canEdit = auth.can('cg.edit') || canAir;
  return { canConfigure, canEdit, canAir, canView: auth.can('cg.view') || canEdit || canConfigure };
}

const stateFor = (route: string) => {
  if (route === '/urgent/manual' || route.startsWith('/urgent/layers/')) return 'urgent-manual';
  if (route === '/urgent/playback') return 'urgent-playback';
  if (route === '/urgent/timing') return 'urgent-timing';
  if (route.startsWith('/bulletins/') && route.endsWith('/playback')) return 'bulletin-playback';
  if (route.startsWith('/bulletins/') && route.endsWith('/schedule')) return 'bulletin-schedule';
  if (route.startsWith('/bulletins/after-urgent/')) return 'bulletin-schedule';
  if (route.startsWith('/bulletins/management/')) return 'bulletin-library';
  if (route === '/bulletins') return 'bulletin-library';
  return 'ticker';
};
const stateReads = new Set(['/urgent/manual', '/urgent/playback', '/urgent/timing', '/bulletins', '/ticker/published']);
const uploadType = /^(multipart\/form-data;|(?:text\/plain|application\/octet-stream)(?:;|$))/i;
const controlStatus = /^\/bulletins\/[a-zA-Z0-9_-]+\/(playback|schedule)$/;
const queryFields = new Set(['page', 'search', 'pausedPage', 'id', 'rowId', 'field', 'revision', 'from', 'to', 'actor', 'limit', 'stamp', 'createRow', 'period', 'scope', 'action', 'review']);
const errorMessages: Record<string, string> = {
  integration_air_disabled: 'أوامر البث معطّلة في الجسر.',
  integration_key_scope: 'مفتاح الجسر لا يملك صلاحية هذا الإجراء.',
  live_timer_unverified: 'تعذّر التحقق من هوية المشهد الحالي لضبط المؤقّت.',
  live_timer_stale: 'تغيّر المشهد أو انتهت المراجعة. اقرأ الحالة وراجع المؤقّت من جديد.',
  live_timer_exit_capped: 'تتجاوز المدة موعد الإخفاء المسموح للمشهد الحالي.',
  integration_expired: 'انتهت مهلة أمر البث قبل تنفيذه. حدّث الحالة وأعد المراجعة.',
  integration_expiry_invalid: 'تعذّر اعتماد مهلة الأمر. تحقق من تزامن وقت الخادمين.',
};

export function cgBridgeRouter(db: NewsroomDatabase, audit: Audit, transport = cgRequest, changed: () => void = () => {}): Router {
  const router = Router();
  const uncertain = new Set<string>();
  const pending = new Set<string>();
  const settings = () => db.getRow('settings', 'singleton')?.d;
  const configs = (): Record<string, StationConfig> => JSON.parse(db.getMeta(metaKey) || '{}');
  const allowedStations = (auth: AuthContext) => {
    const config = settings();
    const scope = assignmentScope(auth.user, config).stations;
    return stationsOf(config).filter(station => scope.has(station.id) &&
      (capabilities(auth).canConfigure || moduleAllowed(auth, 'news', station.id)));
  };
  const chosen = (auth: AuthContext, id: string) => allowedStations(auth).find(station => station.id === id);
  const presentation = (config?: StationConfig) => config
    ? { url: config.url, hasToken: !!config.token, allowAir: config.allowAir, modules: config.modules, workCounting: config.workCounting ?? defaultCgWorkCounting }
    : { url: '', hasToken: false, allowAir: false, modules: [...CG_MODULES], workCounting: defaultCgWorkCounting };
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use('/work-review', cgWorkReviewRouter(db, audit, changed));
  router.get('/', (req, res) => {
    const auth = req.auth!;
    const access = capabilities(auth);
    if (!access.canView) { res.json({ ...access, stations: [] }); return; }
    const saved = configs();
    res.json({ ...access, stations: allowedStations(auth).map(station => {
      const config = saved[station.id];
      const origin = config?.token && access.canAir ? cgOrigin(config.url) : undefined;
      return { id: station.id, name: station.name, configured: !!config?.token,
        allowAir: config?.allowAir ?? false, modules: config?.modules ?? [],
        ...(origin && { bridgeLiveUrl: new URL('/live', origin).href }) };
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
      const next = { ...result.data, url, token, modules: [...new Set(result.data.modules)], workCounting: result.data.workCounting ?? old?.workCounting ?? defaultCgWorkCounting };
      db.setMeta(metaKey, JSON.stringify({ ...current, [stationId]: next }));
      return next;
    });
    if (!saved) { res.status(400).json({ error: 'أدخل رمز API عند إعداد الاتصال أو تغيير عنوان الجسر.' }); return; }
    audit(auth.user, 'CG_SETTINGS', 'STATION', stationId, 'SECURITY',
      saved.allowAir ? 'حُفظ اتصال الجسر مع إتاحة أوامر البث' : 'حُفظ اتصال الجسر مع تعطيل أوامر البث', req.ip);
    res.json(presentation(saved));
  });
  router.post('/:stationId/test', async (req, res) => {
    const auth = req.auth!;
    const stationId = req.params.stationId;
    if (!capabilities(auth).canConfigure || !chosen(auth, stationId)) {
      res.status(403).json({ error: 'اختبار اتصال المحطة غير متاح لحسابك.' }); return;
    }
    const config = configs()[stationId];
    if (!config) { res.status(409).json({ error: 'احفظ إعدادات الجسر أولًا.' }); return; }
    let status = 502;
    try {
      const module = config.modules[0] ?? 'urgent';
      const reply = await transport(config.url, config.token, '/' + module, '');
      if (reply.status === 200 && /application\/json/i.test(reply.contentType)) {
        JSON.parse(reply.body.toString('utf8'));
        status = 200;
      } else if (reply.status < 500) status = 424;
    } catch { /* Report the connection error without exposing credentials. */ }
    audit(auth.user, 'CG_TEST', 'STATION', stationId, status === 200 ? 'INFO' : 'WARNING', 'اختبار اتصال جسر الجرافيك: ' + status, req.ip);
    res.status(status).json(status === 200 ? { ok: true, connected: true } : { error: 'تعذّر التحقق من الجسر. راجع واجهة التكامل ورمز API وصلاحيات حساب الجسر.' });
  });
  router.all('/:stationId/*target', express.raw({
    type: req => uploadType.test(req.headers['content-type'] ?? ''),
    limit: '12mb',
  }), async (req, res) => {
    const auth = req.auth!;
    const stationId = req.params.stationId;
    const route = req.path.slice(stationId.length + 1);
    const module = cgModuleFor(route);
    const access = capabilities(auth);
    const body: Record<string, unknown> = req.body && !Buffer.isBuffer(req.body) && !Array.isArray(req.body) && typeof req.body === 'object' ? req.body : {};
    const command = cgCommandAccess(req.method, route, body);
    if (!access.canView || (route.startsWith('/reports/') && !access.canEdit && !access.canConfigure)) {
      res.status(403).json({ error: 'صلاحياتك لا تسمح بفتح بيانات الجسر المطلوبة.' }); return;
    }
    if (!module || !command) { res.status(404).json({ error: 'عملية الجسر غير متاحة.' }); return; }
    if (!chosen(auth, stationId) || !moduleAllowed(auth, 'news', stationId)) {
      res.status(403).json({ error: 'هذه المحطة خارج نطاق صلاحياتك.' }); return;
    }
    const config = configs()[stationId];
    if (!config || !config.modules.includes(module)) {
      res.status(409).json({ code: 'cg_unconfigured', error: 'اتصال هذه الوحدة غير مفعّل للمحطة.' }); return;
    }
    if ((command === 'edit' && !access.canEdit) || (command === 'air' && (!access.canAir || !config.allowAir))) {
      res.status(403).json({ code: 'cg_air_disabled', error: command === 'air' ? 'أوامر البث غير متاحة لهذا الحساب أو المحطة.' : 'صلاحية تحرير الجسر مطلوبة.' }); return;
    }
    const upload = cgUploads.has(route);
    const type = req.get('content-type') ?? '';
    if (upload && (!Buffer.isBuffer(req.body) || !uploadType.test(type))) {
      res.status(415).json({ error: 'صيغة رفع الملف غير مدعومة.' }); return;
    }
    const commandKey = stationId + ':' + stateFor(route);
    if (command === 'air' && (uncertain.has(commandKey) || pending.has(commandKey))) {
      res.status(409).json({ code: 'cg_verify_first', outcome: 'uncertain', error: 'حدّث حالة الجسر قبل إرسال أمر بث آخر.' }); return;
    }
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query)) {
      if (queryFields.has(key) && typeof value === 'string' && value.length <= 500) query.set(key, value);
    }
    const action = typeof body.action === 'string' ? body.action : route.split('/').at(-1) ?? '';
    const target = typeof body.id === 'string' ? body.id : typeof body.itemId === 'string' ? body.itemId : stationId;
    const safeTarget = /^[a-zA-Z0-9_-]{1,160}$/.test(target) ? target : stationId;
    const detail = (result: string) => audit(auth.user, 'CG_COMMAND', 'CG', safeTarget,
      command === 'air' ? 'SECURITY' : 'INFO', [stationId, route, action, result].join(' · '), req.ip);
    if (command === 'air') pending.add(commandKey);
    const sent = command === 'read' ? undefined : upload ? req.body as Buffer : Buffer.from(JSON.stringify(body));
    try {
      const reply = await transport(config.url, config.token, route, query.toString(), sent, upload ? type : undefined,
        command === 'air' ? Date.now() + 10_000 : undefined);
      if (reply.status === 204) {
        if (command !== 'read') detail('204');
        res.sendStatus(204); return;
      }
      const successful = reply.status >= 200 && reply.status < 300;
      if (successful && /^image\/(png|jpeg|webp|gif|bmp)(?:;|$)/i.test(reply.contentType) && route === '/bulletins/preview-image') {
        res.setHeader('Content-Type', reply.contentType);
        res.send(reply.body); return;
      }
      const json = /application\/json/i.test(reply.contentType) ? JSON.parse(reply.body.toString('utf8')) : null;
      if (!successful || !json) {
        const code = typeof json?.code === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(json.code) ? json.code : 'cg_bridge_error';
        const ambiguous = command !== 'read' && (reply.status >= 500 || (successful && !json));
        if (ambiguous && command === 'air') uncertain.add(commandKey);
        if (command !== 'read') detail(ambiguous ? 'unconfirmed' : String(reply.status));
        res.status(ambiguous || reply.status < 400 || reply.status >= 500 ? 502 : reply.status === 401 ? 424 : reply.status).json({ ...json, code,
          ...(ambiguous && { outcome: 'uncertain' }),
          error: ambiguous ? 'النتيجة قيد التحقق. حدّث حالة الجسر قبل المحاولة التالية.' : errorMessages[code] || 'رفض الجسر العملية. راجع الحالة والصلاحيات ثم أعد المراجعة.',
        }); return;
      }
      if (command === 'read' && !pending.has(commandKey) && (stateReads.has(route) || controlStatus.test(route))) uncertain.delete(commandKey);
      if (command !== 'read') {
        try {
          const revision = db.currentRev();
          recordCgWork(db, auth.user, stationId, route, action, body, json, new Date(), config.workCounting);
          if (db.currentRev() !== revision) changed();
        }
        catch {
          // The command may already be on air. Never report a failed remote command on a local write failure.
          detail('confirmed; local work record could not be saved');
          res.json({ ...json, workLogWarning: 'أكد الجسر العملية وتعذّر توثيقها محليًا.' });
          return;
        }
        detail(String(reply.status));
      }
      res.json(json);
    } catch {
      if (command === 'air') uncertain.add(commandKey);
      if (command !== 'read') detail('unconfirmed');
      res.status(502).json(command === 'read' ? { code: 'cg_unavailable', error: 'تعذّر الاتصال بجسر الجرافيك.' } :
        { code: 'cg_uncertain', outcome: 'uncertain', error: 'النتيجة قيد التحقق. حدّث حالة الجسر قبل المحاولة التالية.' });
    } finally {
      if (command === 'air') pending.delete(commandKey);
    }
  });
  return router;
}
