import { createHash, randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { requirePermission, type AuthContext } from '../auth';
import type { NewsroomDatabase } from '../db';
import { BusinessWriteError } from '../postgres/businessCommands';
import { currentAiSettingsAdmin } from './settingsAdmin';

const key = 'integrations.aiWorkspace.assistant.v1';
const stored = z.strictObject({ enabled: z.boolean(), revision: z.uuid().nullable() });
const defaults = { enabled: true, revision: null };
const update = z.strictObject({ enabled: z.boolean(), expectedVersion: z.string().regex(/^[a-f0-9]{64}$/) });

function policy(db: NewsroomDatabase, hold = false) {
  const raw = hold ? db.lockMeta(key, JSON.stringify(defaults)) : db.getMeta(key);
  return raw === null ? defaults : stored.parse(JSON.parse(raw));
}

/** Only mounted behind the deployment switch. Recheck after async reads to catch off/on races. */
export function assistantRuntimeRevision(db: NewsroomDatabase) {
  try {
    const current = policy(db);
    return current.enabled ? current.revision ?? 'default' : undefined;
  } catch {
    // A corrupt or unreadable preference must not act like a new installation.
    return undefined;
  }
}

export function assistantDisabled(res: Response) {
  return res.status(404).json({ success: false, code: 'WORKSPACE_ASSISTANT_DISABLED', error: 'مساعد مساحة العمل غير مفعّل.' });
}

export function workspaceAssistantSettingsRouter(
  db: NewsroomDatabase, deploymentEnabled: boolean,
  audit: (user: AuthContext['user'], enabled: boolean, ip?: string) => void,
) {
  const router = Router();
  const route = '/api/v1/admin/ai/workspace-assistant';
  const state = (actor: AuthContext, current: z.infer<typeof stored>) => ({
    enabled: current.enabled, deploymentEnabled, available: deploymentEnabled && current.enabled,
    version: createHash('sha256').update(JSON.stringify([
      key, db.dbId, db.generation, actor.user.id, actor.sessionId, deploymentEnabled, current,
    ])).digest('hex'),
  });
  const readOrSave = (initial: AuthContext, input?: z.infer<typeof update>, ip?: string) => {
    try {
      return db.transaction(() => {
        const actor = currentAiSettingsAdmin(db, initial);
        if (!actor) throw new BusinessWriteError(403, 'لا تملك صلاحية إدارة مساعد مساحة العمل.', 'FORBIDDEN');
        const current = state(actor, policy(db, !!input));
        if (!input) return current;
        if (input.expectedVersion !== current.version) {
          throw new BusinessWriteError(409, 'تغيّر الإعداد. حدّث الصفحة ثم أعد المحاولة.', 'WORKSPACE_ASSISTANT_SETTINGS_CHANGED');
        }
        if (input.enabled && !deploymentEnabled) {
          throw new BusinessWriteError(409, 'مساعد مساحة العمل غير مفعّل على الخادم.', 'WORKSPACE_ASSISTANT_DEPLOYMENT_DISABLED');
        }
        if (input.enabled === current.enabled) return current;
        const next = { enabled: input.enabled, revision: randomUUID() };
        db.setMeta(key, JSON.stringify(next));
        audit(actor.user, next.enabled, ip);
        return state(actor, next);
      });
    } catch (error) {
      if (error instanceof BusinessWriteError) throw error;
      throw new BusinessWriteError(503, 'تعذّر الوصول إلى إعداد مساعد مساحة العمل.', 'WORKSPACE_ASSISTANT_SETTINGS_UNAVAILABLE');
    }
  };

  router.route(route)
    .all((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); }, requirePermission('system.settings'))
    .get((req, res) => res.json({ success: true, data: readOrSave(req.auth!) }))
    .put((req, res) => {
      const input = update.safeParse(req.body);
      if (!req.is('application/json') || Object.keys(req.query).length || !input.success) {
        throw new BusinessWriteError(400, 'راجع اختيار تفعيل مساعد مساحة العمل.', 'WORKSPACE_ASSISTANT_SETTINGS_INVALID');
      }
      return res.json({ success: true, data: readOrSave(req.auth!, input.data, req.ip) });
    });
  return router;
}
