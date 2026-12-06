import { Router, type Request, type Response, type NextFunction, type RequestHandler } from 'express';
import type { User } from '../types';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import type { SyncService } from './sync';
import { changeBus } from './changeBus';
import { randomInt } from 'node:crypto';
import { ACCOUNT_SECURITY_KEY, readAccountSecurityPolicy } from './accountSecurity';
import { parseAccountSecurityPolicy, passwordRulesFromPolicy } from '../shared/accountSecurity';
import { temporaryPassword } from '../shared/passwords';
import { stationGroupsOf, stationScope, stationsOf } from '../shared/stations';
import { newId } from '../shared/ids';
import { sanitizeDateSettings } from '../shared/dateFormat';
import { resolveColorPalette } from '../shared/appearancePalette';
import { createDemoAccountReader } from './seed';
import { createFirstAdministrator, loginSetupMode } from './loginSetup';
import { createRateLimiter } from './rateLimit';
import { generateTotpSecret, otpauthUrl, verifyTotp } from './totp';
import { departmentsOf } from '../shared/departments';
import { accountSecurityAdminError } from './permissionChanges';
import {
  buildAuthContext, clearSessionCookie, getDummyHash,
  hashPassword, loadRoles, markTemporaryPassword, tempPasswordKey, temporaryPasswordExpired, newSessionToken,
  refreshOfflineWorkLogSessionCookie, requireAuth, requirePermission, sessionIdFromToken, setSessionCookie,
  validatePasswordStrength, verifyPassword,
} from './auth';

type ApiRequest = Request<Record<string, string>>;
type AsyncHandler = (req: ApiRequest, res: Response, next: NextFunction) => Promise<unknown>;
const wrap = (fn: AsyncHandler): RequestHandler => (req, res, next) => { void fn(req as ApiRequest, res, next).catch(next); };
type AuditWriter = (actor: Pick<User, 'id' | 'fullName' | 'role'> | null,
  actionType: string, targetEntity: string, targetId: string, severity: string, details: string, ip?: string) => void;

/** Authentication/account endpoints; outer app keeps CSRF, session and password-change guards. */
export function authenticationRouter(options: {
  db: NewsroomDatabase;
  config: AppConfig;
  sync: Pick<SyncService, 'createAccount'>;
  audit: AuditWriter;
  loginIpLimiter: RequestHandler;
  loginAccountLimiter: RequestHandler;
  HttpError: new (status: number, message: string, code?: string) => Error;
  changed: () => void;
  maxSessions: number;
}) {
  const app = Router();
  const { db, config, sync, audit, loginIpLimiter, loginAccountLimiter, HttpError, changed, maxSessions } = options;
  const policy = () => readAccountSecurityPolicy(db, config);
  const publicUser = (user: User, mustChangePassword: boolean, permissions: string[]) => ({
    user,
    mustChangePassword,
    permissions,
    passwordRules: passwordRulesFromPolicy(policy()),
    setupReviewId: permissions.includes('system.settings') ? db.getMeta('setup_review') || undefined : undefined,
  });

  app.post(
    '/api/v1/auth/login',
    loginIpLimiter,
    loginAccountLimiter,
    wrap(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!email || !password) throw new HttpError(400, 'البريد الإلكتروني وكلمة المرور مطلوبان');

      const cred = db.getCredentialsByEmail(email);
      const invalid = new HttpError(401, 'البريد الإلكتروني أو كلمة المرور غير صحيحة', 'INVALID_CREDENTIALS');
      if (!cred) {
        await verifyPassword(password, await getDummyHash());
        throw invalid;
      }
      const remaining = cred.lockedUntil ? Date.parse(cred.lockedUntil) - Date.now() : 0;
      if (remaining > 0) {
        res.setHeader('Retry-After', String(Math.ceil(remaining / 1000)));
        throw new HttpError(423, 'تم قفل الحساب مؤقتاً بسبب محاولات دخول فاشلة متكررة. أعد المحاولة بعد ' +
          Math.ceil(remaining / 60000) + ' دقيقة أو راجع مدير النظام.', 'LOCKED');
      }
      const loginPolicy = policy();
      const ok = await verifyPassword(password, cred.passwordHash);
      const user = db.getRow('users', cred.userId)?.d as User | undefined;
      if (!ok) {
        db.recordFailedLogin(cred.userId, loginPolicy.maxAttempts, loginPolicy.lockMinutes * 60000);
        audit(user ?? null, 'LOGIN_FAILED', 'USER', cred.userId, 'SECURITY', `محاولة دخول فاشلة للحساب ${email}`, req.ip);
        throw invalid;
      }
      if (!user || user.isActive === false || user.deletedAt) throw new HttpError(403, 'الحساب موقوف، يرجى مراجعة مدير النظام', 'INACTIVE');
      if (cred.mustChangePassword && temporaryPasswordExpired(db, cred.userId)) {
        audit(user, 'LOGIN_FAILED', 'USER', cred.userId, 'SECURITY', `كلمة مرور مؤقتة منتهية الصلاحية للحساب ${email}`, req.ip);
        throw new HttpError(401, 'انتهت صلاحية كلمة المرور المؤقتة؛ اطلب من مدير النظام إصدار كلمة جديدة', 'TEMP_PASSWORD_EXPIRED');
      }

      if (cred.totpEnabled && cred.totpSecret) {
        const code = typeof req.body?.totp === 'string' ? req.body.totp : '';
        if (!code) throw new HttpError(401, 'أدخل رمز التحقق من تطبيق المصادقة', 'TOTP_REQUIRED');
        const counter = verifyTotp(cred.totpSecret, code, cred.totpLastCounter);
        if (counter === null) {
          db.recordFailedLogin(cred.userId, loginPolicy.maxAttempts, loginPolicy.lockMinutes * 60000);
          audit(user, 'LOGIN_FAILED', 'USER', cred.userId, 'SECURITY', `رمز تحقق ثنائي خاطئ للحساب ${email}`, req.ip);
          throw new HttpError(401, 'رمز التحقق غير صحيح أو مستخدم مسبقاً', 'TOTP_INVALID');
        }
        db.setTotpLastCounter(cred.userId, counter);
      }

      db.resetFailedLogins(cred.userId);
      const token = newSessionToken();
      const remembered = req.body?.rememberMe === true && !cred.mustChangePassword;
      const ttl = remembered ? config.rememberSessionTtlMs : config.sessionTtlMs;
      const session = db.createSession(sessionIdFromToken(token), user.id, ttl, req.ip, req.get('user-agent'));
      // At most maxSessions devices: the least recently used sign-ins are ended.
      db.listSessions(new Date().toISOString()).filter((s) => s.userId === user.id && s.id !== session.id).slice(maxSessions - 1).forEach((s) => {
        db.deleteSession(s.id);
        changeBus.emit('session-revoked', { userId: user.id, sessionId: s.id });
      });
      const updatedUser = { ...user, lastLogin: new Date().toISOString() };
      db.writeRow('users', user.id, updatedUser, db.getRow('users', user.id)!.p, user.id);
      audit(user, 'LOGIN', 'USER', user.id, 'INFO', `تسجيل دخول ناجح: ${user.fullName}`, req.ip);
      setSessionCookie(res, token, config, remembered ? ttl : undefined);
      refreshOfflineWorkLogSessionCookie(req, res, config, cred.mustChangePassword ? undefined : session, remembered);
      const ctx = buildAuthContext(db, updatedUser, session.id);
      res.json({ success: true, ...publicUser(updatedUser, cred.mustChangePassword, ctx.permissions), trashRetentionDays: config.retention.trashDays });
    })
  );

  app.post('/api/v1/auth/logout', (req, res) => {
    if (req.auth) {
      db.deleteSession(req.auth.sessionId);
      changeBus.emit('session-revoked', { userId: req.auth.user.id, sessionId: req.auth.sessionId });
      audit(req.auth.user, 'LOGOUT', 'USER', req.auth.user.id, 'INFO', `تسجيل خروج: ${req.auth.user.fullName}`, req.ip);
    }
    clearSessionCookie(res, config);
    refreshOfflineWorkLogSessionCookie(req, res, config, undefined);
    res.json({ success: true });
  });

  const demoAccounts = createDemoAccountReader(db, config.demoUserPassword);
  app.get('/api/v1/auth/setup', wrap(async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const mode = await loginSetupMode(db, config, async () => (await demoAccounts()).some((user) => user.canStartSetup));
    res.json({ success: true, data: { mode } });
  }));

  const setupLimiter = createRateLimiter({
    windowMs: 15 * 60_000,
    max: 10,
    key: (req) => `setup:${req.ip}`,
    message: 'محاولات إعداد كثيرة من هذا العنوان، يرجى الانتظار 15 دقيقة',
  });
  app.post('/api/v1/auth/setup/administrator', setupLimiter, wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const result = await createFirstAdministrator(db, config, req.body, (user) => {
      audit(user, 'USER_CREATED', 'USER', user.id, 'SECURITY', 'إنشاء حساب المسؤول الأول', req.ip);
    });
    if ('error' in result) throw new HttpError(result.status, result.error);
    res.status(result.status).json({ success: true });
  }));

  // Demo installations only: which accounts can be tried (never listed when demo data is off or removed).
  app.get('/api/v1/auth/demo-accounts', wrap(async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const accounts = config.seedDemoData ? await demoAccounts() : [];
    res.json({ success: true, data: accounts.length ? { password: config.demoUserPassword, accounts } : { accounts } });
  }));

  /** Public: the station's name, time zone and date/time conventions (clock on the sign-in screen). */
  app.get('/api/v1/auth/station', (_req, res) => {
    const settings = (db.getRow('settings', 'singleton')?.d as any) || {};
    res.setHeader('Cache-Control', 'no-cache');
    res.json({
      success: true,
      data: {
        organizationName: typeof settings.organizationName === 'string' ? settings.organizationName : '',
        defaultTimezone: typeof settings.defaultTimezone === 'string' ? settings.defaultTimezone : '',
        dateTime: sanitizeDateSettings(settings.dateTime),
        colorPalette: resolveColorPalette(settings.colorPalette),
      },
    });
  });

  app.get('/api/v1/auth/me', (req, res, next) => {
    // The sign-in screen asks with ?optional=1: «nobody signed in» is an answer, not an error (no 401 in the console).
    if (!req.auth && req.query.optional === '1') {
      res.setHeader('Cache-Control', 'no-store');
      refreshOfflineWorkLogSessionCookie(req, res, config, undefined);
      return res.json({ success: true, user: null });
    }
    next();
  }, requireAuth, (req, res) => {
    const cred = db.getCredentials(req.auth!.user.id);
    res.setHeader('Cache-Control', 'no-store');
    if (req.get('X-NRCS-Client') === 'web') {
      refreshOfflineWorkLogSessionCookie(req, res, config, cred?.mustChangePassword ? undefined : db.getSession(req.auth!.sessionId) ?? undefined);
    }
    res.json({ success: true, ...publicUser(req.auth!.user, !!cred?.mustChangePassword, req.auth!.permissions), trashRetentionDays: config.retention.trashDays });
  });

  const accountSecurityLimiter = createRateLimiter({
    windowMs: 5 * 60_000,
    max: 12,
    key: req => req.auth!.user.id,
    message: 'محاولات كثيرة لتغيير إعدادات الأمان. حاول بعد بضع دقائق.',
  });

  app.post(
    '/api/v1/auth/change-password',
    requireAuth,
    accountSecurityLimiter,
    wrap(async (req, res) => {
      const { currentPassword, newPassword } = req.body ?? {};
      const user = req.auth!.user;
      const cred = db.getCredentials(user.id);
      if (!cred || typeof currentPassword !== 'string' || !(await verifyPassword(currentPassword, cred.passwordHash))) {
        throw new HttpError(400, 'كلمة المرور الحالية غير صحيحة');
      }
      const weak = validatePasswordStrength(newPassword, policy());
      if (weak) throw new HttpError(400, weak);
      if (newPassword === currentPassword) throw new HttpError(400, 'يجب أن تختلف كلمة المرور الجديدة عن الحالية');
      db.setPassword(user.id, cred.email, await hashPassword(newPassword), false);
      markTemporaryPassword(db, user.id, 0);
      db.deleteUserSessions(user.id, req.auth!.sessionId);
      changeBus.emit('session-revoked', { userId: user.id, exceptSessionId: req.auth!.sessionId });
      audit(user, 'PASSWORD_CHANGE', 'USER', user.id, 'SECURITY', `قام ${user.fullName} بتغيير كلمة المرور`, req.ip);
      res.json({ success: true });
    })
  );

  app.post('/api/v1/users', requirePermission('users.create'), wrap(async (req, res) => {
    const input = req.body?.user;
    const password = req.body?.password;
    const security = policy();
    const weak = validatePasswordStrength(password, security);
    if (weak) throw new HttpError(400, weak);
    const fullName = typeof input?.fullName === 'string' ? input.fullName.trim() : '';
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (!fullName || fullName.length > 120 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'أدخل اسماً وبريداً إلكترونياً صالحاً');
    const hash = await hashPassword(password);
    if (db.findUserIdByEmail(email) || db.getCredentialsByEmail(email)) throw new HttpError(409, 'البريد الإلكتروني مستخدم لحساب آخر');
    const id = newId('usr');
    const profile: Record<string, unknown> = {
      id, fullName, email, role: input.role || 'JOURNALIST', avatarUrl: '/avatar.svg', createdAt: new Date().toISOString(), isActive: true,
    };
    for (const key of ['fullNameEn', 'phone', 'customRoleId', 'workflowRoles', 'workflowDelegations', 'jobTitle', 'departmentId', 'department', 'stationId', 'managedStationIds', 'managedGroupIds', 'staffId', 'bio', 'customPermissions', 'isActive']) {
      if (Object.hasOwn(input, key)) profile[key] = input[key];
    }
    const result = sync.createAccount(req.auth!, id, profile, () => {
      if (db.getCredentialsByEmail(email)) throw new HttpError(409, 'البريد الإلكتروني مستخدم لحساب آخر');
      db.setPassword(id, email, hash, true);
      markTemporaryPassword(db, id, security.temporaryHours);
    }, req.ip);
    if (result.ok === false) throw new HttpError(result.code === 'FORBIDDEN' ? 403 : result.code === 'CONFLICT' ? 409 : 400, result.message || 'تعذر إنشاء الحساب');
    res.status(201).json({ success: true, row: result.row });
  }));

  const canAccessPolicy = [requirePermission('system.settings'), requirePermission('users.manage_roles_permissions')];
  const sendPolicy = (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ policy: policy(), attemptLimit: Math.min(20, config.loginRateLimitPer15Min) });
  };
  app.get('/api/v1/admin/account-security/policy', ...canAccessPolicy, sendPolicy);
  app.put('/api/v1/admin/account-security/policy', ...canAccessPolicy, (req, res) => {
    const next = parseAccountSecurityPolicy(req.body);
    if (!next || next.maxAttempts > config.loginRateLimitPer15Min) throw new HttpError(400, 'راجع الحدود المسموح بها لسياسة تسجيل الدخول.');
    db.setMeta(ACCOUNT_SECURITY_KEY, JSON.stringify(next));
    audit(req.auth!.user, 'ACCOUNT_SECURITY_POLICY_UPDATE', 'SETTINGS', 'account-security', 'SECURITY',
      'تحديث سياسة الدخول وكلمات المرور', req.ip);
    sendPolicy(req, res);
  });

  const manageableAccount = (req: ApiRequest) => {
    const target = db.getRow('users', req.params.id)?.d as User | undefined;
    if (!target || target.deletedAt) throw new HttpError(404, 'المستخدم غير موجود');
    const actor = req.auth!;
    const settings = db.getRow('settings', 'singleton')?.d;
    const denied = accountSecurityAdminError(actor, target, loadRoles(db), departmentsOf(settings));
    if (denied) throw new HttpError(403, denied);
    const scoped = actor.user.stationId || actor.user.managedStationIds?.length || actor.user.managedGroupIds?.length;
    if (actor.user.role !== 'SUPER_ADMIN' && actor.user.role !== 'ADMIN' && scoped && target.id !== actor.user.id &&
      (!target.stationId || !stationScope(stationsOf(settings), actor.user, stationGroupsOf(settings)).has(target.stationId))) {
      throw new HttpError(403, 'هذا الحساب خارج نطاق محطاتك.');
    }
    return target;
  };

  app.get('/api/v1/users/:id/security', requirePermission('users.view'), (req: ApiRequest, res) => {
    const auth = req.auth!;
    if (!auth.can('users.suspend_delete') && !auth.can('users.create')) throw new HttpError(403, 'صلاحياتك لا تسمح بإدارة أمان الحسابات.');
    const target = manageableAccount(req);
    const cred = db.getCredentials(target.id);
    const lockedUntil = cred?.lockedUntil && Date.parse(cred.lockedUntil) > Date.now() ? cred.lockedUntil : null;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      lockedUntil, failedAttempts: cred?.failedAttempts ?? 0,
      hasPassword: Boolean(cred), mustChangePassword: Boolean(cred?.mustChangePassword),
      temporaryExpiresAt: cred?.mustChangePassword ? db.getMeta(tempPasswordKey(target.id)) || null : null,
      canUnlock: auth.can('users.suspend_delete') && !!cred, canIssueTemporaryPassword: auth.can('users.create') && target.id !== auth.user.id,
    });
  });

  app.post('/api/v1/users/:id/unlock', requirePermission('users.suspend_delete'), accountSecurityLimiter, (req: ApiRequest, res) => {
    const target = manageableAccount(req);
    if (!db.getCredentials(target.id)) throw new HttpError(404, 'لا توجد بيانات دخول لهذا الحساب.');
    db.resetFailedLogins(target.id);
    audit(req.auth!.user, 'ACCOUNT_UNLOCKED', 'USER', target.id, 'SECURITY', 'رفع قفل الدخول وتصفير المحاولات', req.ip);
    res.json({ success: true });
  });

  app.post(
    '/api/v1/users/:id/password',
    requirePermission('users.create'),
    accountSecurityLimiter,
    wrap(async (req, res) => {
      const target = manageableAccount(req);
      if (target.id === req.auth!.user.id) {
        throw new HttpError(403, 'لتغيير كلمة مرورك استخدم شاشة تغيير كلمة المرور الخاصة بحسابك.');
      }
      const security = policy();
      const generate = req.body?.generate === true;
      const password = generate ? temporaryPassword(n => Array.from({ length: n }, () => randomInt(0x1_0000_0000)), security) : req.body?.password;
      const weak = validatePasswordStrength(password, security);
      if (weak) throw new HttpError(400, weak);
      const owner = db.getCredentialsByEmail(target.email.toLowerCase());
      if (owner && owner.userId !== target.id) throw new HttpError(409, 'البريد الإلكتروني مستخدم لحساب آخر');
      const hash = await hashPassword(password);
      const issuedAt = Date.now();
      db.transaction(() => {
        db.setPassword(target.id, target.email.toLowerCase(), hash, true);
        markTemporaryPassword(db, target.id, security.temporaryHours, issuedAt);
        db.deleteUserSessions(target.id);
      });
      changeBus.emit('session-revoked', { userId: target.id });
      audit(req.auth!.user, 'PASSWORD_RESET', 'USER', target.id, 'SECURITY', 'إصدار كلمة مرور مؤقتة للمستخدم ' + target.fullName, req.ip);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, expiresAt: new Date(issuedAt + security.temporaryHours * 3600000).toISOString(), ...(generate ? { password } : {}) });
    })
  );

  // --- Two-factor authentication (TOTP) --------------------------------------

  /** Keeps the user record's twoFactorEnabled flag in step with the credentials table. */
  const setTwoFactorFlag = (userId: string, enabled: boolean, actorId: string) => {
    const row = db.getRow('users', userId);
    if (row) {
      db.writeRow('users', userId, { ...row.d, twoFactorEnabled: enabled }, row.p, actorId);
      changed();
    }
  };

  const requireCurrentPassword = async (userId: string, password: unknown) => {
    const cred = db.getCredentials(userId);
    if (!cred || typeof password !== 'string' || !(await verifyPassword(password, cred.passwordHash))) {
      throw new HttpError(400, 'كلمة المرور الحالية غير صحيحة');
    }
    return cred;
  };

  app.post(
    '/api/v1/auth/2fa/setup',
    requireAuth,
    accountSecurityLimiter,
    wrap(async (req, res) => {
      const user = req.auth!.user;
      const cred = await requireCurrentPassword(user.id, req.body?.password);
      if (cred.totpEnabled) throw new HttpError(409, 'التحقق بخطوتين مفعّل مسبقاً');
      const secret = generateTotpSecret();
      db.setTotp(user.id, secret, false);
      const issuer = (db.getRow('settings', 'singleton')?.d as any)?.organizationNameEn || 'Madar NRCS';
      res.json({ success: true, secret, otpauthUrl: otpauthUrl(secret, cred.email, issuer) });
    })
  );

  app.post('/api/v1/auth/2fa/enable', requireAuth, accountSecurityLimiter, (req, res) => {
    const user = req.auth!.user;
    const cred = db.getCredentials(user.id);
    if (!cred?.totpSecret) throw new HttpError(400, 'ابدأ إعداد التحقق بخطوتين أولاً');
    if (cred.totpEnabled) throw new HttpError(409, 'التحقق بخطوتين مفعّل مسبقاً');
    const counter = verifyTotp(cred.totpSecret, String(req.body?.code || ''));
    if (counter === null) throw new HttpError(400, 'رمز التحقق غير صحيح، تأكد من ضبط وقت الجهاز');
    db.setTotp(user.id, cred.totpSecret, true);
    db.setTotpLastCounter(user.id, counter);
    db.deleteUserSessions(user.id, req.auth!.sessionId);
    changeBus.emit('session-revoked', { userId: user.id, exceptSessionId: req.auth!.sessionId });
    setTwoFactorFlag(user.id, true, user.id);
    audit(user, '2FA_ENABLED', 'USER', user.id, 'SECURITY', `تفعيل التحقق بخطوتين للحساب ${user.fullName}`, req.ip);
    res.json({ success: true });
  });

  app.post(
    '/api/v1/auth/2fa/disable',
    requireAuth,
    accountSecurityLimiter,
    wrap(async (req, res) => {
      const user = req.auth!.user;
      const cred = await requireCurrentPassword(user.id, req.body?.password);
      if (!cred.totpEnabled || !cred.totpSecret) throw new HttpError(400, 'التحقق بخطوتين غير مفعّل');
      if (verifyTotp(cred.totpSecret, String(req.body?.code || ''), cred.totpLastCounter) === null) {
        throw new HttpError(400, 'رمز التحقق غير صحيح');
      }
      db.setTotp(user.id, null, false);
      db.deleteUserSessions(user.id, req.auth!.sessionId);
      changeBus.emit('session-revoked', { userId: user.id, exceptSessionId: req.auth!.sessionId });
      setTwoFactorFlag(user.id, false, user.id);
      audit(user, '2FA_DISABLED', 'USER', user.id, 'SECURITY', `إلغاء التحقق بخطوتين للحساب ${user.fullName}`, req.ip);
      res.json({ success: true });
    })
  );

  /** Admin recovery when a user loses their authenticator device. */
  app.post('/api/v1/users/:id/2fa/reset', requirePermission('users.suspend_delete'), accountSecurityLimiter, (req: ApiRequest, res) => {
    const target = manageableAccount(req);
    if (target.id === req.auth!.user.id) {
      throw new HttpError(403, 'لإلغاء التحقق بخطوتين لحسابك استخدم إعدادات الأمان في حسابك.');
    }
    db.setTotp(target.id, null, false);
    db.deleteUserSessions(target.id);
    changeBus.emit('session-revoked', { userId: target.id });
    setTwoFactorFlag(target.id, false, req.auth!.user.id);
    audit(req.auth!.user, '2FA_RESET', 'USER', target.id, 'SECURITY', `إلغاء التحقق بخطوتين للمستخدم ${target.fullName} من قبل الإدارة`, req.ip);
    res.json({ success: true });
  });

  return app;
}
