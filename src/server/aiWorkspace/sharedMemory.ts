import { createHash } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  aiWorkspaceSharedMemoryLimit, aiWorkspaceSharedMemoryResponseSchema,
  aiWorkspaceSharedMemoryItemSchema, aiWorkspaceSharedMemoryScope, aiWorkspaceSharedMemoryStateSchema,
  createAiWorkspaceSharedMemorySchema, deleteAiWorkspaceSharedMemorySchema,
  updateAiWorkspaceSharedMemorySchema, type AiWorkspaceSharedMemoryItem,
  type AiWorkspaceSharedMemoryScope, type AiWorkspaceSharedMemoryState,
} from '../../shared/aiWorkspaceSharedMemory';
import { departmentMemberStation, departmentStationIds, departmentsOf, findDepartmentId } from '../../shared/departments';
import { rosterScope } from '../../shared/rosterScope';
import { stationGroupsOf, stationScope, stationsOf } from '../../shared/stations';
import { currentBusinessActor, requireAuth, type AuthContext } from '../auth';
import { recordAuditEntry } from '../businessAudit';
import type { NewsroomDatabase } from '../db';
import { BusinessWriteError } from '../postgres/businessCommands';
import { moduleAllowed } from '../moduleAccess';

const itemId = z.string().regex(/^ai-shared-memory-[a-f0-9]{64}$/);
const routeScopes = ['institution', 'station', 'department'] as const;
const maxContextCharacters = 2400;
type ScopeDescriptor = { kind: AiWorkspaceSharedMemoryScope; id: string; label: string; canEdit: boolean };
type MemoryDb = NewsroomDatabase;

function emptyState(): AiWorkspaceSharedMemoryState { return { version: 0, items: [] }; }
function storageKey(scope: Pick<ScopeDescriptor, 'kind' | 'id'>) {
  return 'aiWorkspace:shared-memory:' + createHash('sha256').update(JSON.stringify([scope.kind, scope.id])).digest('hex');
}

function readState(value: string | null): AiWorkspaceSharedMemoryState {
  if (value === null) return emptyState();
  try {
    const parsed = aiWorkspaceSharedMemoryStateSchema.safeParse(JSON.parse(value));
    if (parsed.success) return parsed.data;
  } catch { /* Refuse malformed data without returning saved text. */ }
  throw new BusinessWriteError(503, 'تعذّر التحقق من الذاكرة المشتركة المحفوظة.');
}

function freshActor(db: NewsroomDatabase, actor: AuthContext, hold = false) {
  const fresh = currentBusinessActor(db, { userId: actor.user.id, sessionId: actor.sessionId }, hold);
  if (!fresh || fresh.user.id !== actor.user.id) throw new BusinessWriteError(401, 'انتهت صلاحية الجلسة. سجّل الدخول مجددًا.');
  if (!(hold ? fresh.moduleAllowsNewWork?.('aiWorkspace') : fresh.moduleAllowed?.('aiWorkspace'))) {
    throw new BusinessWriteError(403, 'مساحة المساعد غير متاحة لهذا الحساب.');
  }
  return fresh;
}

function resolveScopes(db: NewsroomDatabase, actor: AuthContext, hold = false): ScopeDescriptor[] {
  const current = freshActor(db, actor, hold);
  const settings = db.getRow('settings', 'singleton')?.d;
  const stations = stationsOf(settings);
  const departments = departmentsOf(settings);
  const stationId = current.user.stationId && stations.some(item => item.id === current.user.stationId)
    ? current.user.stationId : undefined;
  const departmentId = findDepartmentId(current.user, departments);
  const department = departments.find(item => item.id === departmentId && !item.archived);
  const station = stationId ? stations.find(item => item.id === stationId) : undefined;
  const allowedFor = (scopeStationId?: string) => moduleAllowed(current, 'aiWorkspace', scopeStationId);
  const descriptors: ScopeDescriptor[] = [];
  if (allowedFor(stationId)) {
    descriptors.push({ kind: 'institution', id: 'institution', label: 'المؤسسة',
      canEdit: ['ADMIN', 'SUPER_ADMIN'].includes(current.user.role) && current.can('system.settings') });
  }
  if (station && allowedFor(station.id)) {
    const stationManageIds = stationScope(stations, current.user, stationGroupsOf(settings));
    descriptors.push({ kind: 'station', id: station.id, label: station.name,
      canEdit: current.can('system.settings') || current.can('roster.manage') && stationManageIds.has(station.id) });
  }
  if (department && allowedFor(stationId)) {
    const departmentStations = departmentStationIds(department, departments);
    const departmentOwnsCurrentStation = !stationId || departmentStations === undefined || departmentStations.includes(stationId);
    const inferredStation = departmentMemberStation(stationId, department, departments);
    if (departmentOwnsCurrentStation && (!inferredStation || allowedFor(inferredStation))) {
      const managers = rosterScope(current.user, current.can, settings);
      descriptors.push({ kind: 'department', id: department.id, label: department.name,
        canEdit: managers.canManageDepartment(department.id) });
    }
  }
  return descriptors;
}

function findScope(db: NewsroomDatabase, actor: AuthContext, kind: AiWorkspaceSharedMemoryScope, write = false, hold = false) {
  const descriptor = resolveScopes(db, actor, hold).find(scope => scope.kind === kind);
  if (!descriptor || write && !descriptor.canEdit) throw new BusinessWriteError(403, 'لا تملك صلاحية قراءة أو إدارة ذاكرة هذا النطاق.');
  if (write && hold) {
    const fresh = freshActor(db, actor, true);
    const again = resolveScopes(db, fresh, true).find(scope => scope.kind === kind);
    if (!again || !again.canEdit || again.id !== descriptor.id) throw new BusinessWriteError(403, 'تغيّرت صلاحية إدارة الذاكرة. أعد تحميل النطاق.');
    return again;
  }
  return descriptor;
}

/** Runtime helper. Caller must supply an authenticated actor and invoke only after explicit opt-in. */
export function readWorkspaceSharedMemory(db: MemoryDb, actor: AuthContext, hold = false) {
  const scopes = resolveScopes(db, actor, hold);
  let remaining = maxContextCharacters;
  const items: { scope: AiWorkspaceSharedMemoryScope; scopeLabel: string; key: string; text: string }[] = [];
  for (const scope of scopes) {
    const raw = hold ? db.lockMeta(storageKey(scope), JSON.stringify(emptyState())) : db.getMeta(storageKey(scope));
    const state = readState(raw);
    for (const item of state.items.filter(entry => entry.enabled)) {
      if (remaining <= 0) break;
      const text = item.text.slice(0, remaining);
      items.push({ scope: scope.kind, scopeLabel: scope.label, key: item.key, text });
      remaining -= text.length + item.key.length + 12;
    }
    if (remaining <= 0) break;
  }
  return { items };
}

function itemIdFor(scope: ScopeDescriptor, key: string) {
  return 'ai-shared-memory-' + createHash('sha256').update(JSON.stringify([scope.kind, scope.id, key.normalize('NFC').trim().toLowerCase()])).digest('hex');
}

function authorizedActor(db: NewsroomDatabase, req: Request, hold = false) {
  const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, hold);
  if (!actor) throw new BusinessWriteError(401, 'انتهت صلاحية الجلسة. سجّل الدخول مجددًا.');
  return actor;
}

/** Shared factual preferences, stored locally per institution/station/department with fresh ACL checks. */
export function aiWorkspaceSharedMemoryRouter(db: NewsroomDatabase): Router {
  const router = Router();
  router.use(requireAuth, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  router.get('/shared-memory', (req, res) => {
    const data = db.transaction(() => {
      const actor = authorizedActor(db, req);
      const scopes = resolveScopes(db, actor).map(scope => {
        const state = readState(db.getMeta(storageKey(scope)));
        return { kind: scope.kind, label: scope.label, canEdit: scope.canEdit, version: state.version, items: state.items };
      });
      return aiWorkspaceSharedMemoryResponseSchema.parse({ scopes });
    });
    res.json({ data });
  });

  router.post('/shared-memory/:scope', (req, res) => {
    const kind = aiWorkspaceSharedMemoryScope.safeParse(req.params.scope);
    const input = createAiWorkspaceSharedMemorySchema.safeParse(req.body);
    if (!kind.success || !routeScopes.includes(kind.data)) throw new BusinessWriteError(404, 'نطاق الذاكرة غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'بيانات المعلومة أو التفضيل غير صالحة.');
    const result = db.transaction(() => {
      const actor = authorizedActor(db, req, true);
      const scope = findScope(db, actor, kind.data, true, true);
      const key = storageKey(scope);
      const state = readState(db.lockMeta(key, JSON.stringify(emptyState())));
      if (state.version !== input.data.version) throw new BusinessWriteError(409, 'تغيّرت ذاكرة النطاق. حدّثها قبل الحفظ.');
      if (state.items.length >= aiWorkspaceSharedMemoryLimit) throw new BusinessWriteError(409, 'بلغ هذا النطاق الحد الأقصى من الملاحظات.');
      const id = itemIdFor(scope, input.data.key);
      if (state.items.some(item => item.id === id)) throw new BusinessWriteError(409, 'يوجد عنصر بهذا العنوان في النطاق.');
      const now = new Date().toISOString();
      const item: AiWorkspaceSharedMemoryItem = { id, key: input.data.key, text: input.data.text, enabled: true,
        createdAt: now, updatedAt: now, updatedBy: actor.user.id };
      const next = aiWorkspaceSharedMemoryStateSchema.parse({ version: state.version + 1, items: [...state.items, item] });
      db.setMeta(key, JSON.stringify(next));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_SHARED_MEMORY_ADDED', 'AI_WORKSPACE_MEMORY', scope.kind, 'INFO',
        `إضافة معلومة أو تفضيل إلى نطاق ${scope.kind}`, req.ip);
      return { kind: scope.kind, label: scope.label, canEdit: scope.canEdit, version: next.version, items: next.items };
    });
    res.status(201).json({ data: result });
  });

  router.patch('/shared-memory/:scope/:id', (req, res) => {
    const kind = aiWorkspaceSharedMemoryScope.safeParse(req.params.scope);
    const id = itemId.safeParse(req.params.id);
    const input = updateAiWorkspaceSharedMemorySchema.safeParse(req.body);
    if (!kind.success || !routeScopes.includes(kind.data) || !id.success) throw new BusinessWriteError(404, 'عنصر الذاكرة غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'بيانات تعديل الذاكرة غير صالحة.');
    const data = db.transaction(() => {
      const actor = authorizedActor(db, req, true);
      const scope = findScope(db, actor, kind.data, true, true);
      const key = storageKey(scope);
      const state = readState(db.lockMeta(key));
      if (state.version !== input.data.version) throw new BusinessWriteError(409, 'تغيّرت ذاكرة النطاق. حدّثها قبل التعديل.');
      const index = state.items.findIndex(item => item.id === id.data);
      if (index < 0) throw new BusinessWriteError(404, 'عنصر الذاكرة غير متاح.');
      const old = state.items[index]!;
      const nextItem = aiWorkspaceSharedMemoryItemSchema.parse({ ...old,
        key: input.data.key ?? old.key, text: input.data.text ?? old.text, enabled: input.data.enabled ?? old.enabled,
        updatedAt: new Date().toISOString(), updatedBy: actor.user.id,
      });
      if (nextItem.key !== old.key && state.items.some(item => item.id !== old.id && item.key.toLowerCase() === nextItem.key.toLowerCase())) {
        throw new BusinessWriteError(409, 'يوجد عنصر بهذا العنوان في النطاق.');
      }
      const items = state.items.slice(); items[index] = nextItem;
      const next = aiWorkspaceSharedMemoryStateSchema.parse({ version: state.version + 1, items });
      db.setMeta(key, JSON.stringify(next));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_SHARED_MEMORY_UPDATED', 'AI_WORKSPACE_MEMORY', scope.kind, 'INFO',
        `تحديث عنصر في نطاق ${scope.kind}`, req.ip);
      return { kind: scope.kind, label: scope.label, canEdit: scope.canEdit, version: next.version, items: next.items };
    });
    res.json({ data });
  });

  router.delete('/shared-memory/:scope/:id', (req, res) => {
    const kind = aiWorkspaceSharedMemoryScope.safeParse(req.params.scope);
    const id = itemId.safeParse(req.params.id);
    const input = deleteAiWorkspaceSharedMemorySchema.safeParse(req.body);
    if (!kind.success || !routeScopes.includes(kind.data) || !id.success) throw new BusinessWriteError(404, 'عنصر الذاكرة غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'نسخة الذاكرة غير صالحة.');
    const data = db.transaction(() => {
      const actor = authorizedActor(db, req, true);
      const scope = findScope(db, actor, kind.data, true, true);
      const key = storageKey(scope);
      const state = readState(db.lockMeta(key));
      if (state.version !== input.data.version) throw new BusinessWriteError(409, 'تغيّرت ذاكرة النطاق. حدّثها قبل الحذف.');
      if (!state.items.some(item => item.id === id.data)) throw new BusinessWriteError(404, 'عنصر الذاكرة غير متاح.');
      const next = aiWorkspaceSharedMemoryStateSchema.parse({ version: state.version + 1, items: state.items.filter(item => item.id !== id.data) });
      db.setMeta(key, JSON.stringify(next));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_SHARED_MEMORY_REMOVED', 'AI_WORKSPACE_MEMORY', scope.kind, 'INFO',
        `حذف عنصر من نطاق ${scope.kind}`, req.ip);
      return { kind: scope.kind, label: scope.label, canEdit: scope.canEdit, version: next.version, items: next.items };
    });
    res.json({ data });
  });

  return router;
}
