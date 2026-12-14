import { createHash } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  aiWorkspaceMemoryLimit, aiWorkspaceMemoryStateSchema, copilotInstructionLimit, createAiWorkspaceMemorySchema,
  updateAiWorkspaceMemorySchema, type AiWorkspaceMemoryItem, type AiWorkspaceMemoryState,
} from '../../shared/aiWorkspaceMemory';
import { currentBusinessActor, requireAuth } from '../auth';
import type { NewsroomDatabase } from '../db';
import { BusinessWriteError } from '../postgres/businessCommands';

const memoryId = z.string().regex(/^ai-memory-[a-f0-9]{64}$/);
const deleteBody = z.strictObject({ version: z.int().min(0) });

function storageKey(db: NewsroomDatabase, req: Request, write: boolean) {
  const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, write);
  if (!actor) throw new BusinessWriteError(401, 'انتهت صلاحية الجلسة. سجّل الدخول مجددًا.');
  const allowed = write ? actor.moduleAllowsNewWork?.('aiWorkspace') : actor.moduleAllowed?.('aiWorkspace');
  if (!allowed) throw new BusinessWriteError(403, 'مساحة الذكاء الاصطناعي غير متاحة لهذا الحساب.');
  return memoryKeyForUser(actor.user.id);
}

function emptyState(): AiWorkspaceMemoryState { return { version: 0, items: [] }; }

function memoryKeyForUser(userId: string) {
  return 'aiWorkspace:memory:' + createHash('sha256').update(JSON.stringify([userId])).digest('hex');
}

function readState(value: string | null): AiWorkspaceMemoryState {
  if (value === null) return emptyState();
  try {
    const parsed = aiWorkspaceMemoryStateSchema.safeParse(JSON.parse(value));
    if (parsed.success) return parsed.data;
  } catch { /* Refuse malformed state without exposing saved text. */ }
  throw new BusinessWriteError(503, 'تعذّر التحقق من الذاكرة المحفوظة.');
}

function versionConflict() { throw new BusinessWriteError(409, 'تغيّرت الذاكرة. أعد تحميلها قبل الحفظ.'); }

/** Runtime-only helper: caller must authenticate the user and require an explicit use-memory choice. */
export function readPersonalWorkspaceMemory(
  db: Pick<NewsroomDatabase, 'getMeta' | 'lockMeta'>,
  userId: string,
  hold = false,
): AiWorkspaceMemoryState {
  const key = memoryKeyForUser(userId);
  const raw = hold ? db.lockMeta(key, JSON.stringify(emptyState())) : db.getMeta(key);
  const state = readState(raw);
  return { version: state.version, items: state.items.filter(item => item.enabled && !item.template) };
}

/** Personal, local-only notes scoped only to the signed-in account. */
export function aiWorkspaceMemoryRouter(db: NewsroomDatabase): Router {
  const router = Router();
  router.use(requireAuth, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  router.get('/memory', (req, res) => {
    const state = db.transaction(() => readState(db.getMeta(storageKey(db, req, false))));
    res.json({ data: state });
  });

  router.post('/memory', (req, res) => {
    const input = createAiWorkspaceMemorySchema.safeParse(req.body);
    if (!input.success) throw new BusinessWriteError(400, 'بيانات الذاكرة غير صالحة.');
    const result = db.transaction(() => {
      const key = storageKey(db, req, true);
      const state = readState(db.lockMeta(key, JSON.stringify(emptyState())));
      const id = 'ai-memory-' + createHash('sha256').update(key).update(input.data.requestId).digest('hex');
      const existing = state.items.find(item => item.id === id);
      if (existing) {
        if (existing.template !== input.data.template || existing.copilotMode !== input.data.copilotMode ||
          existing.title !== input.data.title || existing.text !== input.data.text) {
          throw new BusinessWriteError(409, 'معرّف الطلب مستخدم لتذكرة ذاكرة مختلفة.');
        }
        return state;
      }
      if (state.version !== input.data.version) versionConflict();
      if (state.items.length >= aiWorkspaceMemoryLimit) throw new BusinessWriteError(409, 'بلغت الذاكرة الشخصية حدّها الأقصى.');
      const now = new Date().toISOString();
      const item: AiWorkspaceMemoryItem = {
        id, ...(input.data.template && { template: true }), ...(input.data.copilotMode && { copilotMode: input.data.copilotMode }),
        title: input.data.title, text: input.data.text, enabled: true, createdAt: now, updatedAt: now,
      };
      const next = aiWorkspaceMemoryStateSchema.parse({ version: state.version + 1, items: [...state.items, item] });
      db.setMeta(key, JSON.stringify(next));
      return next;
    });
    res.status(201).json({ data: result });
  });

  router.patch('/memory/:id', (req, res) => {
    const id = memoryId.safeParse(req.params.id);
    const input = updateAiWorkspaceMemorySchema.safeParse(req.body);
    if (!id.success) throw new BusinessWriteError(404, 'عنصر الذاكرة غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'بيانات تعديل الذاكرة غير صالحة.');
    const result = db.transaction(() => {
      const key = storageKey(db, req, true);
      const state = readState(db.lockMeta(key, JSON.stringify(emptyState())));
      if (state.version !== input.data.version) versionConflict();
      const index = state.items.findIndex(item => item.id === id.data);
      if (index < 0) throw new BusinessWriteError(404, 'عنصر الذاكرة غير متاح.');
      const item = state.items[index]!;
      if (item.copilotMode && input.data.text && input.data.text.length > copilotInstructionLimit) {
        throw new BusinessWriteError(400, 'تجاوزت تعليمات قالب المساعد 800 حرف.');
      }
      const nextItem = aiWorkspaceMemoryStateSchema.shape.items.element.parse({
        ...item, title: input.data.title ?? item.title, text: input.data.text ?? item.text,
        enabled: input.data.enabled ?? item.enabled, updatedAt: new Date().toISOString(),
      });
      if (nextItem.title === item.title && nextItem.text === item.text && nextItem.enabled === item.enabled) return state;
      const items = [...state.items];
      items[index] = nextItem;
      const next = aiWorkspaceMemoryStateSchema.parse({ version: state.version + 1, items });
      db.setMeta(key, JSON.stringify(next));
      return next;
    });
    res.json({ data: result });
  });

  router.delete('/memory/:id', (req, res) => {
    const id = memoryId.safeParse(req.params.id);
    const input = deleteBody.safeParse(req.body);
    if (!id.success) throw new BusinessWriteError(404, 'عنصر الذاكرة غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'نسخة الذاكرة غير صالحة.');
    const result = db.transaction(() => {
      const key = storageKey(db, req, true);
      const state = readState(db.lockMeta(key, JSON.stringify(emptyState())));
      if (state.version !== input.data.version) versionConflict();
      if (!state.items.some(item => item.id === id.data)) throw new BusinessWriteError(404, 'عنصر الذاكرة غير متاح.');
      const next = aiWorkspaceMemoryStateSchema.parse({ version: state.version + 1, items: state.items.filter(item => item.id !== id.data) });
      db.setMeta(key, JSON.stringify(next));
      return next;
    });
    res.json({ data: result });
  });

  return router;
}
