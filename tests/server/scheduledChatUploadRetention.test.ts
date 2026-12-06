import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { runScheduledWrites } from '../../src/server/scheduledBusinessWrites';
import { uploadsDir } from '../../src/server/uploads';
import { createTestServer } from '../helpers';

it('housekeeping removes abandoned chat attachments and keeps sent or recently uploaded files', async () => {
  const server = await createTestServer();
  try {
    const folder = uploadsDir(server.dir);
    fs.mkdirSync(folder, { recursive: true });
    const ids = ['orphan-chat', 'attached-chat', 'recent-chat'];
    for (const id of ids) {
      const createdAt = id === 'recent-chat' ? new Date().toISOString() : '2020-01-01T00:00:00Z';
      server.db.insertUpload({ id, storedName: id, originalName: id, mimeType: 'text/plain', sizeBytes: 1,
        createdAt, uploadedBy: 'employee', scope: 'chat' });
      fs.writeFileSync(path.join(folder, id), 'x');
    }
    server.db.writeRow('messages', 'message-with-upload', {
      id: 'message-with-upload', attachments: [{ id: 'attached-chat' }],
    }, 0, null);
    await runScheduledWrites(server.db, { job: 'housekeeping', retention: {
      trashDays: 0, notificationDays: 0, logDays: 0, auditLogDays: 0,
    } });
    expect(server.db.getUpload('orphan-chat')).toBeNull();
    await expect.poll(() => fs.existsSync(path.join(folder, 'orphan-chat'))).toBe(false);
    for (const id of ['attached-chat', 'recent-chat']) {
      expect(server.db.getUpload(id)).not.toBeNull();
      expect(fs.readFileSync(path.join(folder, id), 'utf8')).toBe('x');
    }
  } finally {
    server.close();
  }
});
