import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { addDaysIso } from '../shared/dates';
import { departmentIdOf, departmentsOf } from '../shared/departments';
import { rosterScope } from '../shared/rosterScope';
import { rosterHours, rosterEntryWindow } from '../shared/roster';
import { leaveOverlaps, leaveOverlapsShift, leavePeriodError, type LeaveRequest, type LeaveStatus, type ApprovedLeave } from '../shared/rosterLeaves';
import type { NewsroomDatabase } from './db';
import type { AuthContext } from './auth';
import type { User } from '../types';
import { moduleAllowed } from './moduleAccess';
import { stationBindingVisible } from './policy';
import { projectDatabaseRoster } from './rosterProjection';
import { recordAuditEntry } from './businessAudit';

const period = z.object({ from: z.iso.date(), to: z.iso.date() });
const submission = period.extend({ type: z.enum(['ANNUAL', 'SICK', 'PERSONAL', 'EMERGENCY', 'OTHER']),
  start: z.string().optional(), end: z.string().optional(), reason: z.string().trim().max(500).optional() }).strict();
const action = z.object({ action: z.enum(['APPROVE', 'REJECT', 'WITHDRAW']), note: z.string().trim().max(500).optional(), userId: z.string().optional() }).strict();
const prefix = 'roster:leave:v1:';
const encode = (value: string) => Buffer.from(value).toString('base64url');
const keyFor = (userId: string) => prefix + encode(userId);
const rowsOf = (db: NewsroomDatabase, userId: string): LeaveRequest[] => JSON.parse(db.getMeta(keyFor(userId)) ?? '[]');
export function approvedRosterLeaves(db: NewsroomDatabase, userIds: string[], from: string, to: string): ApprovedLeave[] {
  return userIds.flatMap(userId => rowsOf(db,userId).filter(row => row.status === 'APPROVED' && row.from <= to && row.to >= from).map(({from,to,start,end})=>({userId,from,to,start,end})));
}
const active = (row: LeaveRequest) => row.status === 'PENDING' || row.status === 'APPROVED';

export function rosterLeavesRouter(db: NewsroomDatabase): Router {
  const router = Router();
  const fail = (res: Response, status: number, error: string) => res.status(status).json({ error });
  const settings = () => db.getRow('settings', 'singleton')?.d;
  const member = (userId: string) => db.getRow('users', userId)?.d as User | undefined;
  const dept = (user: User) => departmentIdOf(user, departmentsOf(settings()));
  const canReview = (actor: AuthContext, candidate: User | undefined, record?: LeaveRequest) => {
    if (!candidate || candidate.deletedAt || candidate.isActive === false || candidate.id === actor.user.id) return false;
    const departmentId = dept(candidate);
    if (record && (departmentId !== record.departmentId || candidate.stationId !== record.stationId)) return false;
    return moduleAllowed(actor, 'planning', candidate.stationId) && stationBindingVisible(actor, candidate.stationId, settings()) &&
      rosterScope(actor.user, actor.can, settings()).canManageMember(departmentId, candidate);
  };
  const validActor = (req: Request, res: Response) => {
    if (!req.auth || !moduleAllowed(req.auth, 'planning', req.auth.user.stationId)) {
      fail(res, 403, 'إدارة الإجازات غير متاحة لهذا الحساب.'); return false;
    }
    return true;
  };

  router.get('/availability', (req,res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!validActor(req,res)) return;
    const range = period.safeParse(req.query);
    if (!range.success || range.data.from > range.data.to || range.data.to > addDaysIso(range.data.from,61)) return fail(res,400,'الفترة غير صالحة.');
    const actor = req.auth!;
    const {from,to} = range.data;
    const scope = rosterScope(actor.user, actor.can, settings());
    const users = db.listCollection('users').map(row=>row.d as User).filter(user => user.id === actor.user.id || (!user.deletedAt && user.isActive !== false && scope.canManageMember(dept(user), user) && stationBindingVisible(actor,user.stationId,settings()) && moduleAllowed(actor,'planning',user.stationId)));
    res.json({rows:approvedRosterLeaves(db,users.map(user=>user.id),from,to), userIds:users.map(user=>user.id)});
  });
  router.get('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!validActor(req, res)) return;
    const range = period.safeParse(req.query);
    if (!range.success || range.data.from > range.data.to || range.data.to > addDaysIso(range.data.from,61)) return fail(res, 400, 'الفترة غير صالحة.');
    const actor = req.auth!;
    const { from, to } = range.data;
    const departmentId = typeof req.query.departmentId === 'string' ? req.query.departmentId : undefined;
    const team = !!departmentId;
    const scope = rosterScope(actor.user, actor.can, settings());
    const canManage = !!departmentId && scope.canManageDepartment(departmentId);
    const users = team ? (canManage ? db.listCollection('users').map(row => row.d as User)
      .filter(user => dept(user) === departmentId && canReview(actor, user)) : []) : [actor.user];
    // Scope users before querying their private request history.
    const rows = users.flatMap(user => rowsOf(db, user.id)
      .filter(row => row.from <= to && row.to >= from && (!team || canReview(actor, user, row)))
      .map(row => ({ ...row })));
    if (team && rows.length) {
      // Include the preceding night shift on the first day of each request.
      for (const row of rows) {
        if (!active(row)) continue;
        const roster = projectDatabaseRoster(db, addDaysIso(row.from, -1), row.to);
        const peers = db.listCollection('users').map(u => u.d as User).filter(candidate => candidate.id !== row.userId &&
          dept(candidate) === row.departmentId && candidate.stationId === row.stationId && (canReview(actor, candidate) || (candidate.id === actor.user.id && candidate.isActive !== false && !candidate.deletedAt)));
        const unavailable = new Map(peers.map(peer => [peer.id, rowsOf(db, peer.id).filter(r => r.status === 'APPROVED')]));
        row.affectedShifts = roster.filter(shift => shift.userId === row.userId && leaveOverlapsShift(row, shift)).map(shift => {
          const hours = rosterHours(shift)!;
          const window = rosterEntryWindow(shift);
          const overlapping = (other: typeof shift) => {
            const otherWindow = rosterEntryWindow(other);
            return !!window && !!otherWindow && window.start < otherWindow.end && otherWindow.start < window.end;
          };
          const peerAvailable = (id: string) => !(unavailable.get(id) ?? []).some(leave => leaveOverlapsShift(leave, shift));
          const remainingCoverage = peers.filter(peer => peerAvailable(peer.id) && roster.some(s => s.userId === peer.id && s.departmentId === shift.departmentId &&
            overlapping(s))).length;
          const alternatives = peers.filter(peer => peerAvailable(peer.id) && !roster.some(other => other.userId === peer.id && overlapping(other)))
            .slice(0, 12).map(peer => ({ id: peer.id, name: peer.fullName }));
          return { id: shift.id, date: shift.date, ...hours, remainingCoverage, alternatives };
        });
      }
    }
    res.json({ rows: rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)), canManage });
  });

  router.post('/', (req, res) => {
    if (!validActor(req, res)) return;
    const parsed = submission.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'بيانات طلب الإجازة غير صالحة.');
    const error = leavePeriodError(parsed.data);
    if (error) return fail(res, 400, error);
    const actor = req.auth!;
    const result = db.transaction(() => {
      const rows: LeaveRequest[] = JSON.parse(db.lockMeta(keyFor(actor.user.id), '[]') ?? '[]');
      if (rows.some(row => active(row) && leaveOverlaps(row, parsed.data))) return null;
      const row: LeaveRequest = { ...parsed.data, id: encode(actor.user.id) + '.' + randomUUID(), userId: actor.user.id,
        userName: actor.user.fullName, departmentId: dept(actor.user), stationId: actor.user.stationId,
        status: 'PENDING', createdAt: new Date().toISOString() };
      db.setMeta(keyFor(actor.user.id), JSON.stringify([...rows, row]));
      recordAuditEntry(db, actor.user, 'LEAVE_REQUEST', 'LEAVE', row.id, 'INFO', 'إنشاء طلب إجازة', req.ip);
      return row;
    });
    if (!result) return fail(res, 409, 'يوجد طلب إجازة قائم يتداخل مع الفترة.');
    res.status(201).json(result);
  });

  router.patch('/:id', (req, res) => {
    if (!validActor(req, res)) return;
    const parsed = action.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'الإجراء غير صالح.');
    const match = /^([A-Za-z0-9_-]+)\.[0-9a-f-]{36}$/.exec(req.params.id as string);
    if (!match) return fail(res, 404, 'الطلب غير متاح.');
    const userId = Buffer.from(match[1], 'base64url').toString('utf8');
    if (encode(userId) !== match[1]) return fail(res, 404, 'الطلب غير متاح.');
    const actor = req.auth!;
    const own = userId === actor.user.id;
    if (!own && !canReview(actor, member(userId))) return fail(res, 404, 'الطلب غير متاح.');
    const { action: operation, note } = parsed.data;
    if ((own && operation !== 'WITHDRAW') || (!own && operation === 'WITHDRAW')) return fail(res, 403, 'الإجراء غير مسموح.');
    const result = db.transaction(() => {
      const rows: LeaveRequest[] = JSON.parse(db.lockMeta(keyFor(userId), '[]') ?? '[]');
      const index = rows.findIndex(row => row.id === req.params.id);
      const before = rows[index];
      if (!before || (!own && !canReview(actor, member(userId), before))) return { status: 404 } as const;
      if (before.status !== 'PENDING') return { status: 409 } as const;
      const status: LeaveStatus = operation === 'APPROVE' ? 'APPROVED' : operation === 'REJECT' ? 'REJECTED' : 'WITHDRAWN';
      const after: LeaveRequest = { ...before, status, decidedAt: new Date().toISOString(), decidedBy: actor.user.fullName, decisionNote: note };
      rows[index] = after; db.setMeta(keyFor(userId), JSON.stringify(rows));
      recordAuditEntry(db, actor.user, 'LEAVE_' + operation, 'LEAVE', before.id, 'INFO', 'تغيير حالة طلب إجازة: ' + status, req.ip);
      return { status: 200, row: after } as const;
    });
    if (result.status !== 200) return fail(res, result.status, result.status === 409 ? 'تغيرت حالة الطلب؛ حدّث القائمة.' : 'الطلب غير متاح.');
    res.json(result.row);
  });
  return router;
}
