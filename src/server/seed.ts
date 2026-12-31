import { recoverExpiredFirstPassword, trackFirstTemporaryPassword } from './bootstrapPassword';
import type { User } from '../types/index';
import { CollectionName, SINGLETON_ID } from '../shared/collections';
import { assignedWorkOnly } from '../shared/assignedWork';
import { DEFAULT_ROLE_DEFINITIONS, evaluatePermission } from '../shared/rbac';
import { newId } from '../shared/ids';
import {
  INITIAL_ACTIVITY_LOGS,
  INITIAL_AUDIT_LOGS,
  INITIAL_CATEGORIES,
  INITIAL_EPISODES,
  INITIAL_GUESTS,
  INITIAL_MEDIA_FILES,
  INITIAL_NEWS,
  INITIAL_NOTIFICATIONS,
  INITIAL_PROGRAM_TYPES,
  INITIAL_PROGRAMS,
  INITIAL_SOURCES,
  INITIAL_STORIES,
  INITIAL_TASKS,
  INITIAL_USERS,
} from './seeds/mockData';
import { INITIAL_SETTINGS } from '../shared/settings';
import { demoBulletin, INITIAL_BULLETIN_FORMATS } from './seeds/demoBulletins';
import { demoBookings, demoDiary, INITIAL_RESOURCES } from './seeds/demoPlanning';
import { localDateString, stationTimeZone } from '../shared/dates';
import { stationClock } from '../shared/bulletinReadiness';
import { validZone } from '../shared/dateFormat';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import { ADMINISTRATION_DEPARTMENT, departmentIdOf, departmentName, departmentsOf, departmentsLedBy, MAX_DEPARTMENTS } from '../shared/departments';
import { normalizeArabic } from '../shared/search';
import { buildAuthContext, generatePassword, hashPassword, validatePasswordStrength, verifyPassword } from './auth';
import { browserSetupAvailable, closeBrowserSetup, prepareBrowserSetup } from './loginSetup';
import { BUILT_IN_TEMPLATES } from '../shared/workflowTemplates';
import { ADDITIONAL_WORKFLOW_TEMPLATES, MATERIAL_WORKFLOW_TEMPLATES } from '../shared/workflowTemplateLibrary';
import { logger } from './logger';

/** Reference data every installation needs. */
const BASE_COLLECTIONS: [CollectionName, any[]][] = [
  ['roles', DEFAULT_ROLE_DEFINITIONS],
  ['categories', INITIAL_CATEGORIES],
  ['sources', INITIAL_SOURCES],
  ['programTypes', INITIAL_PROGRAM_TYPES],
];

/** Sample newsroom content, only for demos and development. */
export const DEMO_COLLECTIONS: [CollectionName, any[]][] = [
  ['news', INITIAL_NEWS],
  ['stories', INITIAL_STORIES],
  ['programs', INITIAL_PROGRAMS],
  ['episodes', INITIAL_EPISODES],
  ['guests', INITIAL_GUESTS],
  ['tasks', INITIAL_TASKS],
  ['media', INITIAL_MEDIA_FILES],
  ['notifications', INITIAL_NOTIFICATIONS],
  ['activityLogs', INITIAL_ACTIVITY_LOGS],
  ['auditLogs', INITIAL_AUDIT_LOGS],
  ['bulletinFormats', INITIAL_BULLETIN_FORMATS],
];

/** The demo data was written around this day; it is moved so it sits around the day it is seeded. */
const DEMO_ANCHOR_DAY = '2026-09-14';
const ISO_DAY = /^(\d{4}-\d{2}-\d{2})(T.*)?$/;

/** Moves every ISO date/time in the demo records by the days between the anchor and today. */
export function shiftDemoDates<T>(value: T, days: number): T {
  if (!days) return value;
  const walk = (v: any): any => {
    if (typeof v === 'string') {
      const m = ISO_DAY.exec(v);
      if (!m) return v;
      const d = new Date(`${m[1]}T00:00:00Z`);
      if (Number.isNaN(d.getTime())) return v;
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10) + (m[2] || '');
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

function demoDayShift(): number {
  const today = new Date(`${localDateString()}T00:00:00Z`).getTime();
  return Math.round((today - new Date(`${DEMO_ANCHOR_DAY}T00:00:00Z`).getTime()) / 86_400_000);
}

function seedList(db: NewsroomDatabase, collection: CollectionName, items: any[]) {
  if (db.countCollection(collection) > 0) return;
  items.forEach((item, idx) => {
    if (item && typeof item.id === 'string') db.writeRow(collection, item.id, item, idx, null);
  });
  logger.info('seeded collection', { collection, count: items.length });
}

export async function seedDatabase(db: NewsroomDatabase, config: AppConfig) {
  db.transaction(() => {
    BASE_COLLECTIONS.forEach(([c, items]) => seedList(db, c, items));
    const settings = db.getRow('settings', SINGLETON_ID);
    if (!settings) {
      prepareBrowserSetup(db, config);
      db.writeRow('settings', SINGLETON_ID, INITIAL_SETTINGS, 0, null);
      db.setMeta('setup_review', newId('setup'));
    } else if (db.getMeta('setup_review') === null && db.getMeta('demo_removed') === '1' && !settings.d.setup) {
      // Installations cleaned before automatic setup existed get one opportunity to review.
      db.setMeta('setup_review', newId('setup'));
    }
    if (!db.getRow('broadcastState', SINGLETON_ID)) db.writeRow('broadcastState', SINGLETON_ID, { liveLock: false }, 0, null);
  });

  // Once an administrator removed the demo data it is never seeded again.
  const demoAllowed = config.seedDemoData && db.getMeta('demo_removed') !== '1';
  if (demoAllowed && db.getMeta('demo_seeded') !== '1') {
    const demoHash = await hashPassword(config.demoUserPassword);
    db.transaction(() => {
      // Demo episodes, tasks and stories land around today instead of weeks in the past.
      const shift = demoDayShift();
      DEMO_COLLECTIONS.forEach(([c, items]) => seedList(db, c, shiftDemoDates(items, shift)));
      if (db.countCollection('users') === 0) {
        INITIAL_USERS.forEach((u, idx) => {
          db.writeRow('users', u.id, u, idx, null);
          if (!db.getCredentialsByEmail(u.email)) db.setPassword(u.id, u.email.toLowerCase(), demoHash, false);
        });
        logger.warn('demo users created with the shared DEMO_USER_PASSWORD; never enable SEED_DEMO_DATA in production');
      }
      db.setMeta('demo_seeded', '1');
    });
  }

  await ensureAdministrator(db, config);
  reconcileTwoFactorFlags(db);
  normalizeStationZone(db);
  migrateRoleDefaults(db);
  migrateToDepartments(db);
  addDefaultAdministrationDepartment(db);
  ensureSystemRoles(db);
  applyDefaultScreens(db);
  grantNewPermissions(db);
  migratePermissionGrants(db, 'air_permissions_configured', 'onair.control', 'onair.delete_records');
  // Until this split, upload controlled both Studio and file uploads. Preserve
  // each grant and denial at its original scope once, then allow independent edits.
  migratePermissionGrants(db, 'graphics_design_permissions_v1', 'media.upload', 'media.graphics_design');
  preserveBulletinImportAccess(db);
  seedWorkflowTemplates(db);
  if (demoAllowed) {
    await ensureDemoUsers(db, config);
    seedDemoBulletins(db);
    seedDemoPlanning(db);
  }
}

/** Demo planning diary, resources and bookings (added once to demo databases). */
function seedDemoPlanning(db: NewsroomDatabase) {
  if (db.getMeta('demo_planning') === '1') return;
  db.transaction(() => {
    const today = localDateString();
    seedList(db, 'resources', INITIAL_RESOURCES);
    seedList(db, 'diary', demoDiary(today));
    seedList(db, 'bookings', demoBookings(today));
    db.setMeta('demo_planning', '1');
  });
}

/** Demo accounts added after a demo database was created (e.g. the crew account) are added once. */
async function ensureDemoUsers(db: NewsroomDatabase, config: AppConfig) {
  const missing = INITIAL_USERS.filter((u) => !db.getRow('users', u.id, true) && !db.getCredentialsByEmail(u.email) && db.getMeta(`demo_user:${u.id}`) !== '1');
  if (!missing.length) return;
  const hash = await hashPassword(config.demoUserPassword);
  db.transaction(() => {
    for (const u of missing) {
      db.writeRow('users', u.id, u, db.positionBounds('users').max + 1, null);
      db.setPassword(u.id, u.email.toLowerCase(), hash, false);
      db.setMeta(`demo_user:${u.id}`, '1');
    }
  });
}

/** Only advertise seeded accounts that can still sign in with the shared demo password. */
export function createDemoAccountReader(db: NewsroomDatabase, password: string) {
  // Multiple seeded users share one hash. Recheck only when a credential changes.
  const checked = new Map<string, Promise<boolean>>();
  const getCandidate = (id: string) => {
    const user = db.getRow('users', id)?.d as User | undefined;
    const cred = db.getCredentials(id);
    return user && user.isActive !== false && !user.deletedAt && cred && !cred.mustChangePassword
      && !cred.totpEnabled && cred.email === user.email.toLowerCase()
      ? { user, hash: cred.passwordHash }
      : null;
  };
  return async () => {
    if (db.getMeta('demo_removed') === '1') return [];
    const candidates = INITIAL_USERS.map(({ id }) => getCandidate(id)).filter((entry) => entry !== null);
    const hashes = new Set(candidates.map(({ hash }) => hash));
    for (const hash of checked.keys()) if (!hashes.has(hash)) checked.delete(hash);
    for (const hash of hashes) {
      if (!checked.has(hash)) checked.set(hash, verifyPassword(password, hash).catch(() => false));
    }
    const matched = await Promise.all(candidates.map(async (entry) => await checked.get(entry.hash) ? entry : null));
    if (db.getMeta('demo_removed') === '1') return [];
    const roles = db.listCollection('roles').map((r) => r.d);
    return matched.flatMap((entry) => {
      if (!entry) return [];
      const current = getCandidate(entry.user.id);
      if (!current || current.hash !== entry.hash) return [];
      const { user } = current;
      const role = roles.find((r) => user.customRoleId ? r.id === user.customRoleId : r.roleCode === user.role);
      return [{
        email: user.email,
        fullName: user.fullName,
        jobTitle: user.jobTitle,
        roleName: String(role?.nameAr || user.role).split(' (')[0],
        department: user.department,
        canStartSetup: buildAuthContext(db, user, '').can('system.settings'),
      }];
    });
  };
}

/** Demo bulletins arrived after the first demo release: added once to demo databases. */
function seedDemoBulletins(db: NewsroomDatabase) {
  if (db.getMeta('demo_bulletins') === '1') return;
  db.transaction(() => {
    seedList(db, 'bulletinFormats', INITIAL_BULLETIN_FORMATS);
    if (db.countCollection('bulletins') === 0) {
      const zone = stationTimeZone(db.getRow('settings', SINGLETON_ID)?.d?.defaultTimezone) ?? 'UTC';
      const { bulletin, stories } = demoBulletin(stationClock(zone).date);
      db.writeRow('bulletins', bulletin.id, bulletin, 0, null);
      stories.forEach((st, i) => db.writeRow('bulletinStories', st.id, st, i, null));
    }
    db.setMeta('demo_bulletins', '1');
  });
}

/** Permissions added after roles were first stored: granted once to the system roles that need them. */
const NEW_PERMISSION_GRANTS: Record<string, string[]> = {
  'workLog.delete_duplicate': ['SUPER_ADMIN', 'ADMIN'],
  'workLog.view_duplicate_trash': ['SUPER_ADMIN', 'ADMIN'],
  'workLog.restore_duplicate': ['SUPER_ADMIN', 'ADMIN'],
  'handover.view': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'JOURNALIST', 'PRODUCER', 'PRESENTER', 'REPORTER', 'CREW'],
  'handover.publish': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'JOURNALIST', 'PRODUCER', 'REPORTER', 'CREW'],
  'handover.manage': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'PRODUCER'],
  'roster.manage': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'PRODUCER'],
  'requests.create': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'JOURNALIST', 'PRODUCER', 'PRESENTER', 'REPORTER', 'MEDIA', 'CREW'],
  'requests.manage': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'PRODUCER'],
  'onair.control': ['SUPER_ADMIN', 'ADMIN', 'PRODUCER'],
  'bulletins.edit': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'JOURNALIST', 'PRODUCER', 'REPORTER'],
  'bulletins.approve': ['SUPER_ADMIN', 'ADMIN', 'EDITOR'],
  'bulletins.manage': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'PRODUCER'],
  'bulletins.import_excel': ['SUPER_ADMIN', 'ADMIN'],
  'cards.manage_shared_templates': ['SUPER_ADMIN', 'GENERAL_MANAGER'],
  'users.change_own_station': ['SUPER_ADMIN', 'ADMIN'],
  'system.storage_destinations_manage': ['SUPER_ADMIN', 'ADMIN'],
  'system.archive_manage': ['SUPER_ADMIN', 'ADMIN'],
  'audit.view_all': ['SUPER_ADMIN', 'ADMIN'],
  'audit.view_station': ['SUPER_ADMIN', 'ADMIN', 'GENERAL_MANAGER', 'MAIN_STATION_MANAGER', 'STATION_MANAGER'],
  'bulletins.view': ['SUPER_ADMIN', 'ADMIN'],
  'episodes.view': ['SUPER_ADMIN', 'ADMIN'],
  'requests.view': ['SUPER_ADMIN', 'ADMIN'],
  'diary.manage': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'PRODUCER'],
  'resources.book': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'JOURNALIST', 'PRODUCER', 'REPORTER', 'MEDIA', 'CREW'],
  'resources.manage': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'PRODUCER'],
  'cards.view': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'JOURNALIST', 'PRODUCER', 'PRESENTER', 'REPORTER', 'MEDIA', 'CREW', 'VIEWER'],
  'cards.work': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'JOURNALIST', 'PRODUCER', 'PRESENTER', 'REPORTER', 'MEDIA', 'CREW'],
  'cards.manage': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'PRODUCER'],
  'workload.view': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'PRODUCER'],
  'workload.view_department': ['SUPER_ADMIN', 'ADMIN'],
  'workload.view_all': ['SUPER_ADMIN', 'ADMIN'],
  'messages.groups': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'JOURNALIST', 'PRODUCER', 'PRESENTER', 'REPORTER', 'MEDIA', 'CREW'],
  // Deleting episodes left `episodes.edit` (preparers and directors keep editing, not deleting).
  'episodes.delete': ['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'PRODUCER', 'MAIN_STATION_MANAGER'],
  // Field reporters and the monitoring desk send breaking alerts for review; airing stays with editors.
  'news.breaking_request': ['JOURNALIST', 'REPORTER', 'MONITOR', 'REPORTS_EDITOR'],
};

/**
 * Roles stored before version 4 have no screen list. System roles get the default list of their
 * role once; an administrator then adjusts it in the role editor. Custom roles are left as they are.
 */
function applyDefaultScreens(db: NewsroomDatabase) {
  if (db.getMeta('role_screens_defaults') === '1') return;
  db.transaction(() => {
    for (const row of db.listCollection('roles')) {
      const defaults = DEFAULT_ROLE_DEFINITIONS.find((r) => r.roleCode === row.d?.roleCode)?.screens;
      if (row.d?.isSystemRole && defaults && !Array.isArray(row.d.screens)) db.writeRow('roles', row.id, { ...row.d, screens: defaults }, row.p, null);
    }
    db.setMeta('role_screens_defaults', '1');
  });
}

/** Starter workflow templates («نشرة أخبار»، «تقرير ميداني»…), added once; administrators then edit or archive them. */
function seedWorkflowTemplates(db: NewsroomDatabase) {
  const firstInstall = db.getMeta('workflow_templates_seeded') !== '1';
  const expanded = db.getMeta('workflow_templates_catalog_2') !== '1';
  const expandedMaterials = db.getMeta('workflow_templates_catalog_3') !== '1';
  if (!firstInstall && !expanded && !expandedMaterials) return;
  db.transaction(() => {
    const now = new Date().toISOString();
    const catalogue = firstInstall && db.countCollection('workflowTemplates') === 0 ? BUILT_IN_TEMPLATES :
      [...(firstInstall || expanded ? ADDITIONAL_WORKFLOW_TEMPLATES : []), ...(expandedMaterials ? MATERIAL_WORKFLOW_TEMPLATES : [])];
    let position = db.positionBounds('workflowTemplates').max + 1;
    for (const template of catalogue) {
      if (db.getRow('workflowTemplates', template.id)) continue;
      db.writeRow('workflowTemplates', template.id, { ...template, createdAt: now, updatedAt: now }, position++, null);
    }
    db.setMeta('workflow_templates_seeded', '1');
    db.setMeta('workflow_templates_catalog_2', '1');
    db.setMeta('workflow_templates_catalog_3', '1');
  });
}

/** System roles introduced after a database was created are added once. */
function ensureSystemRoles(db: NewsroomDatabase) {
  const existing = new Set(db.listCollection('roles').map((r) => r.d?.roleCode));
  const missing = DEFAULT_ROLE_DEFINITIONS.filter((r) => !existing.has(r.roleCode));
  if (!missing.length) return;
  db.transaction(() => {
    missing.forEach((role) => db.writeRow('roles', role.id, role, db.positionBounds('roles').max + 1, null));
  });
}

function grantNewPermissions(db: NewsroomDatabase) {
  for (const [code, roleCodes] of Object.entries(NEW_PERMISSION_GRANTS)) {
    const key = `perm_grant:${code}`;
    if (db.getMeta(key) === '1') continue;
    db.transaction(() => {
      for (const row of db.listCollection('roles')) {
        const role = row.d;
        if (!role?.isSystemRole || !roleCodes.includes(role.roleCode)) continue;
        const perms: string[] = role.permissions || [];
        if (!perms.includes(code)) db.writeRow('roles', row.id, { ...role, permissions: [...perms, code] }, row.p, null);
      }
      db.setMeta(key, '1');
    });
  }
}

/** Add the institutional department to configured directories only once. */
function addDefaultAdministrationDepartment(db: NewsroomDatabase) {
  const key = 'administration_department_default';
  if (db.getMeta(key) === '1') return;
  db.transaction(() => {
    const row = db.getRow('settings', SINGLETON_ID);
    const list = row?.d?.departments;
    if (row && Array.isArray(list) && list.length && list.length < MAX_DEPARTMENTS) {
      const names = new Set(['الإدارة', 'الإدارة العامة', 'إدارة', 'إدارة عامة'].map(normalizeArabic));
      if (!list.some(department => !department.parentId && !department.stationIds?.length && names.has(normalizeArabic(department.name)))) {
        const id = list.some(department => department.id === ADMINISTRATION_DEPARTMENT.id) ? newId('dept') : ADMINISTRATION_DEPARTMENT.id;
        db.writeRow('settings', row.id, { ...row.d, departments: [...list, { ...ADMINISTRATION_DEPARTMENT, id }] }, row.p, null);
      }
    }
    db.setMeta(key, '1');
  });
}

function migratePermissionGrants(db: NewsroomDatabase, key: string, source: string, target: string) {
  if (db.getMeta(key) === '1') return;
  const copyExisting = (codes: string[]) => {
    if (!Array.isArray(codes) || codes.includes(target) || codes.includes(`!${target}`)) return codes;
    if (codes.includes(`!${source}`)) return [...codes, `!${target}`];
    return codes.includes(source) ? [...codes, target] : codes;
  };
  db.transaction(() => {
    if (db.lockMeta(key, '0') === '1') return;
    for (const row of db.listCollection('roles')) {
      const previous = row.d.permissions ?? [];
      const permissions = copyExisting(previous);
      if (permissions !== previous) db.writeRow('roles', row.id, { ...row.d, permissions }, row.p, null);
    }
    for (const row of db.listCollection('users')) {
      const previous = row.d.customPermissions ?? [];
      const customPermissions = copyExisting(previous);
      if (customPermissions !== previous) db.writeRow('users', row.id, { ...row.d, customPermissions }, row.p, null);
    }
    const settings = db.getRow('settings', SINGLETON_ID);
    if (settings && Array.isArray(settings.d.departments)) {
      const departments = (settings.d.departments as ReturnType<typeof departmentsOf>).map(department => {
        const previous = department.permissionOverrides ?? [];
        let permissionOverrides = copyExisting(previous);
        // Preserve the legacy implicit air operators without granting deletion.
        if (source === 'onair.control' && ['direction', 'control'].includes(department.id) && !previous.includes(source) && !previous.includes(`!${source}`)) {
          permissionOverrides = [...permissionOverrides, source];
        }
        return permissionOverrides === previous ? department : { ...department, permissionOverrides };
      });
      if (departments.some((department, index) => department !== settings.d.departments[index])) {
        db.writeRow('settings', settings.id, { ...settings.d, departments }, settings.p, null);
      }
    }
    db.setMeta(key, '1');
  });
}

/** Legacy import was available to bulletin managers who headed a department. Preserve their access once. */
function preserveBulletinImportAccess(db: NewsroomDatabase) {
  const key = 'bulletin_import_legacy_heads';
  if (db.getMeta(key) === '1') return;
  db.transaction(() => {
    const departments = departmentsOf(db.getRow('settings', SINGLETON_ID)?.d);
    const roles = db.listCollection('roles').map(row => row.d);
    for (const row of db.listCollection('users')) {
      const user = row.d as User;
      if (['SUPER_ADMIN', 'ADMIN'].includes(user.role) || !departmentsLedBy(user.id, departments).length) continue;
      const can = (permission: string) => evaluatePermission(user, permission, roles, departments);
      const own = user.customPermissions ?? [];
      if (!can('bulletins.manage') || assignedWorkOnly(can) || can('bulletins.import_excel') || own.includes('!bulletins.import_excel')) continue;
      db.writeRow('users', row.id, { ...user, customPermissions: [...own, 'bulletins.import_excel'] }, row.p, null);
    }
    db.setMeta(key, '1');
  });
}

/**
 * Newsroom/programmes focus: structured departments on users; program evaluations, guest ratings,
 * security clearances and the old shift field are retired.
 */
function migrateToDepartments(db: NewsroomDatabase) {
  if (db.getMeta('departments_migration') === '1') return;
  db.transaction(() => {
    for (const row of db.listCollection('users')) {
      const { securityClearance: _c, shift: _s, ...user } = row.d || {};
      const departments = departmentsOf(db.getRow('settings', 'singleton')?.d);
      const departmentId = departmentIdOf(user, departments);
      const customPermissions = Array.isArray(user.customPermissions)
        ? user.customPermissions.filter((p: string) => p !== 'episodes.evaluate')
        : user.customPermissions;
      db.writeRow('users', row.id, { ...user, departmentId, department: departmentName(departmentId, departments), customPermissions }, row.p, null);
    }
    for (const row of db.listCollection('roles')) {
      const perms: string[] = row.d?.permissions || [];
      if (perms.includes('episodes.evaluate')) {
        db.writeRow('roles', row.id, { ...row.d, permissions: perms.filter((p) => p !== 'episodes.evaluate') }, row.p, null);
      }
    }
    for (const row of db.listCollection('guests')) {
      if (row.d && 'rating' in row.d) {
        const { rating: _r, ...guest } = row.d;
        db.writeRow('guests', row.id, guest, row.p, null);
      }
    }
    db.dropRetiredCollection('programEvaluations');
    db.setMeta('departments_migration', '1');
  });
}

/**
 * One-off fixes to stored system roles. Producers could create stories but never
 * edit them again (news.edit_own was missing).
 */
function migrateRoleDefaults(db: NewsroomDatabase) {
  if (db.getMeta('roles_migration_arabic_names') !== '1') {
    // System role names were «اسم (English)»; the interface is Arabic-first, so keep the Arabic.
    db.transaction(() => {
      for (const row of db.listCollection('roles')) {
        const role = row.d;
        const name = typeof role?.nameAr === 'string' ? role.nameAr : '';
        const plain = name.replace(/\s*\([A-Za-z][^)]*\)\s*$/, '');
        if (role?.isSystemRole && plain && plain !== name) db.writeRow('roles', row.id, { ...role, nameAr: plain }, row.p, null);
      }
      db.setMeta('roles_migration_arabic_names', '1');
    });
  }
  if (db.getMeta('roles_migration_2') !== '1') {
    // Presenters may tick questions, not rewrite whole episodes.
    db.transaction(() => {
      for (const row of db.listCollection('roles')) {
        const role = row.d;
        if (role?.roleCode === 'PRESENTER' && role.isSystemRole && role.permissions?.includes('episodes.edit')) {
          db.writeRow('roles', row.id, { ...role, permissions: role.permissions.filter((p: string) => p !== 'episodes.edit') }, row.p, null);
        }
      }
      db.setMeta('roles_migration_2', '1');
    });
  }
  if (db.getMeta('roles_migration') === '1') return;
  db.transaction(() => {
    for (const row of db.listCollection('roles')) {
      const role = row.d;
      if (role?.roleCode === 'PRODUCER' && role.permissions?.includes('news.create') && !role.permissions.includes('news.edit_own')) {
        db.writeRow('roles', row.id, { ...role, permissions: [...role.permissions, 'news.edit_own'] }, row.p, null);
      }
    }
    db.setMeta('roles_migration', '1');
  });
}

/** Older seeds stored «Asia/Riyadh (GMT+3)», which is not a time zone: keep only the IANA name. */
function normalizeStationZone(db: NewsroomDatabase) {
  const row = db.getRow('settings', SINGLETON_ID);
  const zone = row?.d?.defaultTimezone;
  if (typeof zone !== 'string' || !/[\s(]/.test(zone.trim())) return;
  const clean = validZone(zone);
  if (clean) db.writeRow('settings', SINGLETON_ID, { ...row!.d, defaultTimezone: clean }, row!.p, null);
}

/** The user record's twoFactorEnabled flag must mirror real TOTP enrolment (never trust seeded/legacy values). */
function reconcileTwoFactorFlags(db: NewsroomDatabase) {
  db.transaction(() => {
    for (const row of db.listCollection('users')) {
      const actual = !!db.getCredentials(row.id)?.totpEnabled;
      if (!!row.d?.twoFactorEnabled !== actual) db.writeRow('users', row.id, { ...row.d, twoFactorEnabled: actual }, row.p, null);
    }
  });
}

/** Guarantees at least one account can sign in on a fresh installation. */
async function ensureAdministrator(db: NewsroomDatabase, config: AppConfig) {
  if (db.countCredentials() > 0) {
    await recoverExpiredFirstPassword(db, config);
    return;
  }
  if (browserSetupAvailable(db, config)) return;

  const email = (config.admin.email || 'admin@madar.local').toLowerCase();
  const generated = !config.admin.password;
  const weak = config.admin.password ? validatePasswordStrength(config.admin.password) : null;
  if (weak) throw new Error('ADMIN_PASSWORD must contain letters and digits (at least 10 characters)');
  const password = config.admin.password || generatePassword();
  const hash = await hashPassword(password);

  db.transaction(() => {
    let userId = db.findUserIdByEmail(email);
    if (!userId) {
      userId = newId('usr');
      const admin: User = {
        id: userId,
        fullName: config.admin.name,
        email,
        role: 'SUPER_ADMIN',
        avatarUrl: '/icon.svg',
        jobTitle: 'مدير النظام',
        department: 'غرفة التحرير',
        departmentId: 'newsroom',
        isActive: true,
        createdAt: new Date().toISOString(),
      };
      db.writeRow('users', userId, admin, -1, null);
    }
    // Whether generated or taken from ADMIN_PASSWORD (which stays in a file on disk), it is changed at first sign-in.
    db.setPassword(userId, email, hash, true);
    if (generated) trackFirstTemporaryPassword(db, config, userId);
    closeBrowserSetup(db);
  });

  if (generated) {
    // Printed exactly once; the admin is forced to change it at first sign-in.
    logger.warn('initial administrator created with an expiring password (change it at first login)', {
      email,
      password,
    });
  } else {
    logger.info('initial administrator created from ADMIN_PASSWORD (change it at first login, then remove ADMIN_PASSWORD from the environment file)', { email });
  }
}

// ---------- removing demo data ----------

const DEMO_USER_IDS = INITIAL_USERS.map((u) => u.id);

/** Every seeded demo record still in the database (by its fixed id), per collection. */
export function demoInventory(db: NewsroomDatabase): Partial<Record<CollectionName, string[]>> {
  const today = localDateString();
  const planned: [CollectionName, { id: string }[]][] = [
    ...DEMO_COLLECTIONS.filter(([collection]) => collection !== 'bulletinFormats'),
    ['resources', INITIAL_RESOURCES],
    ['diary', demoDiary(today)],
    ['bookings', demoBookings(today)],
  ];
  const out: Partial<Record<CollectionName, string[]>> = {};
  const add = (c: CollectionName, id: string) => {
    if (!db.getRow(c, id)) return;
    (out[c] ||= []).push(id);
  };
  for (const [c, items] of planned) items.forEach((it) => it && typeof it.id === 'string' && add(c, it.id));
  const demo = demoBulletin(today);
  const sample = db.getRow('bulletins', demo.bulletin.id);
  const seededStoryIds = new Set(demo.stories.map(({ id }) => id));
  const sampleStories = db.listCollection('bulletinStories').filter((row) => row.d?.bulletinId === demo.bulletin.id);
  // A sample used for editorial work and the materials attached to it must stay together.
  const removeSample = sample?.v === 1 && sampleStories.every((row) => seededStoryIds.has(row.id) && row.v === 1);
  if (removeSample) {
    add('bulletins', demo.bulletin.id);
    sampleStories.forEach(({ id }) => add('bulletinStories', id));
  }

  const formatsInUse = new Set(db.listCollection('bulletins')
    .filter(({ id }) => !removeSample || id !== demo.bulletin.id)
    .map(({ d }) => d?.formatId));
  for (const { id } of INITIAL_BULLETIN_FORMATS) {
    if (!formatsInUse.has(id) && db.getRow('bulletinFormats', id)?.v === 1) add('bulletinFormats', id);
  }
  return out;
}

export function demoUsersPresent(db: NewsroomDatabase, actingUserId: string): { id: string; fullName: string; email: string }[] {
  const canRemoveSuper = db.getRow('users', actingUserId)?.d.role === 'SUPER_ADMIN';
  return DEMO_USER_IDS.filter((id) => id !== actingUserId)
    .map((id) => db.getRow('users', id)?.d)
    .filter(u => u && (u.role !== 'SUPER_ADMIN' || canRemoveSuper))
    .map((u: any) => ({ id: u.id, fullName: u.fullName, email: u.email }));
}

/**
 * Deletes the seeded demo records (never data people created), optionally the demo accounts
 * (except the administrator doing it), and stops demo data from ever being seeded again.
 */
export function removeDemoData(db: NewsroomDatabase, opts: { includeUsers: boolean; actingUserId: string }) {
  const inventory = demoInventory(db);
  const removed: Record<string, number> = {};
  db.transaction(() => {
    for (const [c, ids] of Object.entries(inventory) as [CollectionName, string[]][]) {
      for (const id of ids) if (db.deleteRow(c, id, opts.actingUserId)) removed[c] = (removed[c] || 0) + 1;
    }
    if (opts.includeUsers) {
      for (const u of demoUsersPresent(db, opts.actingUserId)) {
        if (db.deleteRow('users', u.id, opts.actingUserId)) removed.users = (removed.users || 0) + 1;
        db.deleteCredentials(u.id);
        db.deleteUserSessions(u.id);
        db.deleteUserPushSubscriptions(u.id);
        db.deleteRow('notificationPrefs', u.id, opts.actingUserId);
      }
    }
    db.setMeta('demo_removed', '1');
    if (Object.keys(removed).length) db.setMeta('setup_review', newId('setup'));
  });
  return removed;
}
