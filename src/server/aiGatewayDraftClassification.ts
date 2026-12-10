import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { authorizeGatewayLocalDraftSource, type LocalDraftSource } from './aiGatewayLocalDraftSource';
import { currentBusinessActor } from './auth';
import type { NewsroomDatabase } from './db';

type Session = Readonly<{ userId: string; sessionId: string }>;
const unavailable = { kind: 'unavailable' } as const;
const id = z.string().regex(ENTITY_ID_PATTERN);
const stamp = z.strictObject({ actorId: id, at: z.iso.datetime() });
const record = z.strictObject({
  source: z.strictObject({ id, databaseId: id, revision: z.number().int().nonnegative() }),
  stationId: id,
  approved: stamp,
  revoked: stamp.optional(),
}).refine(value => !value.revoked || Date.parse(value.revoked.at) >= Date.parse(value.approved.at));
const keyFor = (source: LocalDraftSource) => 'ai_gateway_draft_local_v1:' +
  createHash('sha256').update(JSON.stringify([source.databaseId, source.id, source.revision])).digest('hex');

function effectiveTimestamp(value: string, now: number) {
  const time = Date.parse(value);
  return Number.isFinite(time) && time <= now && new Date(time).toISOString() === value;
}

function load(raw: string, source: LocalDraftSource, stationId: string, now: number) {
  const parsed = record.safeParse(JSON.parse(raw));
  if (!parsed.success) return;
  const value = parsed.data;
  if (!effectiveTimestamp(value.approved.at, now) ||
      (value.revoked && !effectiveTimestamp(value.revoked.at, now))) return;
  if (value.source.databaseId === source.databaseId && value.source.id === source.id &&
      value.source.revision === source.revision && value.stationId === stationId) return value;
}

/** Detached, SQLite-only and internal. Only a fresh system.settings-authorized operator who
 * separately passes the existing draft access gate for their own station can
 * write. Stores decision attribution/times, not draft text or session tokens.
 * The approval stamp is immutable; revocation is terminal for this revision. */
export function setGatewayDraftClassification(
  db: NewsroomDatabase, session: Session, input: LocalDraftSource, decision: 'local-only' | 'revoke',
) {
  if (db.engine !== 'sqlite' || (decision !== 'local-only' && decision !== 'revoke')) return unavailable;
  try {
    return db.transaction(() => {
      const verified = authorizeGatewayLocalDraftSource(db, session, input, () => 'local-only');
      if (verified.kind !== 'authorized-local-only') return unavailable;
      const actor = currentBusinessActor(db, session);
      if (!actor || actor.user.id !== session.userId || !actor.can('system.settings') ||
          typeof actor.user.stationId !== 'string') return unavailable;
      const source = verified.source;
      const stationId = actor.user.stationId;
      const key = keyFor(source);
      const now = Date.now();
      const raw = db.getMeta(key);
      const existing = raw === null ? undefined : load(raw, source, stationId, now);
      if (raw !== null && !existing) return unavailable;
      const event = { actorId: actor.user.id, at: new Date(now).toISOString() };
      if (decision === 'local-only') {
        if (existing) return existing.revoked ? unavailable : { kind: 'unchanged' } as const;
        const next = record.parse({ source, stationId, approved: event });
        db.setMeta(key, JSON.stringify(next));
        return { kind: 'classified' } as const;
      }
      if (!existing) return unavailable;
      if (existing.revoked) return { kind: 'unchanged' } as const;
      const next = record.parse({ ...existing, revoked: event });
      db.setMeta(key, JSON.stringify(next));
      return { kind: 'revoked' } as const;
    });
  } catch {
    return unavailable;
  }
}

export function authorizeClassifiedGatewayDraft(db: NewsroomDatabase, session: Session, source: LocalDraftSource) {
  return authorizeGatewayLocalDraftSource(db, session, source, pin => {
    const stationId = db.getRow('news', pin.id)?.d.stationId;
    const raw = db.getMeta(keyFor(pin));
    if (typeof stationId !== 'string' || raw === null) return;
    const saved = load(raw, pin, stationId, Date.now());
    return saved && !saved.revoked ? 'local-only' : undefined;
  });
}
