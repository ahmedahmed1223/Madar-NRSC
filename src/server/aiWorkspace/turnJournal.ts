import { createHash } from 'node:crypto';
import { z } from 'zod';
import { aiServiceProvider } from '../../shared/aiServicePreferences';
import { workspaceWebResultSchema, type WorkspaceWebResult } from '../../shared/aiWorkspaceGeneration';
import type { NewsroomDatabase } from '../db';
import { BusinessWriteError } from '../postgres/businessCommands';

const maxTurns = 50;
const pendingMs = 150_000;
const maxOutput = 24_000;
const idSchema = z.string().regex(/^ai-turn-[a-f0-9]{64}$/);
const storedTurn = z.strictObject({
  id: idSchema,
  provider: aiServiceProvider,
  model: z.string().min(1).max(120),
  input: z.string().min(1).max(12_000),
  instructions: z.array(z.string().max(500)).max(16).optional(),
  webResult: workspaceWebResultSchema.optional(),
  options: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  output: z.string().max(maxOutput),
  state: z.enum(['pending', 'complete', 'interrupted']),
  createdAt: z.int().nonnegative(),
});
export type WorkspaceTurn = z.infer<typeof storedTurn>;
type TurnInput = Pick<WorkspaceTurn, 'provider' | 'model' | 'input' | 'options'>;
type JournalStore = Pick<NewsroomDatabase, 'getMeta' | 'setMeta' | 'lockMeta' | 'transaction'>;
const indexSchema = z.array(idSchema).max(maxTurns);

function read<T>(stored: string | null, schema: z.ZodType<T>): T | undefined {
  if (stored === null) return;
  try {
    const parsed = schema.safeParse(JSON.parse(stored));
    if (parsed.success) return parsed.data;
  } catch { /* Malformed data stays intact for recovery. */ }
  throw new BusinessWriteError(503, 'تعذّر التحقق من سجل المحادثة.');
}

const journalKey = (scope: string, threadId: string) => 'aiWorkspace:turnIndex:' + scope + ':' + threadId;
const turnKey = (scope: string, threadId: string, id: string) => 'aiWorkspace:turn:' + scope + ':' + threadId + ':' + id;

/** Two bounded reads for the owner's thread list. Never read drafts or scan full histories. */
export function firstWorkspaceInputs(db: NewsroomDatabase, scope: string, threadIds: string[]) {
  const indexes = db.metadataForKeys(threadIds.map(id => journalKey(scope, id)));
  const keys = new Map<string, string>();
  for (const id of threadIds) {
    try {
      const first = read(indexes.get(journalKey(scope, id)) ?? null, indexSchema)?.[0];
      if (first) keys.set(id, turnKey(scope, id, first));
    } catch { /* Don't block the rest of the list if a journal needs repair. */ }
  }
  const turns = db.metadataForKeys([...keys.values()]);
  const inputs = new Map<string, string>();
  for (const [id, key] of keys) {
    try {
      const first = read(turns.get(key) ?? null, storedTurn);
      if (first && turnKey(scope, id, first.id) === key) inputs.set(id, first.input);
    } catch { /* Keep the placeholder for an unreadable first turn. */ }
  }
  return inputs;
}

export function workspaceTurnJournal(db: JournalStore, scope: string, threadId: string) {
  const indexKey = journalKey(scope, threadId);
  const key = (id: string) => turnKey(scope, threadId, id);
  const get = (id: string) => read(db.getMeta(key(id)), storedTurn);
  const save = (turn: WorkspaceTurn) => db.setMeta(key(turn.id), JSON.stringify(turn));
  const list = (now = Date.now()) => (read(db.getMeta(indexKey), indexSchema) ?? []).map(id => {
    const turn = get(id);
    if (!turn) throw new BusinessWriteError(503, 'تعذّر التحقق من سجل المحادثة.');
    return turn.state === 'pending' && now - turn.createdAt >= pendingMs
      ? { ...turn, state: 'interrupted' as const } : turn;
  });

  return {
    list,
    initializeHistory(turns: readonly WorkspaceTurn[]) {
      return db.transaction(() => {
        const index = read(db.lockMeta(indexKey, '[]'), indexSchema) ?? [];
        if (index.length) throw new BusinessWriteError(409, 'سبق تهيئة المحادثة.');
        const complete = turns.filter(turn => turn.state === 'complete').slice(-maxTurns + 1);
        for (const turn of complete) save(turn);
        db.setMeta(indexKey, JSON.stringify(complete.map(turn => turn.id)));
      });
    },
    begin(requestKey: string, input: TurnInput, now = Date.now()) {
      return db.transaction(() => {
        const id = 'ai-turn-' + createHash('sha256').update(indexKey).update(requestKey).digest('hex');
        const index = read(db.lockMeta(indexKey, '[]'), indexSchema) ?? [];
        const previous = get(id);
        if (previous) {
          if (previous.input !== input.input || previous.provider !== input.provider || previous.model !== input.model || previous.options !== input.options) throw new BusinessWriteError(409, 'هذا الطلب مرتبط بإرسال سابق.');
          return { replay: true as const, turn: previous.state === 'pending' && now - previous.createdAt >= pendingMs
            ? { ...previous, state: 'interrupted' as const } : previous };
        }
        if (index.length >= maxTurns) throw new BusinessWriteError(409, 'بلغت هذه المحادثة حد الرسائل. افتح محادثة جديدة للمتابعة.');
        const last = index.at(-1);
        const active = last ? get(last) : undefined;
        if (last && !active) throw new BusinessWriteError(503, 'تعذّر التحقق من سجل المحادثة.');
        if (active?.state === 'pending') {
          if (now - active.createdAt < pendingMs) throw new BusinessWriteError(409, 'يعمل المساعد على الرد السابق لهذه المحادثة.');
          save({ ...active, state: 'interrupted' });
        }
        const turn: WorkspaceTurn = { ...input, id, output: '', state: 'pending', createdAt: now };
        save(turn);
        db.setMeta(indexKey, JSON.stringify([...index, id]));
        return { replay: false as const, turn };
      });
    },
    write(id: string, output: string, state: WorkspaceTurn['state'], instructions?: string[], webResult?: WorkspaceWebResult) {
      if (output.length > maxOutput) throw new BusinessWriteError(502, 'تجاوز طول الرد الحد المسموح.');
      return db.transaction(() => {
        const current = read(db.lockMeta(key(id)), storedTurn);
        if (!current || current.state !== 'pending' || !output.startsWith(current.output)) {
          throw new BusinessWriteError(409, 'لم تعد محاولة المحادثة قابلة للتحديث.');
        }
        const next = storedTurn.parse({ ...current, output, state, instructions, ...(webResult && { webResult }) });
        save(next);
        return next;
      });
    },
  };
}
