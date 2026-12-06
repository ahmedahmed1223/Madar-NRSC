import { readAccountSecurityPolicy } from './accountSecurity';
import { Router, type Request, type Response, type NextFunction, type RequestHandler } from 'express';
import path from 'node:path';
import { createReadStream, promises as fs } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { User } from '../types';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import type { CollectionName } from '../shared/collections';
import { APP_VERSION } from '../shared/releaseVersion';
import { newId } from '../shared/ids';
import { buildAuthContext, hashPassword, markTemporaryPassword, requirePermission, validatePasswordStrength, verifyPassword } from './auth';
import { verifyTotp } from './totp';
import { DEMO_COLLECTIONS, demoInventory, demoUsersPresent, removeDemoData, seedDatabase } from './seed';
import { logger, getRecentErrors, errorJournalHealth } from './logger';
import { backupStatus } from './databaseDiagnostics';
import { withBackupSource, databaseOperationLock, DatabaseOperationBusy, rehearseBackup } from './databaseRecovery';
import { DatabaseMaintenanceBusy } from './databaseMaintenance';
import { DatabaseConfirmations, ConfirmationFailures } from './databaseConfirmation';
import { reconcileBackupIncidents } from './backupIncidents';
import { BackupDestinationRequired, createFullBackup } from './backupDelivery';
import { listAllBackupFiles, primaryBackupReadiness, primaryBackupTarget, readPrimaryBackup, withPrimaryBackupStaging } from './primaryBackupStorage';
import { databaseEngineStatus, readDatabaseEngineState, scheduleDatabaseEngine } from './databaseEngineState';
import { initializeTrashRetention } from './retention';
import { createRateLimiter } from './rateLimit';
import { permissionsWorkspaceRouter } from './permissionsWorkspace';

type ApiRequest = Request<Record<string, string>>;
type AsyncHandler = (req: ApiRequest, res: Response, next: NextFunction) => Promise<unknown>;
const wrap = (fn: AsyncHandler): RequestHandler => (req, res, next) => { void fn(req as ApiRequest, res, next).catch(next); };
type AuditWriter = (actor: Pick<User, 'id' | 'fullName' | 'role'> | null,
  actionType: string, targetEntity: string, targetId: string, severity: string, details: string, ip?: string) => void;

/** Database operations keep their per-app confirmation tokens, locks and live access checks. */
export function databaseAdministrationRouter(options: {
  db: NewsroomDatabase;
  config: AppConfig;
  audit: AuditWriter;
  HttpError: new (status: number, message: string, code?: string) => Error;
  broadcastActive: () => boolean;
  isDraining: () => boolean;
  changed: () => void;
}) {
  const app = Router();
  const { db, config, audit, HttpError, broadcastActive, isDraining, changed } = options;
  const dbAdmin = requirePermission('system.database_manage');
  const safetyDatabaseSnapshot = async () => {
    const target = primaryBackupTarget(db);
    if (target === 'none') {
      // A retained backup can predate newer writes; it cannot replace the safety snapshot.
      throw new HttpError(409, 'اختر وجهة للنسخ الاحتياطي لحفظ الكتابات الحالية قبل إجراء العملية', 'BACKUP_DESTINATION_REQUIRED');
    }
    return target === 'local' ? db.createBackup('prerestore', config.backupRetention) : createFullBackup(db, config, 'prerestore');
  };
  const requireBackupFile = (fileName: string) => {
    if (!readPrimaryBackup(db.dataDir, fileName)) db.backupFilePath(fileName);
  };
  const adminBackupStatus = async () => ({ ...backupStatus(db, config.backupIntervalHours, config), ...await primaryBackupReadiness(db, config) });
  const checkBackupIncidents = async () => {
    try {
      await reconcileBackupIncidents(db, backupStatus(db, config.backupIntervalHours, config));
      changed();
    } catch { logger.warn('backup incident notifications unavailable'); }
  };
  const confirmations = new DatabaseConfirmations();
  const confirmationFailures = new ConfirmationFailures();
  const currentDatabaseActor = (req: Request) => {
    const auth = req.auth!;
    const session = db.getSession(auth.sessionId);
    const user = db.getRow('users', auth.user.id)?.d as User | undefined;
    if (!session || Date.parse(session.expiresAt) <= Date.now() || !user || user.isActive === false || user.deletedAt) throw new HttpError(401, 'انتهت صلاحية الجلسة');
    const current = buildAuthContext(db, user, auth.sessionId);
    if (!current.can('system.database_manage')) throw new HttpError(403, 'ليس لديك صلاحية إدارة قاعدة البيانات');
    return current;
  };
  const requireAirEnded = (req: Request, operation = 'الاستعادة أو إعادة التهيئة') => {
    if (broadcastActive()) throw new HttpError(409, `توجد جلسة بث نشطة؛ أنهِ جميع جلسات الهواء قبل ${operation}`, 'AIR_ACTIVE');
    if (req.body?.localAirEnded !== true) throw new HttpError(400, 'أكد انتهاء جلسات الهواء المحلية غير المتصلة أيضاً', 'LOCAL_AIR_CONFIRMATION');
  };
  const authorizeDestructive = (req: Request, action: 'restore' | 'reset', sha256?: string) => {
    const auth = currentDatabaseActor(req);
    const token = req.body?.confirmationToken;
    if (typeof token !== 'string' || !token) throw new HttpError(401, 'أعد تأكيد هويتك لإتمام العملية', 'CONFIRMATION_REQUIRED');
    requireAirEnded(req);
    if (!confirmations.consume(token, { actorId: auth.user.id, sessionId: auth.sessionId, action, sha256 })) throw new HttpError(401, 'انتهى التأكيد أو تغيرت النسخة؛ أعد تأكيد هويتك', 'CONFIRMATION_INVALID');
  };
  app.post('/api/v1/db/confirm-operation', dbAdmin, wrap(async (req, res) => {
    const action = req.body?.action;
    if (!['restore', 'reset', 'download', 'export'].includes(action)) throw new HttpError(400, 'نوع العملية غير صالح');
    if (action === 'reset' && !config.allowDbReset) throw new HttpError(403, 'إعادة التهيئة معطلة على الخادم', 'DISABLED');
    const initial = currentDatabaseActor(req);
    const keys = [`actor:${initial.user.id}`, `ip:${req.ip}`];
    if (confirmationFailures.blocked(keys)) throw new HttpError(429, 'محاولات تأكيد كثيرة؛ حاول بعد 15 دقيقة', 'RATE_LIMITED');
    const cred = db.getCredentials(initial.user.id);
    const password = typeof req.body?.password === 'string' && req.body.password.length <= 200 ? req.body.password : '';
    const valid = cred && password && await verifyPassword(password, cred.passwordHash);
    const auth = currentDatabaseActor(req);
    const currentCred = db.getCredentials(auth.user.id);
    let counter: number | null = null;
    if (valid && currentCred?.totpEnabled && currentCred.totpSecret) counter = verifyTotp(currentCred.totpSecret, String(req.body?.totp || ''), currentCred.totpLastCounter);
    if (!valid || !currentCred || currentCred.passwordHash !== cred?.passwordHash ||
        confirmationFailures.blocked(keys) || (currentCred.totpEnabled && (counter === null || !db.consumeTotp(currentCred, counter)))) {
      confirmationFailures.record(keys);
      audit(auth.user, 'DB_CONFIRM_FAILED', 'DATABASE', 'newsroom', 'SECURITY', 'فشل تأكيد هوية مدير قاعدة البيانات', req.ip);
      throw new HttpError(401, 'تعذر تأكيد الهوية؛ تحقق من كلمة المرور ورمز المصادقة إن كان مفعلاً', 'CONFIRMATION_AUTH_FAILED');
    }
    let sha256: string | undefined;
    let target: string | undefined;
    if (action === 'restore') {
      if (typeof req.body?.fileName !== 'string') throw new HttpError(400, 'اسم النسخة مطلوب');
      try { sha256 = (await db.verifyBackup(req.body.fileName)).sha256; }
      catch { throw new HttpError(400, 'تعذر التحقق من النسخة المختارة'); }
    }
    if (action === 'download') {
      if (typeof req.body?.fileName !== 'string') throw new HttpError(400, 'اسم النسخة مطلوب');
      try { requireBackupFile(req.body.fileName); } catch { throw new HttpError(400, 'اسم النسخة غير صالح أو ملفها غير موجود'); }
      target = req.body.fileName;
    }
    currentDatabaseActor(req);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: confirmations.issue({ actorId: auth.user.id, sessionId: auth.sessionId, action, sha256, target }) });
  }));
  const databaseWork = async <T,>(work: () => Promise<T>): Promise<T> => {
    try { return await databaseOperationLock(db).run(work); }
    catch (error) {
      if (error instanceof DatabaseOperationBusy) throw new HttpError(409, 'عملية قاعدة بيانات أخرى قيد التنفيذ؛ حاول بعد انتهائها', 'DATABASE_BUSY');
      throw error;
    }
  };
  const exclusiveDatabaseWork = async (work: () => Promise<void>) => {
    try { await db.maintenance.exclusive(work); }
    catch (error) {
      if (error instanceof DatabaseMaintenanceBusy) throw new HttpError(409, 'لم تنتهِ العمليات الجارية؛ أعد المحاولة بعد اكتمال الحفظ والرفع', 'DATABASE_BUSY');
      throw error;
    }
  };

  app.post('/api/v1/db/backups/rehearse', dbAdmin, wrap(async (req, res) => {
    const fileName = req.body?.fileName;
    if (typeof fileName !== 'string') throw new HttpError(400, 'اسم النسخة مطلوب');
    const result = await databaseWork(async () => {
      try { return await rehearseBackup(db, fileName, path.join(config.dataDir, 'rehearsals')); }
      catch { throw new HttpError(400, 'تعذرت تجربة الاستعادة؛ تحقق من سلامة النسخة وتوافق إصدارها'); }
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: result });
  }));
  app.get('/api/v1/db/errors', dbAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: getRecentErrors() });
  });
  app.get('/api/v1/db/backup-status', dbAdmin, wrap(async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: await adminBackupStatus() });
  }));
  app.get('/api/v1/db/diagnostics', dbAdmin, wrap(async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: { version: APP_VERSION, generatedAt: new Date().toISOString(),
      journalHealth: errorJournalHealth(),
      uptimeSeconds: Math.floor(process.uptime()), ready: !isDraining() && db.isHealthy(),
      backup: await adminBackupStatus(), errors: getRecentErrors() } });
  }));
  app.post('/api/v1/db/backups/verify', dbAdmin, wrap(async (req, res) => {
    try {
      if (typeof req.body?.fileName !== 'string') throw new Error();
      const data = await db.verifyBackup(req.body.fileName);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, data });
    } catch { throw new HttpError(400, 'تعذر التحقق: النسخة غير موجودة أو تالفة أو غير متوافقة'); }
  }));
  /** A file holding every password hash and 2FA secret leaves the server only after the identity is confirmed again. */
  const requireDownloadConfirmation = (req: Request, action: 'download' | 'export', target?: string) => {
    const auth = currentDatabaseActor(req);
    const token = req.body?.confirmationToken;
    if (typeof token !== 'string' || !token) throw new HttpError(401, 'أعد تأكيد هويتك قبل التنزيل', 'CONFIRMATION_REQUIRED');
    if (!confirmations.consume(token, { actorId: auth.user.id, sessionId: auth.sessionId, action, target })) throw new HttpError(401, 'انتهى التأكيد؛ أعد تأكيد هويتك', 'CONFIRMATION_INVALID');
    return auth;
  };
  app.post('/api/v1/db/backups/download', dbAdmin, wrap(async (req, res) => {
    const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName : '';
    try { requireBackupFile(fileName); }
    catch { throw new HttpError(400, 'اسم النسخة غير صالح أو ملفها غير موجود'); }
    const auth = requireDownloadConfirmation(req, 'download', fileName);
    try {
      await withBackupSource(db, fileName, async source => {
        currentDatabaseActor(req);
        audit(auth.user, 'DB_BACKUP_DOWNLOAD', 'DATABASE', fileName, 'SECURITY', `تنزيل ملف النسخة الاحتياطية ${fileName}`, req.ip);
        res.setHeader('Cache-Control', 'no-store');
        await new Promise<void>((resolve, reject) => res.download(source, fileName, { dotfiles: 'allow' }, error => error ? reject(error) : resolve()));
      });
    } catch (error) {
      if (res.headersSent || error instanceof HttpError) throw error;
      throw new HttpError(400, 'تعذر قراءة نسخة قاعدة البيانات من وجهة التخزين');
    }
  }));

  app.get('/api/v1/db/stats', dbAdmin, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: { ...db.stats(), sqlConsoleEnabled: config.enableSqlConsole, resetEnabled: config.allowDbReset,
        confirmationTotpRequired: db.getCredentials(req.auth!.user.id)?.totpEnabled === true },
    });
  });

  app.get('/api/v1/db/engine', dbAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: databaseEngineStatus(readDatabaseEngineState(db.dataDir, config.database), config.database) });
  });

  app.post('/api/v1/db/engine', dbAdmin, (req, res) => {
    const engine = req.body?.engine;
    if (engine !== 'sqlite' && engine !== 'postgresql') throw new HttpError(400, 'اختر محرك قاعدة بيانات صالحًا');
    if (engine === 'postgresql' && !config.database.postgresUrl) throw new HttpError(409, 'اضبط رابط اتصال PostgreSQL في إعدادات الخادم');
    if (engine !== db.engine) requireAirEnded(req, 'تبديل محرك القاعدة');
    const data = scheduleDatabaseEngine(db.dataDir, config.database, engine);
    audit(req.auth!.user, 'DB_ENGINE_SCHEDULED', 'DATABASE', engine, 'SECURITY',
      data.pending ? 'جدولة التبديل بين محركات قاعدة البيانات عند التشغيل القادم' : 'إلغاء التبديل المجدول لمحرك قاعدة البيانات', req.ip);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data });
  });

  app.post('/api/v1/db/export', dbAdmin, wrap(async (req, res) => {
    requireDownloadConfirmation(req, 'export');
    await databaseWork(() => withPrimaryBackupStaging(db.dataDir, async directory => {
      const file = path.join(directory, 'database.sqlite');
      await db.writeSnapshotFile(file);
      if (res.destroyed) return;
      const { size } = await fs.stat(file);
      const actor = currentDatabaseActor(req);
      audit(actor.user, 'DB_EXPORT', 'DATABASE', 'newsroom', 'SECURITY', 'تنزيل نسخة كاملة من قاعدة البيانات', req.ip);
      res.setHeader('Content-Type', 'application/x-sqlite3');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="newsroom_${new Date().toISOString().slice(0, 10)}.sqlite"`);
      res.setHeader('Content-Length', size);
      await pipeline(createReadStream(file), res);
    }));
  }));

  const queryLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 30,
    key: req => req.auth!.user.id,
    message: 'استعلامات كثيرة؛ انتظر دقيقة قبل المحاولة مجدداً.',
  });

  let consoleRunning = false;
  app.post('/api/v1/db/query', dbAdmin, queryLimiter, wrap(async (req, res) => {
    if (!config.enableSqlConsole) throw new HttpError(403, 'وحدة استعلامات SQL معطلة في بيئة الإنتاج (ENABLE_SQL_CONSOLE)', 'DISABLED');
    if (broadcastActive()) throw new HttpError(409, 'توجد جلسة بث نشطة؛ أوقفها قبل تشغيل الاستعلامات الثقيلة', 'AIR_ACTIVE');
    const query = req.body?.query;
    if (typeof query !== 'string' || !query.trim()) throw new HttpError(400, 'نص الاستعلام مطلوب');
    if (query.length > 16_000) throw new HttpError(400, 'نص الاستعلام أطول من الحد المسموح.');
    if (consoleRunning) throw new HttpError(429, 'يوجد استعلام إداري قيد التنفيذ', 'DATABASE_BUSY');
    consoleRunning = true;
    try {
      const result = await db.maintenance.background(() => db.runReadOnlyQuery(query));
      if (!result) throw new HttpError(503, 'قاعدة البيانات تحت الصيانة', 'DATABASE_MAINTENANCE');
      if (res.destroyed) return;
      const actor = currentDatabaseActor(req);
      audit(actor.user, 'DB_QUERY', 'DATABASE', 'newsroom', 'SECURITY', `استعلام قراءة إداري · ${result.rowCount} صف`, req.ip);
      res.json({ success: true, data: result });
    } catch (err: any) {
      if (err instanceof HttpError) throw err;
      if (res.destroyed) return;
      const actor = currentDatabaseActor(req);
      audit(actor.user, 'DB_QUERY_FAILED', 'DATABASE', 'newsroom', 'WARNING', 'تعذّر استعلام القراءة الإداري', req.ip);
      res.json({
        success: false,
        data: { columns: ['Error'], values: [[err.message]], rowCount: 0, executionTimeMs: 0, error: err.message },
      });
    } finally { consoleRunning = false; }
  }));

  app.post(
    '/api/v1/db/reset',
    dbAdmin,
    wrap(async (req, res) => {
      if (!config.allowDbReset) throw new HttpError(403, 'إعادة تهيئة قاعدة البيانات معطلة في بيئة الإنتاج (ALLOW_DB_RESET)', 'DISABLED');
      try {
        await databaseWork(async () => {
          authorizeDestructive(req, 'reset');
          await exclusiveDatabaseWork(async () => {
            currentDatabaseActor(req); requireAirEnded(req);
            await safetyDatabaseSnapshot();
            currentDatabaseActor(req); requireAirEnded(req);
            db.deleteCollections(DEMO_COLLECTIONS.map(([c]) => c) as CollectionName[]);
            db.setMeta('demo_seeded', '0');
            db.setMeta('demo_removed', '0');
            await seedDatabase(db, config);
          });
        });
      } catch (error) {
        try { audit(req.auth!.user, 'DB_RESET_FAILED', 'DATABASE', 'newsroom', 'SECURITY', 'تعذر إتمام إعادة تهيئة القاعدة', req.ip); }
        catch { logger.warn('database operation audit unavailable'); }
        if (error instanceof HttpError) throw error;
        throw new HttpError(500, 'تعذرت إعادة التهيئة؛ لم يؤكد الخادم اكتمال العملية');
      }
      audit(req.auth!.user, 'DB_RESET', 'DATABASE', 'newsroom', 'SECURITY', 'إعادة تهيئة بيانات المحتوى', req.ip);
      changed();
      res.json({ success: true, message: 'تمت إعادة تهيئة قاعدة البيانات بنجاح', data: db.stats() });
    })
  );

  // Demo data: what is left of it, and removing it for good.
  app.post('/api/v1/admin/setup/administrator', requirePermission('system.settings'), requirePermission('users.create'), requirePermission('users.manage_roles_permissions'), wrap(async (req, res) => {
    const actor = req.auth!.user;
    const { role, password } = req.body || {};
    if (actor.role !== 'SUPER_ADMIN' && actor.role !== 'ADMIN') throw new HttpError(403, 'يتطلب إنشاء مسؤول حساب إدارة');
    if (role !== 'ADMIN' && role !== 'SUPER_ADMIN') throw new HttpError(400, 'حدد دور المسؤول');
    if (role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') throw new HttpError(403, 'يتطلب إنشاء مدير عام صلاحية مدير عام');
    const fullName = typeof req.body.fullName === 'string' ? req.body.fullName.trim() : '';
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!fullName || fullName.length > 120 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'أدخل اسم المسؤول وبريداً إلكترونياً صالحاً');
    const security = readAccountSecurityPolicy(db, config);
    const weak = validatePasswordStrength(password, security);
    if (weak) throw new HttpError(400, weak);
    const hash = await hashPassword(password);
    const id = newId('usr');
    db.transaction(() => {
      if (db.findUserIdByEmail(email) || db.getCredentialsByEmail(email)) throw new HttpError(409, 'البريد الإلكتروني مستخدم لحساب آخر');
      const user: User = { id, fullName, email, role, avatarUrl: '/icon.svg', jobTitle: 'مسؤول النظام', department: 'غرفة التحرير', departmentId: 'newsroom', isActive: true, createdAt: new Date().toISOString() };
      db.writeRow('users', id, user, db.positionBounds('users').max + 1, actor.id);
      db.setPassword(id, email, hash, true);
      markTemporaryPassword(db, id, security.temporaryHours);
      audit(actor, 'USER_CREATED', 'USER', id, 'SECURITY', `إنشاء حساب مسؤول من معالج الإعداد (${role})`, req.ip);
    });
    changed();
    res.status(201).json({ success: true, row: db.getRow('users', id) });
  }));

  app.post('/api/v1/admin/setup/review-shown', requirePermission('system.settings'), (req, res) => {
    const id = req.body?.id;
    if (typeof id !== 'string' || !id) throw new HttpError(400, 'معرّف مراجعة الإعداد مطلوب');
    db.transaction(() => {
      if (db.getMeta('setup_review') === id) db.setMeta('setup_review', '');
    });
    res.json({ success: true });
  });

  app.use('/api/v1/admin/permissions', permissionsWorkspaceRouter(db));

  app.get('/api/v1/admin/demo-data', requirePermission('system.settings'), (req, res) => {
    const inventory = demoInventory(db);
    res.json({
      success: true,
      data: {
        counts: Object.fromEntries(Object.entries(inventory).map(([c, ids]) => [c, ids!.length])),
        users: req.auth!.can('users.suspend_delete') ? demoUsersPresent(db, req.auth!.user.id) : [],
        removed: db.getMeta('demo_removed') === '1',
      },
    });
  });

  app.post(
    '/api/v1/admin/demo-data/remove',
    requirePermission('system.settings'),
    wrap(async (req, res) => {
      if (req.body?.confirm !== 'حذف') throw new HttpError(400, 'اكتب كلمة «حذف» للتأكيد');
      if (req.body?.includeUsers === true && !req.auth!.can('users.suspend_delete')) throw new HttpError(403, 'يتطلب حذف الحسابات التجريبية صلاحية حذف المستخدمين');
      const removed = await databaseWork(async () => {
        await safetyDatabaseSnapshot();
        return removeDemoData(db, { includeUsers: req.body?.includeUsers === true, actingUserId: req.auth!.user.id });
      });
      const total = Object.values(removed).reduce((a, b) => a + b, 0);
      audit(req.auth!.user, 'DEMO_DATA_REMOVED', 'DATABASE', 'newsroom', 'SECURITY', `حذف البيانات التجريبية (${total} سجلاً)`, req.ip);
      changed();
      res.json({ success: true, data: { removed, total, setupReviewId: total ? db.getMeta('setup_review') : undefined } });
    })
  );

  app.get('/api/v1/db/backups', dbAdmin, (_req, res) => {
    res.json({ success: true, data: listAllBackupFiles(db) });
  });

  app.post(
    '/api/v1/db/backups',
    dbAdmin,
    wrap(async (req, res) => {
      // The same full backup as the schedule: database snapshot + uploads + SHA-256 manifest (+ external copies).
      let full;
      try { full = await databaseWork(() => createFullBackup(db, config)); }
      catch (error) {
        if (error instanceof HttpError) throw error;
        if (error instanceof BackupDestinationRequired) throw new HttpError(409, 'اختر وجهة التخزين الأساسي للنسخ الاحتياطية قبل إنشاء نسخة جديدة', error.code);
        logger.error('manual backup failed', { error: String((error as Error)?.message || error) });
        await checkBackupIncidents();
        audit(req.auth!.user, 'DB_BACKUP_FAILED', 'DATABASE', 'newsroom', 'WARNING', 'تعذر إكمال النسخة الاحتياطية الكاملة (القاعدة والملفات)', req.ip);
        throw new HttpError(500, 'فشل إنشاء النسخة الاحتياطية الكاملة؛ تحقق من مساحة القرص وصلاحيات التخزين والوجهة الخارجية');
      }
      await checkBackupIncidents();
      const backup = full.file;
      audit(req.auth!.user, 'DB_BACKUP', 'DATABASE', backup.fileName, 'INFO', `نسخة احتياطية كاملة ${backup.fileName}: القاعدة و${full.uploads} ملفاً مع ملخص SHA-256${config.backupDirectory ? '، ونسخة في المجلد الخارجي' : ''}${config.backupRemote ? '، ونسخة سحابية' : ''}`, req.ip);
      res.json({ success: true, message: full.filesKeptElsewhere
        ? 'تم حفظ نسخة القاعدة والملفات المتاحة، وتبقى الملفات المرجعية في وجهاتها الأصلية'
        : 'تم إنشاء نسخة احتياطية كاملة بنجاح',
        data: { ...backup, uploads: full.uploads, target: full.target, filesKeptElsewhere: full.filesKeptElsewhere } });
    })
  );

  app.post(
    '/api/v1/db/backups/restore',
    dbAdmin,
    wrap(async (req, res) => {
      const fileName = req.body?.fileName;
      if (typeof fileName !== 'string' || !fileName) throw new HttpError(400, 'اسم ملف النسخة الاحتياطية مطلوب');
      const actor = req.auth!.user;
      try {
        await databaseWork(async () => {
          if (typeof req.body?.confirmationToken !== 'string') throw new HttpError(401, 'أعد تأكيد هويتك لإتمام العملية', 'CONFIRMATION_REQUIRED');
          let sha256: string;
          try { sha256 = (await db.verifyBackup(fileName)).sha256; }
          catch { throw new HttpError(400, 'تعذر التحقق من النسخة المختارة'); }
          authorizeDestructive(req, 'restore', sha256);
          await exclusiveDatabaseWork(async () => {
            const recheck = () => { currentDatabaseActor(req); requireAirEnded(req); };
            recheck();
            await db.restoreBackup(fileName, config.backupRetention, sha256, recheck, safetyDatabaseSnapshot);
            initializeTrashRetention(db);
          });
        });
      } catch (err: any) {
        try { audit(actor, 'DB_RESTORE_FAILED', 'DATABASE', 'newsroom', 'SECURITY', 'تعذر إتمام استعادة القاعدة', req.ip); }
        catch { logger.warn('database operation audit unavailable'); }
        if (err instanceof HttpError) throw err;
        throw new HttpError(400, 'تعذرت استعادة النسخة الاحتياطية');
      }
      audit(actor, 'DB_RESTORE', 'DATABASE', fileName, 'SECURITY', `استعادة قاعدة البيانات من ${fileName}`, req.ip);
      changed();
      res.json({ success: true, message: 'تمت استعادة النسخة الاحتياطية بنجاح', data: db.stats() });
    })
  );

  return app;
}
