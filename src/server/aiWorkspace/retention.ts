import { z } from 'zod';
import { aiWorkspaceDraftSchema } from '../../shared/aiWorkspace';
import { lockWorkspaceRetentionDays } from '../aiServicePreferences';
import { recordAuditEntry } from '../businessAudit';
import type { NewsroomDatabase } from '../db';
import { storedThread } from './threads';
import { workspaceTurnJournal } from './turnJournal';

const cursorKey = 'aiWorkspace:retentionCursor:v1';
const keyPattern = /^aiWorkspace:thread:([a-f0-9]{64}):(ai-thread-[a-f0-9]{64})$/;
const progress = z.strictObject({ day: z.iso.date(), after: z.string().max(512).nullable() });
const batchSize = 25;

function eligible(db: NewsroomDatabase, key: string, scope: string, id: string, cutoff: number) {
  const suffix = scope + ':' + id;
  const indexKey = 'aiWorkspace:turnIndex:' + suffix;
  const draftKey = 'aiWorkspace:draft:' + suffix;
  const prefix = 'aiWorkspace:turn:' + suffix + ':';
  const raw = db.lockMeta(key);
  if (!raw) return;
  const { thread } = storedThread.parse(JSON.parse(raw));
  if (thread.id !== id || Date.parse(thread.updatedAt) >= cutoff || Date.parse(thread.createdAt) >= cutoff) return;
  const draft = db.lockMeta(draftKey);
  if (draft !== null && aiWorkspaceDraftSchema.parse(JSON.parse(draft)).text.length) return;
  db.lockMeta(indexKey);
  const journal = workspaceTurnJournal(db, scope, id).list(0);
  if (journal.some(turn => turn.state === 'pending' || turn.createdAt >= cutoff)) return;
  // Include only the journal's exact rows. A missing, damaged or orphaned row preserves the whole thread.
  const expected = new Set(journal.map(turn => prefix + turn.id));
  const rows = db.listMetadataWithPrefix(prefix, 51);
  if (expected.size !== journal.length || rows.length !== journal.length || rows.some(row => !expected.has(row.key))) return;
  return [...expected, indexKey, draftKey, key];
}

/** Nightly UTC scan, resumable in bounded transactions. No scope, id or cutoff is taken from a browser. */
export function purgeIdleConversations(db: NewsroomDatabase, now: number) {
  if (!Number.isSafeInteger(now) || now < 0 || now > Date.now() + 60_000) throw new Error('Invalid retention time');
  return db.transaction(() => {
    const days = lockWorkspaceRetentionDays(db);
    if (!days) return { skipped: 'disabled' };
    const day = new Date(now).toISOString().slice(0, 10);
    const cutoff = Date.parse(day + 'T00:00:00Z') - days * 86400000;
    const cursor = progress.parse(JSON.parse(db.lockMeta(cursorKey, JSON.stringify({ day, after: '' }))!));
    if (cursor.day >= day && cursor.after === null) return { skipped: 'complete' };
    const keys = db.workspaceThreadKeyPage(cursor.after ?? '', batchSize);
    let deleted = 0;
    let invalid = 0;
    for (const key of keys) {
      const match = keyPattern.exec(key);
      if (!match) { invalid++; continue; }
      let rows: string[] | undefined;
      try { rows = eligible(db, key, match[1], match[2], cutoff); }
      catch (error) {
        if (error instanceof z.ZodError || error instanceof SyntaxError) { invalid++; continue; }
        throw error;
      }
      if (!rows) continue;
      for (const row of rows) db.deleteMeta(row);
      deleted++;
    }
    const after = keys.length === batchSize ? keys.at(-1)! : null;
    db.setMeta(cursorKey, JSON.stringify({ day, after }));
    if (deleted || invalid) recordAuditEntry(db, null, 'AI_CONVERSATION_RETENTION', 'aiWorkspace', day, 'WARNING',
      `المدة ${days} يومًا · محادثات حُذفت ${deleted} · سجلات غير صالحة حُفظت ${invalid}`);
    return { scanned: keys.length, deleted, invalid, more: !!after };
  });
}
