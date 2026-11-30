import { expect, it } from 'vitest';
import { createTestServer } from '../helpers';
import { notifyMessage } from '../../src/server/syncNotifications';
import type { ChatMessage } from '../../src/shared/chat';

it('notifies only opted-in readers of a visited channel and excludes its sender', async () => {
  const server = await createTestServer();
  try {
    const sender = server.db.getRow('users', 'usr-2')!.d;
    const reader = server.db.getRow('users', 'usr-3')!.d;
    const optedIn = (userId: string) => server.db.writeRow('notificationPrefs', userId, {
      id: userId, userId, channels: { 'channel-message': { push: true } },
    }, 0, userId);
    optedIn(sender.id);
    optedIn(reader.id);
    const message = { id: 'channel-test', channel: 'general', userId: sender.id,
      userName: sender.fullName, text: 'رسالة اختبار القناة', timestamp: new Date().toISOString() } as ChatMessage;
    const delivered = () => server.db.listCollection('notifications').filter(row => row.d.category === 'channel-message');
    notifyMessage(server.db, message);
    expect(delivered()).toHaveLength(0);
    server.db.writeRow('chatReads', reader.id, { id: reader.id, userId: reader.id, seen: { general: message.timestamp } }, 0, reader.id);
    notifyMessage(server.db, message);
    expect(delivered().map(row => row.d.userId)).toEqual([reader.id]);
  } finally {
    server.close();
  }
});
