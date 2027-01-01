import { Router } from 'express';
import { z } from 'zod';
import { effectiveDecision, type AffiliationHistory, type AffiliationKind } from '../shared/administrativeAffiliation';
import { departmentsOf, departmentOptionLabel } from '../shared/departments';
import { hasStationScopeRestriction, stationsOf } from '../shared/stations';
import { stationTimeZone } from '../shared/dates';
import { rosterDay } from '../shared/roster';
import { stationWall } from '../shared/stationTime';
import { recordAuditEntry } from './businessAudit';
import { canRead } from './policy';
import { moduleAllowed } from './moduleAccess';
import type { NewsroomDatabase } from './db';
import type { AuthContext } from './auth';
import type { reportBoundaries } from './managementScope';

const key = (kind: AffiliationKind, id: string) => 'management.affiliation.v1.' + kind + '.' + id;
export const affiliationRevision = 'management.affiliation.revision';
const identity = z.object({ kind: z.enum(['employee', 'department']), id: z.string().min(1).max(210) });
const command = identity.extend({
  station: z.string().max(210), from: z.string().refine(rosterDay), version: z.number().int().nonnegative(),
}).strict();
const read = (raw?: string | null): AffiliationHistory => raw ? JSON.parse(raw) : { version: 0, history: [] };

function options(db: NewsroomDatabase) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const teams = departmentsOf(settings);
  const stations = stationsOf(settings);
  const zone = stationTimeZone(settings?.defaultTimezone) || 'UTC';
  return {
    zone, today: stationWall(Date.now(), zone).date,
    stations: stations.map(({ id, name }) => ({ id, name })),
    departments: teams.filter(d => !d.archived).map(d => ({
      id: d.id, name: departmentOptionLabel(d, teams, stations, []),
    })),
  };
}

export function affiliationRouter(db: NewsroomDatabase) {
  const router = Router();
  router.use((req, res, next) => {
    const auth = req.auth!;
    if (auth.user.role !== 'SUPER_ADMIN' || hasStationScopeRestriction(auth.user) ||
        !['users.view', 'users.manage_roles_permissions', 'system.settings'].every(auth.can) ||
        !stationsOf(db.getRow('settings', 'singleton')?.d).every(s => moduleAllowed(auth, 'reports', s.id))) {
      res.status(403).json({ error: 'لا تملك صلاحية إدارة التبعية الإدارية.' });
      return;
    }
    next();
  });
  const valid = (auth: AuthContext, kind: AffiliationKind, id: string) => {
    if (kind === 'department') return options(db).departments.some(d => d.id === id);
    const user = db.getRow('users', id)?.d;
    return user && !user.deletedAt && canRead(auth, 'users', user);
  };
  router.get('/', (_req, res) => res.json({ data: options(db) }));
  router.get('/:kind/:id', (req, res) => {
    const parsed = identity.safeParse(req.params);
    if (!parsed.success || !valid(req.auth!, parsed.data.kind, parsed.data.id)) {
      res.status(404).json({ error: 'السجل غير متاح.' });
      return;
    }
    res.json({ data: read(db.getMeta(key(parsed.data.kind, parsed.data.id))) });
  });
  router.post('/', (req, res) => {
    const parsed = command.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'راجع التبعية وتاريخ السريان.' });
      return;
    }
    const { kind, id, from, station, version } = parsed.data;
    const result = db.transaction(() => {
      const revision = db.lockMeta(affiliationRevision, '0');
      const destination = options(db).stations.find(s => s.id === station);
      if (!valid(req.auth!, kind, id) || (station && !destination)) return 'invalid';
      const subject = key(kind, id);
      const ledger = read(db.getMeta(subject));
      if (version !== ledger.version) return 'conflict';
      if (ledger.history.length >= 256) return 'full';
      const decision = { from, station, stationName: destination?.name || '', recordedAt: new Date().toISOString() };
      ledger.history.push(decision);
      ledger.version++;
      db.setMeta(subject, JSON.stringify(ledger));
      db.setMeta(affiliationRevision, String(Number(revision) + 1));
      recordAuditEntry(db, req.auth!.user, 'ADMINISTRATIVE_AFFILIATION_CHANGED',
        kind === 'employee' ? 'USER' : 'DEPARTMENT', id, 'SECURITY',
        JSON.stringify({ version: ledger.version, from, station }));
      return ledger;
    });
    if (typeof result === 'string') {
      const error = result === 'conflict' ? 'تغيّر السجل. أعد فتح النافذة.' :
        result === 'full' ? 'بلغ سجل التبعية الحد الأقصى. راجع مسؤول النظام.' : 'تحقق من الحساب والقسم والمحطة.';
      res.status(result === 'invalid' ? 400 : 409).json({ error });
      return;
    }
    res.json({ data: result });
  });
  return router;
}

/** Resolve only for already authorized rows. A hidden override must never fall
 * through to an unrelated department. No lookup uses a station as a grant. */
export function reportAffiliation(db: NewsroomDatabase, scope: ReturnType<typeof reportBoundaries>, zone: string) {
  const employees = new Set(scope.employees.map(u => u.id));
  const departments = new Set(scope.departments.map(d => d.id));
  const stations = new Set(scope.stations.map(s => s.id));
  const raw = db.metadataForKeys([
    ...scope.employees.map(u => key('employee', u.id)),
    ...scope.departments.map(d => key('department', d.id)),
  ]);
  const histories = new Map(Array.from(raw, ([id, text]) => [id, read(text).history]));
  return (at: string, employee?: string, department?: string) => {
    if (!employee || !employees.has(employee) || !histories.size) return;
    const day = rosterDay(at) ? at : Number.isFinite(Date.parse(at)) ? stationWall(Date.parse(at), zone).date : '';
    if (!day) return;
    let selected = effectiveDecision(histories.get(key('employee', employee)) || [], day);
    if (!selected?.station && department && departments.has(department)) {
      selected = effectiveDecision(histories.get(key('department', department)) || [], day);
    }
    if (selected?.station && stations.has(selected.station) && (!scope.oversight || scope.oversight.allows(selected.station, department))) {
      return selected.stationName;
    }
  };
}
