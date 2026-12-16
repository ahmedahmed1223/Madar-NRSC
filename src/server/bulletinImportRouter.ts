import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { BULLETIN_IMPORT_STATUSES, BULLETIN_IMPORT_TASK_MODES, importedStoryDuration,
  MAX_BULLETIN_DURATION_SECONDS, resolveBulletinImportTaskMode } from '../shared/bulletinImport';
import { BULLETIN_KIND_ID, BULLETIN_STORY_KIND_ID, STORY_TYPES, bulletinError, storyError } from '../shared/bulletins';
import { departmentsOf, departmentWorkScope, findDepartmentId } from '../shared/departments';
import { fromLocalInputValue, stationTimeZone } from '../shared/dates';
import { newId } from '../shared/ids';
import { assignedWorkOnly } from '../shared/assignedWork';
import { assignmentScope } from '../shared/assignmentScope';
import type { User } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { BusinessWriteError } from './postgres/businessCommands';
import type { SyncService } from './sync';
import { canRead } from './policy';
import { moduleAllowed } from './moduleAccess';
import { writeNotification } from './notifications';
import { recordWorkLogCompletion } from './workLogCompletions';
import { isLockActive, lockIdFor } from '../shared/collections';
import type { BulletinReimportPlan } from '../shared/bulletinImport';

const memberId = z.string().min(1).max(160);
const rowSchema = z.object({
  row: z.number().int().positive(),
  slug: z.string().trim().min(1).max(180),
  type: z.enum(STORY_TYPES.map(type => type.id)),
  storyKindId: z.string().regex(BULLETIN_STORY_KIND_ID).optional(),
  script: z.string().max(20_000),
  notes: z.string().max(4000).optional(),
  editorId: memberId.optional(),
  montageId: memberId.optional(),
  durationSeconds: z.number().int().min(0).max(MAX_BULLETIN_DURATION_SECONDS).optional(),
});
const importSchema = z.object({
  key: z.uuid(),
  title: z.string().trim().min(1).max(160),
  date: z.iso.date(),
  time: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/),
  minutes: z.number().int().min(1).max(360),
  kind: z.string().regex(BULLETIN_KIND_ID),
  programmeId: memberId.optional(),
  bulletinStatus: z.enum(BULLETIN_IMPORT_STATUSES.map(status => status.id)).default('PLANNING'),
  includeVideoDurations: z.boolean().default(false),
  taskMode: z.enum(BULLETIN_IMPORT_TASK_MODES),
  rows: z.array(rowSchema).min(1).max(150),
  reimport: z.object({ bulletinId: memberId, revision: z.string().length(64), selected: z.array(z.number().int().positive()).min(1).max(150) }).optional(),
});

function importContext(db: NewsroomDatabase, auth: AuthContext) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const departments = departmentsOf(settings);
  const scope = departmentWorkScope(auth.user.id, departments);
  const admin = ['ADMIN', 'SUPER_ADMIN'].includes(auth.user.role);
  const allowed = moduleAllowed(auth, 'bulletins', auth.user.stationId) &&
    auth.can('bulletins.import_excel') && !assignedWorkOnly(auth.can);
  const tasksEnabled = allowed && moduleAllowed(auth, 'tasks', auth.user.stationId) && auth.can('tasks.create_assign');
  const canImportAired = auth.can('bulletins.manage') || auth.can('bulletins.approve');
  const eligibility = assignmentScope(auth.user, settings);
  const staff = allowed ? db.listCollection('users').map(row => row.d as User).filter(user =>
    user.id === auth.user.id || ((admin || !!scope.departmentFor(user) || (tasksEnabled && !scope.led.length)) &&
      !eligibility.errorFor(user))) : [];
  return { allowed, staff, settings, departments, tasksEnabled, canImportAired };
}

type ImportPayload = Omit<z.output<typeof importSchema>, 'key'>;
type ImportResult = { id: string; stories: number; tasks: number; completedTasks: number };

function compareImport(db: NewsroomDatabase, auth: AuthContext, payload: ImportPayload): BulletinReimportPlan | null {
  const matches = db.listCollection('bulletins').filter(({ d }) => !d.deletedAt && d.stationId === auth.user.stationId &&
    d.date === payload.date && d.startTime === payload.time && d.title === payload.title && d.kind === payload.kind &&
    d.programmeId === payload.programmeId && canRead(auth, 'bulletins', d));
  if (!matches.length) return null;
  if (matches.length !== 1) throw new BusinessWriteError(409, 'يوجد أكثر من عدد مطابق. راجع التاريخ ووقت النشرة والعنوان.');
  const [bulletin] = matches;
  if (bulletin.d.status === 'ON_AIR' || db.getRow('onAir', bulletin.id)?.d.status === 'LIVE') {
    throw new BusinessWriteError(409, 'لا يمكن إعادة استيراد نشرة على الهواء.');
  }
  const records = db.listCollection('bulletinStories').filter(row => !row.d.deletedAt && row.d.bulletinId === bulletin.id)
    .sort((a, b) => a.id.localeCompare(b.id));
  const changes: BulletinReimportPlan['changes'] = [];
  const seen = new Set<number>();
  for (const row of payload.rows) {
    if (seen.has(row.row)) throw new BusinessWriteError(400, 'رقم الصف مكرر.');
    seen.add(row.row);
    const same = records.filter(record => record.d.slug === row.slug);
    const item = { row: row.row, slug: row.slug };
    if (same.length > 1 || payload.rows.some(other => row !== other && other.slug === row.slug)) {
      changes.push({ ...item, kind: 'blocked' });
      continue;
    }
    const current = same[0];
    if (!current) {
      changes.push({ ...item, kind: 'append', to: row.durationSeconds });
      continue;
    }
    const duration = importedStoryDuration(row.type, row.durationSeconds, payload.includeVideoDurations);
    const field = 'clipSeconds' in duration ? 'clipSeconds' : 'manualSeconds';
    const to = duration[field];
    if (current.d.type !== row.type || current.d.script !== row.script) {
      changes.push({ ...item, kind: 'blocked', storyId: current.id });
    } else if (to !== undefined && to !== current.d[field]) {
      const locked = isLockActive(db.getRow('editLocks', lockIdFor('bulletinStories', current.id))?.d);
      changes.push({ ...item, kind: current.d.status === 'DRAFT' && !locked && !current.d.killed ? 'duration' : 'blocked',
        storyId: current.id, from: current.d[field], to });
    }
  }
  const revision = createHash('sha256').update(JSON.stringify([bulletin.id, bulletin.v, records.map(r => [r.id, r.v]),
    payload.rows, payload.includeVideoDurations, changes])).digest('hex');
  return { bulletinId: bulletin.id, revision, changes };
}

/** Called by the business dispatcher with a fresh actor inside the revision-locked transaction. */
export function commitBulletinImport(db: NewsroomDatabase, auth: AuthContext, payload: ImportPayload,
  idempotencyKey: string, ip?: string): ImportResult {
  const scope = importContext(db, auth);
  if (!scope.allowed) throw new BusinessWriteError(403, 'لا تملك صلاحية استيراد إعداد النشرة.');
  if (payload.bulletinStatus === 'DONE' && !scope.canImportAired) {
    throw new BusinessWriteError(403, 'يتطلب توثيق نشرة مذاعة صلاحية إدارة النشرات أو اعتمادها. اختر «قيد الإعداد».');
  }
  if (payload.programmeId) {
    const programme = db.getRow('programs', payload.programmeId)?.d;
    if (!programme || programme.deletedAt || !canRead(auth, 'programs', programme)) {
      throw new BusinessWriteError(403, 'البرنامج المحدد غير متاح.');
    }
  }
  const taskMode = resolveBulletinImportTaskMode(payload.taskMode, payload.bulletinStatus, scope.tasksEnabled);
  if (taskMode !== 'none' && !scope.tasksEnabled) {
    throw new BusinessWriteError(403, 'لا تملك صلاحية إنشاء التكليفات.');
  }
  const people = new Map(scope.staff.map(user => [user.id, user]));
  if (payload.rows.some(row => [row.editorId, row.montageId].some(id => id && !people.has(id)))) {
    throw new BusinessWriteError(403, 'أحد الموظفين المحددين خارج نطاق القسم.');
  }
  const date = fromLocalInputValue(payload.date + 'T' + payload.time, stationTimeZone(scope.settings?.defaultTimezone));
  const isFuture = Date.parse(date) > Date.now();
  if (payload.bulletinStatus === 'DONE' && isFuture) {
    throw new BusinessWriteError(400, 'موعد النشرة لم يحن بعد. عدّل اليوم والوقت أو اختر «قيد الإعداد».');
  }
  if (taskMode === 'COMPLETED' && isFuture) {
    throw new BusinessWriteError(400, 'لا يمكن توثيق تكليف منجز بتاريخ مستقبلي.');
  }
  const receipt = 'bulletin_import:' + createHash('sha256').update(JSON.stringify([auth.user.id, idempotencyKey])).digest('hex');
  const previous = db.lockMeta(receipt, '');
  const selection = payload.reimport && createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  if (previous) {
    const saved = JSON.parse(previous);
    if (saved.selection !== selection) throw new BusinessWriteError(409, 'تغيّرت الفروق أو الصفوف المحددة بعد الحفظ. أعد المقارنة.');
    return saved.result ?? saved;
  }
  const now = new Date().toISOString();
  const update = payload.reimport;
  const plan = update && compareImport(db, auth, payload);
  if (update && (!plan || plan.revision !== update.revision || plan.bulletinId !== update.bulletinId)) {
    throw new BusinessWriteError(409, 'تغيّرت النشرة أو قفل إحدى القصص. أعد المقارنة قبل تطبيق الفروق.');
  }
  if (update && !auth.can('bulletins.manage') && !auth.can('bulletins.edit')) {
    throw new BusinessWriteError(403, 'تحتاج صلاحية تحرير النشرات لتطبيق الفروق.');
  }
  const id = plan?.bulletinId ?? newId('bul');
  const bulletin = {
    id, title: payload.title, kind: payload.kind, date: payload.date, startTime: payload.time,
    plannedSeconds: payload.minutes * 60,
    ...(scope.canImportAired ? { editorId: auth.user.id, editorName: auth.user.fullName } : {}),
    anchors: [], status: payload.bulletinStatus, createdAt: now, updatedAt: now,
    programmeId: payload.programmeId, stationId: auth.user.stationId,
  };
  const invalidBulletin = bulletinError(bulletin, scope.settings);
  if (invalidBulletin) throw new BusinessWriteError(400, invalidBulletin);
  const selected = plan?.changes.filter(change => update?.selected.includes(change.row) && change.kind !== 'blocked');
  if (selected && selected.length !== update?.selected.length) throw new BusinessWriteError(409, 'راجع الفروق المختارة.');
  const rows = selected ? payload.rows.filter(row => selected.some(change => change.row === row.row && change.kind === 'append')) : payload.rows;
  const existing = plan ? db.listCollection('bulletinStories').filter(row => row.d.bulletinId === id && !row.d.deletedAt) : [];
  const lastRank = existing.reduce((max, row) => Math.max(max, Number(row.d.rank) || 0), 0);
  const stories = rows.map((row, index) => {
    const writer = row.editorId ? people.get(row.editorId) : undefined;
    const story = { id: newId('bst'), bulletinId: id, rank: lastRank + (index + 1) * 1000,
      slug: row.slug, type: row.type, storyKindId: row.storyKindId, script: row.script, status: 'DRAFT',
      ...importedStoryDuration(row.type, row.durationSeconds, payload.includeVideoDurations),
      directorNotes: row.notes, writerId: writer?.id || auth.user.id, writerName: writer?.fullName || auth.user.fullName,
      createdAt: now, updatedAt: now };
    const invalidStory = storyError(story, scope.settings);
    if (invalidStory) throw new BusinessWriteError(400, `الصف ${row.row}: ${invalidStory}`);
    return story;
  });
  if (!plan) db.writeRow('bulletins', id, bulletin, 0, auth.user.id);
  for (const change of selected ?? []) {
    if (change.kind !== 'duration' || !change.storyId) continue;
    const current = existing.find(record => record.id === change.storyId)!;
    const source = payload.rows.find(row => row.row === change.row)!;
    const next = { ...current.d, ...importedStoryDuration(source.type, change.to, payload.includeVideoDurations), updatedAt: now };
    const invalid = storyError(next, scope.settings, current.d);
    if (invalid) throw new BusinessWriteError(400, invalid);
    db.recordHistory('bulletinStories', current.id, current.v, current.d, auth.user.id, auth.user.fullName);
    db.writeRow('bulletinStories', current.id, next, current.p, auth.user.id);
  }
  let tasks = 0;
  for (const [index, story] of stories.entries()) {
    db.writeRow('bulletinStories', story.id, story, index, auth.user.id);
    if (taskMode === 'none') continue;
    const row = rows[index];
    const assignments = [[row.editorId, 'تحرير'], [row.montageId, 'مونتاج']] as const;
    for (const [assigneeId, action] of assignments) {
      const person = assigneeId && people.get(assigneeId);
      if (!person) continue;
      const taskId = newId('tsk');
      const status = taskMode;
      const completedAt = status === 'COMPLETED' ? date : undefined;
      const workDate = status === 'COMPLETED' ? payload.date : undefined;
      const task = { id: taskId, title: action + ' · ' + story.slug, priority: 'MEDIUM', status,
        assigneeId: person.id, assigneeName: person.fullName, creatorId: auth.user.id, creatorName: auth.user.fullName,
        departmentId: findDepartmentId(person, scope.departments) || person.departmentId || findDepartmentId(auth.user, scope.departments),
        stationId: person.stationId,
        relatedEntityType: 'BULLETIN_STORY', relatedEntityId: story.id, relatedEntityTitle: story.slug,
        createdAt: now, completedAt, workDate,
        statusHistory: [{ status, at: completedAt ?? now, byId: auth.user.id, reason: 'استيراد إعداد النشرة' }] };
      db.writeRow('tasks', taskId, task, 0, auth.user.id);
      recordWorkLogCompletion(db, 'tasks', task);
      if (status === 'TODO' && person.id !== auth.user.id) {
        writeNotification(db, {
          userId: person.id,
          senderId: auth.user.id,
          category: 'assignment',
          title: 'تكليف جديد من إعداد النشرة',
          message: `${action} · ${story.slug} (${payload.title})`,
          linkUrl: `/tasks/${encodeURIComponent(taskId)}`,
        });
      }
      tasks++;
    }
  }
  const taskModeSummary =
    taskMode === 'COMPLETED'
      ? `، ${tasks} تكليفات موثقة كمنجزة في سجل العمل`
      : taskMode === 'TODO'
        ? `، ${tasks} تكليفات جديدة`
        : '';
  const auditDetails = `استيراد إعداد نشرة «${payload.title}» (${payload.date} ${payload.time}) — ${stories.length} قصص${taskModeSummary}` +
    (selected ? ' · تطبيق فروق الصفوف ' + selected.map(change => change.row).join('، ') : '');
  const auditId = newId('aud');
  db.writeRow(
    'auditLogs',
    auditId,
    {
      id: auditId,
      userId: auth.user.id,
      userName: auth.user.fullName,
      userRole: auth.user.role,
      actionType: 'BULLETIN_IMPORT',
      targetEntity: 'BULLETIN',
      targetId: id,
      severity: 'INFO',
      details: auditDetails,
      ipAddress: ip || 'unknown',
      timestamp: now,
    },
    db.positionBounds('auditLogs').min - 1,
    auth.user.id
  );
  const activityId = newId('act');
  db.writeRow(
    'activityLogs',
    activityId,
    {
      id: activityId,
      userId: auth.user.id,
      userName: auth.user.fullName,
      userRole: auth.user.role,
      action: 'BULLETIN_IMPORT',
      entityType: 'BULLETIN',
      entityId: id,
      entityTitle: payload.title,
      summaryAr: auditDetails,
      timestamp: now,
    },
    db.positionBounds('activityLogs').min - 1,
    auth.user.id
  );
  const saved = { id, stories: existing.length + stories.length, tasks, completedTasks: taskMode === 'COMPLETED' ? tasks : 0 };
  db.setMeta(receipt, JSON.stringify(selection ? { selection, result: saved } : saved));
  return saved;
}

export function bulletinImportRouter(db: NewsroomDatabase, sync: SyncService): Router {
  const router = Router();
  router.get('/options', (req, res) => {
    const scope = importContext(db, req.auth!);
    if (!scope.allowed) { res.status(403).json({ error: 'تحتاج إلى صلاحية «استيراد إعداد نشرة من Excel» وإتاحة وحدة النشرات في محطتك.' }); return; }
    res.json({
      staff: scope.staff.map(({ id, fullName, stationId }) => ({ id, fullName, stationId })),
      programmes: db.listCollection('programs').filter(row => row.d && !row.d.deletedAt && canRead(req.auth!, 'programs', row.d))
        .map(row => ({ id: row.id, title: row.d.title || row.d.name || row.id })),
      tasksEnabled: scope.tasksEnabled,
      canImportAired: scope.canImportAired,
    });
  });
  router.post('/compare', (req, res) => {
    const auth = req.auth!;
    if (!importContext(db, auth).allowed) { res.status(403).json({ error: 'لا تملك صلاحية الاستيراد.' }); return; }
    const parsed = importSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'راجع بيانات النشرة.' }); return; }
    try {
      res.json({ plan: compareImport(db, auth, parsed.data) });
    } catch (error) {
      if (!(error instanceof BusinessWriteError)) throw error;
      res.status(409).json({ error: error.message });
    }
  });
  router.post('/', async (req, res) => {
    const parsed = importSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'راجع بيانات النشرة والصفوف المحددة.' }); return; }
    const { key: idempotencyKey, ...payload } = parsed.data;
    const result = await sync.runBusiness(req.auth!, { kind: 'bulletinImport', input: { payload, idempotencyKey } }, req.ip);
    res.status(201).json(result);
  });
  return router;
}
