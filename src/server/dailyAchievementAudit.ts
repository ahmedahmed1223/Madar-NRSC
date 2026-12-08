import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Router } from 'express';
import { z } from 'zod';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import type { DailyAchievementFact } from '../shared/dailyAchievementSummary';

const actions = ['accepted', 'edited', 'rejected'] as const;
const tokenPattern = /^([a-f0-9]{64})\.(\d{13})\.([a-f0-9]{64})$/;
const actionBody = z.object({ token: z.string().regex(tokenPattern), action: z.enum(actions) }).strict();
const ttl = 15 * 60_000;
type Snapshot = { day: string; facts: DailyAchievementFact[]; partial: boolean; provenance: (string | number)[][] };
type ReadSnapshot = (auth: AuthContext, now: number) => Snapshot;

export function registerDailyAchievementAudit(router: Router, db: NewsroomDatabase, read: ReadSnapshot, changed: () => void) {
  // Tokens are short-lived and become invalid at restart; the audit dedup identity is durable.
  const secret = randomBytes(32);
  const sign = (auth: AuthContext, id: string, expiry: number) => createHmac('sha256', secret)
    .update(JSON.stringify([auth.sessionId, id, expiry])).digest('hex');
  const snapshotId = (auth: AuthContext, snapshot: Snapshot) => createHash('sha256')
    .update(JSON.stringify([db.dbId, auth.user.id, auth.user.stationId ?? null, snapshot.day, snapshot.partial, snapshot.provenance]))
    .digest('hex');
  router.get('/daily-summary', (req, res) => {
    if (Object.keys(req.query).length) { res.status(400).json({ error: 'الملخص متاح لسجل حسابك لهذا اليوم فقط.' }); return; }
    const auth = req.auth!;
    const now = Date.now();
    const snapshot = read(auth, now);
    const id = snapshotId(auth, snapshot);
    const expiry = now + ttl;
    res.json({
      day: snapshot.day, partial: snapshot.partial,
      facts: snapshot.facts.map(({ title, label }, index) => ({ key: String(index), title, label })),
      token: snapshot.facts.length ? id + '.' + expiry + '.' + sign(auth, id, expiry) : undefined,
    });
  });
  router.post('/daily-summary', (req, res) => {
    const auth = req.auth!;
    const parsed = actionBody.safeParse(req.body);
    if (!parsed.success || Object.keys(req.query).length) {
      res.status(400).json({ error: 'قرار الملخص غير صالح.' }); return;
    }
    const [_, id, deadline, signature] = tokenPattern.exec(parsed.data.token)!;
    const expiresAt = Number(deadline);
    const now = Date.now();
    const stale = () => res.status(409).json({ error: 'انتهت صلاحية الاقتراح أو تغيّرت مصادره. افتح اقتراحًا جديدًا.' });
    if (expiresAt <= now || expiresAt > now + ttl ||
      !timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(sign(auth, id, expiresAt), 'hex'))) {
      stale(); return;
    }
    const { action } = parsed.data;
    const auditId = 'aud_work_summary_' + id + '_' + action;
    const result = db.transaction(() => {
      db.serializeEditLock(auditId);
      const snapshot = read(auth, now);
      if (!snapshot.facts.length || snapshotId(auth, snapshot) !== id) return null;
      if (db.getRow('auditLogs', auditId, true)) return { recorded: true, repeated: true };
      db.writeRow('auditLogs', auditId, {
        id: auditId, userId: auth.user.id, userName: auth.user.fullName, userRole: auth.user.role,
        actionType: 'WORK_LOG_SUMMARY_' + action.toUpperCase(), targetEntity: 'WORK_LOG', targetId: id,
        severity: 'INFO', details: 'مسودة عمل شخصية · ' + snapshot.day + ' · عدد المصادر: ' + snapshot.facts.length,
        stationId: auth.user.stationId, timestamp: new Date(now).toISOString(),
      }, db.positionBounds('auditLogs').min - 1, auth.user.id);
      return { recorded: true, repeated: false };
    });
    if (!result) { stale(); return; }
    if (!result.repeated) changed();
    res.json(result);
  });
}
