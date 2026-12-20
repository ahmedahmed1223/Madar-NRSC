import fs from 'fs';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import { jobRuns } from './jobs';
import { cardState, isCardLate } from '../shared/productionCards';
import { evaluatePermission, type RoleDefinition } from '../shared/rbac';
import { departmentsOf } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import type { AdminOverview } from '../shared/adminOverview';
import { SESSION_RECENT_MINUTES } from '../shared/adminSessions';
import { deploymentWarnings } from './deploymentChecks';
import { backupScheduleHealth } from './databaseDiagnostics';

/** Permissions whose holders should protect their account with two-step verification. */
const PRIVILEGED = ['system.settings', 'system.database_manage', 'users.manage_roles_permissions', 'users.suspend_delete'];
const LOW_DISK_BYTES = 2 * 1024 ** 3;

/** One read-only report for the administrator: who is signed in, storage, people, content and background jobs. */
export function adminOverview(db: NewsroomDatabase, config: AppConfig, now = Date.now(), canViewAccounts = false): AdminOverview {
  const users = db.listCollection('users').map((r) => r.d).filter((u) => u && !u.deletedAt);
  const names = new Map<string, string>(users.map((u) => [u.id, u.fullName]));
  const roles = db.listCollection('roles').map((r) => r.d) as RoleDefinition[];
  const stations = stationsOf(db.getRow('settings', 'singleton')?.d);

  const byUser = new Map<string, AdminOverview['sessions']['list'][number]>();
  const sessions = db.listSessions(new Date(now).toISOString());
  for (const s of sessions) {
    const row = byUser.get(s.userId);
    if (!row) byUser.set(s.userId, { userId: s.userId, name: names.get(s.userId) || 'حساب محذوف', devices: 1, lastSeenAt: s.lastSeenAt, ip: s.ip, agent: s.userAgent });
    else {
      row.devices += 1;
      if (s.lastSeenAt > row.lastSeenAt) Object.assign(row, { lastSeenAt: s.lastSeenAt, ip: s.ip, agent: s.userAgent });
    }
  }
  const list = [...byUser.values()].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  const recently = new Date(now - SESSION_RECENT_MINUTES * 60_000).toISOString();

  const uploads = db.uploadsSummary();
  const unused = db.findOrphanUploads(0);
  let disk: AdminOverview['storage']['disk'];
  try {
    const stat = fs.statfsSync(config.dataDir);
    disk = { freeBytes: Number(stat.bavail) * Number(stat.bsize), totalBytes: Number(stat.blocks) * Number(stat.bsize) };
  } catch {
    // Not reported on this platform.
  }

  const active = users.filter((u) => u.isActive !== false);
  const credentials = new Map(active.map((u) => [u.id, db.getCredentials(u.id)]));
  const privilegedWithout2fa = active
    .filter((u) => PRIVILEGED.some((p) => evaluatePermission(u, p, roles, departmentsOf(db.getRow('settings', 'singleton')?.d))) && !credentials.get(u.id)?.totpEnabled)
    .map((u) => ({ id: u.id, name: u.fullName }));

  const cards = db.listCollection('productionCards').map((r) => r.d).filter((c) => c && !c.deletedAt && c.status === 'OPEN');
  const states = cards.map((c) => cardState(c, now));
  const messages = db.messageSummary();
  const notificationsWaiting = db.listCollection('notifications').filter((r) => r.d && !r.d.resolvedAt && !r.d.isRead).length;

  const jobs = jobRuns(now);
  const alerts: AdminOverview['alerts'] = deploymentWarnings(db, config).map(({ level, text, owner, remedy, impact }) =>
    ({ level, text, owner, remedy, impact }));
  if (!db.isHealthy()) alerts.push({ level: 'error', text: 'فحص قاعدة البيانات لم ينجح؛ راجع «قاعدة البيانات» وأنشئ نسخة احتياطية.' });
  for (const job of jobs) {
    if (!job.incident || job.incident.resolvedAt) continue;
    const late = job.ok !== false;
    alerts.push({
      level: 'error', text: 'المهمة الدورية «' + job.name + (late ? '» تأخرت لأكثر من دورتين.' : '» فشلت في آخر تشغيل.'),
      since: job.incident.since, lastSuccessAt: job.lastSuccessAt,
      owner: 'مسؤول الخادم', remedy: 'راجع سجل المهمة وخدمة الجدولة ثم تحقق من نجاح دورة جديدة.',
      impact: /نسخ احتياطي/.test(job.name) ? 'قد تغيب تعديلات الفريق الأخيرة عن الاستعادة.'
        : /تنبيه|تذكير/.test(job.name) ? 'قد تتأخر تنبيهات الموظفين.'
        : /نشر|نشرات/.test(job.name) ? 'قد يتأخر ظهور المحتوى المجدول.'
        : /تخزين|ملفات/.test(job.name) ? 'قد لا يجد المحررون أحدث الملفات في وجهة النسخ.'
        : 'قد تتأخر نتائج المهمة لدى الموظفين.',
    });
  }
  const live = db.listCollection('onAir').find(row => ['LIVE', 'RUNNING', 'PAUSED'].includes(row.d.status));
  if (live) alerts.push({ level: 'warning', text: 'التحديث محجوب أثناء البث النشط.', owner: 'مسؤول البث',
    since: live.d.startedAt, impact: 'يبقى الإصدار الحالي قيد التشغيل.', remedy: 'انتظر انتهاء جميع جلسات البث ثم أعد التحقق من التحديث.' });
  if (disk && disk.freeBytes < LOW_DISK_BYTES) alerts.push({ level: 'error', text: 'المساحة الحرة على قرص البيانات أقل من 2 غ.ب.' });
  const backup = backupScheduleHealth(db, config.backupIntervalHours, now);
  if (config.backupIntervalHours <= 0) {
    alerts.push({ level: 'warning', text: 'النسخ الاحتياطي الدوري معطل (BACKUP_INTERVAL_HOURS).',
      owner: 'مسؤول النسخ الاحتياطي', remedy: 'راجع فترة النسخ على الخادم ووجهة التخزين. تحقّق من استلام نسخة كاملة واختبر استعادتها في بيئة معزولة.' });
  } else if (backup.intervalHours <= 0) {
    alerts.push({ level: 'warning', text: 'النسخ الاحتياطي المجدول متوقف. راجع إعدادات التخزين.',
      remedy: backup.primaryDisabled ? 'اختر وجهة للنسخ الاحتياطية ثم راجع خيار تشغيل النسخ المجدولة.'
        : 'راجع خيار «تشغيل النسخ الاحتياطية المجدولة» وتحقّق من وصول النسخة إلى الوجهة المختارة.' });
  } else if (backup.overdue) {
    alerts.push({ level: 'warning', text: 'لا يوجد تسليم ناجح لنسخة كاملة خلال آخر ' + backup.intervalHours + ' ساعة.',
      lastSuccessAt: backup.lastDelivery?.status === 'ok' ? backup.lastDelivery.at : undefined,
      owner: 'مسؤول النسخ الاحتياطي', remedy: 'افتح «قاعدة البيانات» وراجع آخر محاولة ووجهة التسليم. اختبر الاستعادة من النسخة الكاملة في بيئة منفصلة.' });
  }
  if (privilegedWithout2fa.length) alerts.push({ level: 'warning', text: `${privilegedWithout2fa.length} من أصحاب الصلاحيات الإدارية بلا تحقق بخطوتين.`,
    remedy: 'راجع الأسماء في «الحسابات» أدناه واطلب من كل مسؤول تفعيل «التحقق بخطوتين» من حسابه ثم أعد الفحص.' });
  const pendingPasswords = active.filter((u) => credentials.get(u.id)?.mustChangePassword);
  const mustChangePassword = pendingPasswords.length;
  if (mustChangePassword) alerts.push({ level: 'warning', text: `${mustChangePassword} من الحسابات النشطة بانتظار تغيير كلمة المرور عند الدخول.`,
    owner: 'مسؤول الحسابات', remedy: 'تابع تغيير كلمات المرور المؤقتة عند الدخول مع أصحاب الحسابات وراجع الحسابات التي لم يعد أصحابها بحاجة إليها.' });
  const noStation = active.filter((u) => !stations.some((s) => s.id === u.stationId)).length;
  if (stations.length && noStation > active.length / 2) alerts.push({ level: 'warning', text: `${noStation} من الزملاء بلا محطة؛ لن تُنسب أعمالهم لمحطة في «الأعباء والأداء».` });

  return {
    generatedAt: new Date(now).toISOString(),
    sessions: { users: list.length, devices: sessions.length, activeNow: list.filter((s) => s.lastSeenAt >= recently).length, list },
    storage: { databaseBytes: db.stats().fileSizeBytes, uploads, unused: { files: unused.length, bytes: unused.reduce((sum, u) => sum + u.sizeBytes, 0) }, disk },
    people: {
      active: active.length,
      suspended: users.length - active.length,
      withoutStation: noStation,
      locked: active.filter((u) => (credentials.get(u.id)?.lockedUntil || '') > new Date(now).toISOString()).length,
      mustChangePassword,
      ...(canViewAccounts ? { pendingPasswordUsers: pendingPasswords.map(u => ({ id: u.id, name: u.fullName })) } : {}),
      privilegedWithout2fa,
    },
    content: {
      stations: stations.length,
      openCards: cards.length,
      blockedCards: states.filter((s) => s === 'BLOCKED').length,
      // A blocked card past its deadline is late too.
      lateCards: cards.filter((c) => isCardLate(c, now)).length,
      messages: messages.count,
      oldestMessageAt: messages.oldestAt,
      groups: db.listCollection('conversations').filter((r) => r.d && !r.d.deletedAt).length,
      notificationsWaiting,
    },
    jobs,
    alerts,
  };
}
