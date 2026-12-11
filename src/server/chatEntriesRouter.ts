import { Router } from 'express';
import { assignedWorkOnly } from '../shared/assignedWork';
import {
  canPinAnnouncement, canonicalMessageChannel, chatStickerLabel, isChatReaction, isMessageEntryAddress,
  messageChannelVariants, parseChannel, type ChatMessage, type Conversation,
} from '../shared/chat';
import type { CollectionName } from '../shared/collections';
import { departmentsOf } from '../shared/departments';
import { requireAuth, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { requireModule } from './moduleAccess';
import { canRead } from './policy';

const pageSize = 20;
const unavailable = 'الرسالة غير متاحة في هذه المحادثة';

export function chatEntriesRouter(db: NewsroomDatabase, changed: () => void, error: (status: number, message: string) => Error) {
  const router = Router();
  router.use(requireAuth, requireModule('messaging'), (req, res, next) => {
    if (assignedWorkOnly(req.auth!.can)) throw error(403, 'المراسلات غير متاحة لهذا الحساب');
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
  const departments = () => departmentsOf(lookup('settings', 'singleton'));

  function resolveEntry(auth: AuthContext, channelName: unknown, id: unknown) {
    if (typeof channelName !== 'string' || typeof id !== 'string' || !isMessageEntryAddress(channelName, id))
      throw error(400, 'عنوان الرسالة غير صالح');
    const channelId = canonicalMessageChannel(channelName);
    const channel = parseChannel(channelId, departments());
    if (!channel) throw error(404, unavailable);
    const row = db.getRow('messages', id);
    const message = row?.d as ChatMessage | undefined;
    const group = channel.kind === 'group' ? lookup('conversations', channel.id) as Conversation | undefined : undefined;
    if (!row || !message || canonicalMessageChannel(message.channel) !== channelId ||
        !canRead(auth, 'messages', message, lookup) ||
        (channel.kind === 'group' && (!group?.memberIds.includes(auth.user.id) || group.deletedAt))) {
      throw error(404, unavailable);
    }
    return { row, message, channel, channelId, group };
  }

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
        const excerpt = (message.text || chatStickerLabel(message.stickerId) || message.ref?.title || message.attachments?.[0]?.name || 'رسالة').slice(0, 350);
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
