import { localStorageSnapshot, storageMetadataSnapshot } from './storageFootprint';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import { jobRuns } from './jobs';
import { queueStatus } from './queueHealth';
import { cardState, isCardLate } from '../shared/productionCards';
import { evaluatePermission, type RoleDefinition } from '../shared/rbac';
import { departmentsOf } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import type { AdminOverview, IntegrationHealth } from '../shared/adminOverview';
import { MEDIA_STORAGE_SERVICES, storageOf } from '../shared/storage';
import type { AuthContext } from './auth';
import { cloudTarget, healthSnapshot, observedTarget } from './integrationHealth';
import { accessibleDestinations, destinationTarget } from './mediaDestinations';
import { channelTarget, visibleMonitorStations } from './monitorRoomRouter';
import { moduleAllowed } from './moduleAccess';
import { SESSION_RECENT_MINUTES } from '../shared/adminSessions';
import { deploymentWarnings } from './deploymentChecks';
import { backupScheduleHealth } from './databaseDiagnostics';

import { privilegedPermissions, protectedAccount } from './privilegedTotp';
const LOW_DISK_BYTES = 2 * 1024 ** 3;

function integrationsFor(db: NewsroomDatabase, auth: AuthContext): IntegrationHealth[] {
  const snapshot = healthSnapshot(db);
  const rows: IntegrationHealth[] = [];
  if (auth.can('news.view') && moduleAllowed(auth, 'news')) {
    for (const { d } of db.listCollection('sources')) {
      if (!d?.feedUrl || !d.feedEnabled || d.deletedAt) continue;
      rows.push(snapshot(observedTarget('feed', d.id, d.feedUrl, d.monitorTransport), d.name));
    }
  }
  if (auth.can('media.view') && moduleAllowed(auth, 'media')) {
    const storage = storageOf(db.getRow('settings', 'singleton')?.d);
    for (const target of ['dropbox', 'gdrive', 'share'] as const) {
      if (storage[target].enabled || storage.primaryMedia === (target === 'share' ? 'nas' : target)) {
        rows.push(snapshot(cloudTarget(db, target), MEDIA_STORAGE_SERVICES[target]));
      }
    }
    for (const d of accessibleDestinations(db, auth)) {
      const label = MEDIA_STORAGE_SERVICES[d.provider] + ' · ' + d.label;
      rows.push(snapshot(destinationTarget(d, 'read'), label));
      if (d.writable) rows.push(snapshot(destinationTarget(d, 'write'), label));
    }
  }
  for (const station of visibleMonitorStations(db, auth) ?? []) {
    for (const channel of station.config.channels) {
      if (channel.enabled && channel.format !== 'external') {
        rows.push(snapshot(channelTarget(station.id, channel), station.name + ' · ' + channel.name));
      }
    }
  }
  return rows.sort((a, b) => b.failures - a.failures || a.label.localeCompare(b.label, 'ar'));
}

/** One read-only report for the administrator: who is signed in, storage, people, content and background jobs. */
export function adminOverview(db: NewsroomDatabase, config: AppConfig, now = Date.now(), canViewAccounts = false, auth?: AuthContext): AdminOverview {
  const users = db.listCollection('users').map((r) => r.d).filter((u) => u && !u.deletedAt);
  const names = new Map<string, string>(users.map((u) => [u.id, u.fullName]));
  const roles = db.listCollection('roles').map((r) => r.d) as RoleDefinition[];
  const settings = db.getRow('settings', 'singleton')?.d;
  const stations = stationsOf(settings);
  const departments = departmentsOf(settings);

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

  const storageMetadata = storageMetadataSnapshot(db);
  const local = localStorageSnapshot(db, config.dataDir);
  const disk = local.disk;
  const storagePolicy = storageOf(settings);
  const active = users.filter((u) => u.isActive !== false);
  const credentials = new Map(active.map((u) => [u.id, db.getCredentials(u.id)]));
  const privilegedWithout2fa = active
    .filter((u) => privilegedPermissions.some((p) => evaluatePermission(u, p, roles, departments)) && !protectedAccount(credentials.get(u.id)))
    .map((u) => ({ id: u.id, name: u.fullName }));

  const cards = db.listCollection('productionCards').map((r) => r.d).filter((c) => c && !c.deletedAt && c.status === 'OPEN');
  const states = cards.map((c) => cardState(c, now));
  const messages = db.messageSummary();
  const notificationsWaiting = db.listCollection('notifications').filter((r) => r.d && !r.d.resolvedAt && !r.d.isRead).length;

  const jobs = jobRuns(now);
  const alerts: AdminOverview['alerts'] = deploymentWarnings(db, config).map(({ level, text, owner, remedy, impact }) =>
    ({ level, text, owner, remedy, impact }));
  let integrations: IntegrationHealth[] = [];
  if (auth?.can('system.settings')) {
    try {
      integrations = integrationsFor(db, auth);
      const repeated = integrations.filter(row => row.failures >= 2).length;
      if (repeated) alerts.push({ level: 'error', text: 'تعطّل متكرر في عمليات التكامل (' + repeated + ')',
        remedy: 'راجع العمليات المتعثّرة في «صحة التكاملات» أدناه. يظهر نجاح الاستعادة عند أول عملية ناجحة من النوع نفسه.' });
    } catch {
      alerts.push({ level: 'warning', text: 'تعذّرت قراءة صحة التكاملات.', remedy: 'راجع إعدادات الوجهات والقنوات ثم أعد الفحص.' });
    }
  }
  if (!db.isHealthy()) alerts.push({ level: 'error', text: 'فحص قاعدة البيانات لم ينجح؛ راجع «قاعدة البيانات» وأنشئ نسخة احتياطية.' });
  for (const job of jobs) {
    if (!job.incident || job.incident.resolvedAt) continue;
    const late = job.ok !== false;
    const queue = job.name === queueStatus;
    alerts.push({
      level: 'error', text: queue && job.error ? job.name + ' · ' + job.error
        : 'المهمة الدورية «' + job.name + (late ? '» تأخرت لأكثر من دورتين.' : '» فشلت في آخر تشغيل.'),
      since: job.incident.since, lastSuccessAt: job.lastSuccessAt,
      owner: 'مسؤول الخادم', remedy: queue
        ? 'راجع رمز الخطأ ومسار العمل في سجل الخادم. يُغلق التنبيه عند نجاح العملية المتعثرة في المسار نفسه.'
        : 'راجع سجل المهمة وخدمة الجدولة ثم تحقق من نجاح دورة جديدة.',
      impact: queue ? 'قد يتأخر النشر المجدول أو التذكير أو إرسال التنبيهات رغم استجابة الموقع.'
        : /نسخ احتياطي/.test(job.name) ? 'قد تغيب تعديلات الفريق الأخيرة عن الاستعادة.'
        : /تنبيه|تذكير/.test(job.name) ? 'قد تتأخر تنبيهات الموظفين.'
        : /نشر|نشرات/.test(job.name) ? 'قد يتأخر ظهور المحتوى المجدول.'
        : /تخزين|ملفات/.test(job.name) ? 'قد لا يجد المحررون أحدث الملفات في وجهة النسخ.'
        : 'قد تتأخر نتائج المهمة لدى الموظفين.',
    });
  }
  const live = db.listCollection('onAir').find(row => ['LIVE', 'RUNNING', 'PAUSED'].includes(row.d.status));
  if (live) alerts.push({ level: 'warning', text: 'التحديث محجوب أثناء البث النشط.', owner: 'مسؤول البث',
    since: live.d.startedAt, impact: 'يبقى الإصدار الحالي قيد التشغيل.', remedy: 'انتظر انتهاء جميع جلسات البث ثم أعد التحقق من التحديث.' });
  if (local.status !== 'stale' && local.missing?.exact && (local.missing.files || local.missing.mismatched)) {
    alerts.push({ level: 'warning', text: 'توجد ملفات متوقعة محليًا غير موجودة أو مختلفة الحجم.',
      owner: 'مسؤول التخزين', since: local.measuredAt, remedy: 'راجع الجرد ووجهة الحفظ وحالة الملف قبل أي تنظيف أو استعادة.',
      impact: 'قد يتعذر فتح ملفات محفوظة على الخادم.' });
  }
  if (disk && disk.freeBytes < LOW_DISK_BYTES) alerts.push({ level: 'error', text: 'المساحة الحرة على قرص البيانات أقل من 2 غ.ب.' });
  const backup = backupScheduleHealth(db, config.backupIntervalHours, now);
  // A different provider (or old delivery metadata of unknown origin) must not
  // make the currently configured destination look healthy. Keep the scheduler's
  // persisted attempt history separate from this monitor's evidence.
  let deliveryMatches = false;
  try {
    deliveryMatches = JSON.parse(db.getMeta('backup_last_delivery') || 'null')?.target === backup.primaryTarget;
  } catch { /* Malformed or legacy evidence cannot prove delivery. */ }
  if (!deliveryMatches) {
    backup.lastDelivery = null;
    backup.overdue = backup.intervalHours > 0;
  }
  const backupFailed = backup.lastDelivery?.status === 'failed' || (backup.lastAttempt?.status === 'failed' &&
    (!backup.lastDelivery || backup.lastAttempt.at >= backup.lastDelivery.at));
  const backupView: NonNullable<AdminOverview['storage']['backup']> = {
    target: backup.primaryTarget,
    status: backup.intervalHours <= 0 ? 'disabled' : backupFailed ? 'failed' : backup.overdue ? 'overdue' : 'delivered',
    lastDeliveryAt: backup.lastDelivery?.status === 'ok' ? backup.lastDelivery.at : undefined,
  };
  if (config.backupIntervalHours <= 0) {
    alerts.push({ level: 'warning', text: 'النسخ الاحتياطي الدوري معطل (BACKUP_INTERVAL_HOURS).',
      owner: 'مسؤول النسخ الاحتياطي', remedy: 'راجع فترة النسخ على الخادم ووجهة التخزين. تحقّق من استلام نسخة كاملة واختبر استعادتها في بيئة معزولة.' });
  } else if (backup.intervalHours <= 0) {
    alerts.push({ level: 'warning', text: 'النسخ الاحتياطي المجدول متوقف. راجع إعدادات التخزين.',
      remedy: backup.primaryDisabled ? 'اختر وجهة للنسخ الاحتياطية ثم راجع خيار تشغيل النسخ المجدولة.'
        : 'راجع خيار «تشغيل النسخ الاحتياطية المجدولة» وتحقّق من وصول النسخة إلى الوجهة المختارة.' });
  } else if (backupFailed) {
    alerts.push({ level: 'error', text: 'فشل النسخ الاحتياطي أو تسليم النسخة في المحاولة الأخيرة.',
      owner: 'مسؤول النسخ الاحتياطي', since: backup.lastDelivery?.status === 'failed' ? backup.lastDelivery.at : backup.lastAttempt?.at,
      remedy: 'راجع سجل النسخ والوجهة الآن. تحقّق من تسليم نسخة كاملة بعد الإصلاح.' });
  } else if (backup.overdue) {
    alerts.push({ level: 'warning', text: 'لا يوجد تسليم ناجح لنسخة كاملة خلال آخر ' + backup.intervalHours + ' ساعة.',
      lastSuccessAt: backup.lastDelivery?.status === 'ok' ? backup.lastDelivery.at : undefined,
      owner: 'مسؤول النسخ الاحتياطي', remedy: 'افتح «قاعدة البيانات» وراجع آخر محاولة ووجهة التسليم. اختبر الاستعادة من النسخة الكاملة في بيئة منفصلة.' });
  }
  if (privilegedWithout2fa.length) alerts.push({ level: 'warning', text: `${privilegedWithout2fa.length} من أصحاب صلاحيات الإدارة أو اعتماد الأخبار أو نشرها بلا تحقق بخطوتين.`,
    remedy: 'راجع الأسماء في «الحسابات» أدناه واطلب من كل مسؤول تفعيل «التحقق بخطوتين» من حسابه ثم أعد الفحص.' });
  const pendingPasswords = active.filter((u) => credentials.get(u.id)?.mustChangePassword);
  const mustChangePassword = pendingPasswords.length;
  if (mustChangePassword) alerts.push({ level: 'warning', text: `${mustChangePassword} من الحسابات النشطة بانتظار تغيير كلمة المرور عند الدخول.`,
    owner: 'مسؤول الحسابات', remedy: 'تابع تغيير كلمات المرور المؤقتة عند الدخول مع أصحاب الحسابات وراجع الحسابات التي لم يعد أصحابها بحاجة إليها.' });
  const noStation = active.filter((u) => !stations.some((s) => s.id === u.stationId)).length;
  if (stations.length && noStation > active.length / 2) alerts.push({ level: 'warning', text: `${noStation} من الزملاء بلا محطة؛ لن تُنسب أعمالهم لمحطة في «الأعباء والأداء».` });

  return {
    generatedAt: new Date(now).toISOString(),
    ...(config.isProduction ? { taskSearch: { configuredPercent: config.taskSearchConfiguredPercent,
      effectivePercent: 0, activationDeferred: true as const } } : {}),
    sessions: { users: list.length, devices: sessions.length, activeNow: list.filter((s) => s.lastSeenAt >= recently).length, list },
    storage: { ...storageMetadata, databaseBytes: db.databaseSizeBytes(), local,
      policy: { primaryMedia: storagePolicy.primaryMedia, keepLocalCopy: storagePolicy.keepLocalCopy },
      backup: backupView, disk },
    people: {
      active: active.length,
      suspended: users.length - active.length,
      withoutStation: noStation,
      locked: active.filter((u) => (credentials.get(u.id)?.lockedUntil || '') > new Date(now).toISOString()).length,
      mustChangePassword,
      ...(canViewAccounts ? { pendingPasswordUsers: pendingPasswords.map(u => ({ id: u.id, name: u.fullName })) } : {}),
      privilegedWithout2fa: canViewAccounts ? privilegedWithout2fa : [],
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
    integrations,
    jobs,
    alerts: alerts.sort((a, b) => Number(b.level === 'error') - Number(a.level === 'error')),
  };
}
