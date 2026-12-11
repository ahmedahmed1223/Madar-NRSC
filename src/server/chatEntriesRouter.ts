import { Router } from 'express';
import { assignedWorkOnly } from '../shared/assignedWork';
import {
  canPinAnnouncement, isChatReaction, messageChannelVariants,
} from '../shared/chat';
import type { CollectionName } from '../shared/collections';
import { departmentsOf } from '../shared/departments';
import { requireAuth } from './auth';
import { chatMessageChangeInput, chatMessageExcerpt, resolveChatEntry } from './chatMessageChanges';
import type { NewsroomDatabase } from './db';
import { requireModule } from './moduleAccess';
import { canRead } from './policy';
import type { SyncService } from './sync';

const pageSize = 20;
const unavailable = 'الرسالة غير متاحة في هذه المحادثة';

export function chatEntriesRouter(db: NewsroomDatabase, sync: Pick<SyncService, 'runBusiness'>, changed: () => void, error: (status: number, message: string) => Error) {
  const router = Router();
  router.use(requireAuth, requireModule('messaging'), (req, res, next) => {
    if (assignedWorkOnly(req.auth!.can)) throw error(403, 'المراسلات غير متاحة لهذا الحساب');
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
  const departments = () => departmentsOf(lookup('settings', 'singleton'));

  const resolveEntry = resolveChatEntry.bind(null, db);

  router.put('/entry/:id/content', async (req, res) => {
    const data = await sync.runBusiness(req.auth!, {
      kind: 'changeChatMessage', input: chatMessageChangeInput('edit', req.params.id, req.body),
    }, req.ip);
    res.json({ success: true, data });
  });

  router.delete('/entry/:id/content', async (req, res) => {
    const data = await sync.runBusiness(req.auth!, {
      kind: 'changeChatMessage', input: chatMessageChangeInput('withdraw', req.params.id, req.body),
    }, req.ip);
    res.json({ success: true, data });
  });

  router.get('/entry/:id', (req, res) => {
    const auth = req.auth!;
    const data = db.transaction(() => {
      const { message, channel, channelId } = resolveEntry(auth, req.query.channel, req.params.id);
      if (!message.timestamp || !Number.isFinite(Date.parse(message.timestamp))) return [message];
      const channels = messageChannelVariants(channelId);
      const cursor = { timestamp: message.timestamp, id: message.id };
      const audience = channel.kind === 'group' ? auth.user.id : undefined;
      const before = db.chatSearchRows(channels, cursor, pageSize, audience).reverse();
      const after = db.chatSearchRows(channels, cursor, pageSize, audience, 'after');
      return [...before, message, ...after].filter(item => canRead(auth, 'messages', item, lookup))
        .map(item => ({ ...item, channel: channelId }));
    });
    res.json({ success: true, data });
  });

  router.put('/entry/:id/reaction', (req, res) => {
    const { channel, reaction } = req.body ?? {};
    if (reaction !== null && !isChatReaction(reaction)) throw error(400, 'التفاعل غير مدعوم');
    const auth = req.auth!;
    const result = db.transaction(() => {
      const { row, message } = resolveEntry(auth, channel, req.params.id);
      if (message.removedAt) throw error(404, unavailable);
      const reactions = { ...message.reactions };
      if ((reactions[auth.user.id] ?? null) === reaction) return { reactions, changed: false };
      if (reaction === null) delete reactions[auth.user.id];
      else reactions[auth.user.id] = reaction;
      db.writeRow('messages', row.id, { ...message, reactions }, row.p, auth.user.id);
      return { reactions, changed: true };
    });
    if (result.changed) changed();
    res.json({ success: true, data: result.reactions });
  });

  router.post('/pin', (req, res) => {
    const auth = req.auth!;
    const { channel, messageId, remove } = req.body ?? {};
    if (typeof remove !== 'boolean') throw error(400, 'طلب تثبيت غير صالح');
    db.transaction(() => {
      const entry = resolveEntry(auth, channel, messageId);
      const { channelId, group, message } = entry;
      if (message.removedAt) throw error(404, unavailable);
      const allowed = entry.channel.kind === 'dm' || (entry.channel.kind === 'group'
        ? group?.ownerId === auth.user.id || group?.adminIds?.includes(auth.user.id)
        : canPinAnnouncement(channelId, auth.user.id, departments(), auth.can('tasks.intercom_broadcast') || auth.can('system.settings')));
      if (!allowed) throw error(403, 'صلاحياتك لا تسمح بتثبيت رسائل هذه المحادثة');
      const current = db.getRow('chatPins', channelId);
      if (remove) {
        if (current?.d.messageId !== messageId) throw error(409, 'تغيّرت الرسالة المثبّتة');
        // Keep the audience on the tombstone so a private channel ID does not leak via polling.
        db.deleteRow('chatPins', channelId, auth.user.id);
      } else {
        const excerpt = chatMessageExcerpt(message);
        db.writeRow('chatPins', channelId, { id: channelId, messageId, excerpt,
          ...(entry.channel.kind === 'group' ? { to: message.to } : {}),
        }, 0, auth.user.id);
      }
    });
    changed();
    res.json({ success: true });
  });
  return router;
}
