import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { assignedWorkOnly } from '../shared/assignedWork';
import { stationsOf } from '../shared/stations';
import { stationInAccountScope } from './accountStationScope';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';

export const prompterSessionPath = '/api/v1/prompter/sessions';
const idleMs = 15_000;
const maxSessions = 256;
const maxPerAccount = 4;
const payload = z.strictObject({
  digest: z.string().regex(/^[a-fA-F0-9]{64}$/),
  state: z.strictObject({
    index: z.int().min(0).max(499),
    word: z.number().min(0).max(500_000),
    wpm: z.int().min(60).max(240),
    playing: z.boolean(),
    blank: z.boolean(),
    seq: z.int().nonnegative(),
  }),
});
type Session = z.infer<typeof payload> & {
  userId: string;
  sessionId: string;
  stationId: string;
  generation: number;
  updatedAt: number;
  expiry: NodeJS.Timeout;
};
const unavailable = { error: 'جلسة الملقّن غير متاحة. تحقّق من الرابط ونسخة النص.' };
const invalid = { error: 'راجع بيانات موضع القراءة.' };

export function canUsePrompter(actor: AuthContext, station: string, kind?: 'bulletin' | 'episode') {
  if (actor.user.stationId !== station || !stationInAccountScope(actor.user, station, actor.accountScopeSettings) ||
      assignedWorkOnly(actor.can) || !actor.can('rundown.view')) return false;
  const presenter = actor.can('rundown.presenter_teleprompter');
  return (kind !== 'episode' && moduleAllowed(actor, 'bulletins', station) &&
      (presenter || actor.can('bulletins.manage') || actor.can('bulletins.approve'))) ||
    (kind !== 'bulletin' && moduleAllowed(actor, 'programmes', station) &&
      (presenter || actor.can('episodes.edit') || actor.can('rundown.edit')));
}

// One app instance, no persisted script, show ID or control over the on-air session.
// Readers cannot keep an abandoned session alive. Only newer owner updates refresh it.
export function prompterSessions(db: NewsroomDatabase) {
  const router = Router();
  const sessions = new Map<string, Session>();
  const remove = (id: string, session: Session) => {
    clearTimeout(session.expiry);
    sessions.delete(id);
  };
  function active(id: string) {
    const session = sessions.get(id);
    if (session && (session.generation !== db.generation || Date.now() - session.updatedAt >= idleMs)) {
      remove(id, session);
      return;
    }
    return session;
  }
  function owned(req: Request) {
    const session = active(String(req.params.id));
    const actor = req.auth!;
    if (session && session.userId === actor.user.id && session.sessionId === actor.sessionId &&
        session.stationId === actor.user.stationId) return session;
  }

  router.use(requireAuth, (req, res, next) => {
    const actor = req.auth!;
    const station = actor.user.stationId;
    if (!station || !canUsePrompter(actor, station) ||
        !stationsOf(db.getRow('settings', 'singleton')?.d).some(item => item.id === station)) {
      return res.status(403).json({ error: 'مزامنة الملقّن غير متاحة لهذا الحساب أو المحطة.' });
    }
    if (Object.keys(req.query).length ||
        (['GET', 'HEAD', 'DELETE'].includes(req.method) && Object.keys(req.body).length)) return res.status(400).json(invalid);
    next();
  });

  router.post('/', (req, res) => {
    const input = payload.safeParse(req.body);
    if (!req.is('application/json') || !input.success) return res.status(400).json(invalid);
    const actor = req.auth!;
    let count = 0;
    for (const id of sessions.keys()) if (active(id)?.userId === actor.user.id) count++;
    if (count >= maxPerAccount || sessions.size >= maxSessions) {
      return res.set('Retry-After', String(idleMs / 1000)).status(429).json({ error: 'أغلق جلسة ملقّن غير مستخدمة ثم أعد المحاولة.' });
    }
    const id = randomUUID();
    const expiry = setTimeout(() => sessions.delete(id), idleMs).unref();
    sessions.set(id, { ...input.data, userId: actor.user.id, sessionId: actor.sessionId, stationId: actor.user.stationId!,
      generation: db.generation, updatedAt: Date.now(), expiry });
    res.status(201).json({ id });
  });

  router.put('/:id', (req, res) => {
    const session = owned(req);
    if (!session) return res.status(404).json(unavailable);
    const input = payload.safeParse(req.body);
    if (!req.is('application/json') || !input.success) return res.status(400).json(invalid);
    if (input.data.digest !== session.digest) return res.status(404).json(unavailable);
    if (input.data.state.seq <= session.state.seq) return res.status(409).json({ error: 'تلقّى الملقّن موضعًا أحدث.' });
    session.state = input.data.state;
    session.updatedAt = Date.now();
    session.expiry.refresh();
    res.sendStatus(204);
  });

  router.get('/:id', (req, res) => {
    const actor = req.auth!;
    const session = active(req.params.id);
    if (!session || session.stationId !== actor.user.stationId || req.get('X-Prompter-Digest') !== session.digest ||
        (session.userId !== actor.user.id && !actor.can('rundown.presenter_teleprompter'))) return res.status(404).json(unavailable);
    // A separate reader may retain a valid login after the operator leaves or loses access.
    if (session.sessionId !== actor.sessionId) {
      const owner = currentBusinessActor(db, session);
      if (!owner || !canUsePrompter(owner, session.stationId)) {
        remove(req.params.id, session);
        return res.status(404).json(unavailable);
      }
    }
    res.json({ state: session.state, ageMs: Math.max(0, Date.now() - session.updatedAt) });
  });

  router.delete('/:id', (req, res) => {
    const session = owned(req);
    if (!session) return res.status(404).json(unavailable);
    remove(req.params.id, session);
    res.sendStatus(204);
  });
  return router;
}
