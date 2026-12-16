import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { practiceSource, practiceSteps, type PracticeLog, type PracticeRole } from '../shared/academyHandoff';

type Participant = { id: string; fullName: string };
interface Room {
  id: string;
  invite: string;
  station: string;
  reporter: Participant;
  desk?: Participant;
  step: number;
  started: number;
  expires: number;
  log: PracticeLog[];
}

/** Short-lived exercise only. No database, notification or production queue access. */
export function academyHandoffRouter() {
  const rooms = new Map<string, Room>();
  const router = Router();
  router.route('/').get(practice).post(practice);
  function practice(req: import('express').Request, res: import('express').Response) {
    res.setHeader('Cache-Control', 'private, no-store');
    const user = req.auth!.user;
    const person = { id: user.id, fullName: user.fullName };
    const station = user.stationId || '';
    const now = Date.now();
    const fail = (error: string) => { res.status(409).json({ error }); };
    let room: Room | undefined;
    for (const item of rooms.values()) {
      if (item.expires <= now) rooms.delete(item.invite);
      else if (item.station === station && [item.reporter.id, item.desk?.id].includes(user.id)) room = item;
    }
    const action = req.method === 'GET' ? 'read' : req.body?.action;
    if (action === 'create') {
      if (room || rooms.size >= 100) return fail('تعذّر فتح بروفة جديدة. راجع البروفة الحالية أو أعد المحاولة لاحقًا.');
      const invite = randomBytes(12).toString('hex');
      room = { id: randomBytes(8).toString('hex'), invite, station, reporter: person, step: 0, started: now, expires: now + 30 * 60_000, log: [] };
      rooms.set(invite, room);
    } else if (action === 'join') {
      const found = rooms.get(req.body?.invite);
      if (room || !found || found.station !== station || found.desk || found.reporter.id === user.id) return fail('رمز البروفة غير متاح لهذا الحساب.');
      room = found;
      room.desk = person;
      room.started = now;
    } else if (action !== 'read') {
      if (!room || req.body?.id !== room.id || req.body?.revision !== room.log.length) return fail('تغيّرت البروفة. حدّث الحالة قبل المتابعة.');
      if (action === 'close') {
        rooms.delete(room.invite);
        res.json({ session: null });
        return;
      }
      const role: PracticeRole = room.step % 2 === 0 ? 'reporter' : 'desk';
      const expected = practiceSteps[room.step];
      if (!room.desk || !expected || room[role]?.id !== user.id || (action !== expected && !(action === 'approve' && room.step === 1))) {
        return fail('انتظر دورك في البروفة.');
      }
      const blocked = action === 'approve' || (action === 'restore' && req.body?.source !== practiceSource);
      if (blocked && room.log.length > 45) return fail('أعد قراءة الدليل ثم أكمل الإجراء الصحيح.');
      room.log.push({ role, name: person.fullName, action: blocked ? 'blocked' : expected, seconds: (now - room.started) / 1000 });
      if (!blocked) { room.started = now; room.step++; }
    }
    res.json({ session: room ? { id: room.id, invite: room.desk ? undefined : room.invite, paired: !!room.desk, step: room.step,
      revision: room.log.length, role: room.reporter.id === user.id ? 'reporter' : 'desk', log: room.log } : null });
  }
  return router;
}
