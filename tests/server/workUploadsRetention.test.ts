import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { runRetention } from '../../src/server/retention';
import { uploadsDir } from '../../src/server/uploads';
import { purgeOrphanWorkUploads, WORK_FILE_URL_PREFIX } from '../../src/server/workDeliverables';
import { stepTypesOf } from '../../src/shared/productionCards';

const DAY = 24 * 60 * 60 * 1000;
const H = { 'X-NRCS-Client': 'web' };

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer();
});
afterAll(() => server.close());

function seedWorkUpload(id: string, createdAt: string, content = 'sample-work-upload') {
  const dir = uploadsDir(server.config.dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const storedName = `${id}.txt`;
  const filePath = path.join(dir, storedName);
  fs.writeFileSync(filePath, content);
  server.db.insertWorkUpload({
    id,
    storedName,
    originalName: `${id}.txt`,
    mimeType: 'text/plain',
    sizeBytes: Buffer.byteLength(content),
    uploadedBy: 'usr-1',
    createdAt,
  });
  return filePath;
}

describe('work_uploads garbage collection and purged-entity cleanup', () => {
  it('removes orphan work_uploads older than 24h while keeping recent drafts, active refs, and trashed refs', () => {
    const { db, config } = server;
    const now = Date.now();

    const oldOrphanPath = seedWorkUpload('wupl-orphan-old', new Date(now - 2 * DAY).toISOString());
    const recentOrphanPath = seedWorkUpload('wupl-orphan-recent', new Date(now - 2 * 60 * 60 * 1000).toISOString());
    const activeTaskPath = seedWorkUpload('wupl-active-task', new Date(now - 5 * DAY).toISOString());
    const activeCardPath = seedWorkUpload('wupl-active-card', new Date(now - 5 * DAY).toISOString());
    const trashedTaskPath = seedWorkUpload('wupl-trashed-task', new Date(now - 5 * DAY).toISOString());

    db.writeRow('tasks', 'tsk-active-ref', {
      id: 'tsk-active-ref',
      title: 'مهمة نشطة بمرفق',
      status: 'TODO',
      assigneeId: 'usr-1',
      deliverables: [
        { id: 'dlv-active-task', kind: 'file', uploadId: 'wupl-active-task', url: `${WORK_FILE_URL_PREFIX}wupl-active-task`, name: 'active.txt' },
      ],
    }, 0, null);

    db.writeRow('productionCards', 'crd-active-ref', {
      id: 'crd-active-ref',
      title: 'بطاقة نشطة بمرفق',
      kind: 'OPERATIONS',
      status: 'OPEN',
      ownerId: 'usr-1',
      steps: [],
      deliverables: [
        { id: 'dlv-active-card', kind: 'file', url: `${WORK_FILE_URL_PREFIX}wupl-active-card?download=1`, name: 'card.txt' },
      ],
    }, 0, null);

    // Soft-deleted (trashed) task within retention window — file MUST NOT be deleted while restorable
    db.writeRow('tasks', 'tsk-trashed-ref', {
      id: 'tsk-trashed-ref',
      title: 'مهمة في سلة المحذوفات',
      status: 'TODO',
      assigneeId: 'usr-1',
      deletedAt: new Date(now - 2 * DAY).toISOString(),
      deliverables: [
        { id: 'dlv-trashed-task', kind: 'file', uploadId: 'wupl-trashed-task', url: `${WORK_FILE_URL_PREFIX}wupl-trashed-task`, name: 'trashed.txt' },
      ],
    }, 0, null);

    const res = runRetention(db, config.dataDir, { trashDays: 30, notificationDays: 0, logDays: 0, auditLogDays: 0 }, now);
    expect(res.workUploads).toBeGreaterThanOrEqual(1);

    // Old orphan removed from DB and disk
    expect(db.getWorkUpload('wupl-orphan-old')).toBeNull();
    expect(fs.existsSync(oldOrphanPath)).toBe(false);

    // Recent (<24h) unattached draft kept
    expect(db.getWorkUpload('wupl-orphan-recent')).not.toBeNull();
    expect(fs.existsSync(recentOrphanPath)).toBe(true);

    // Referenced by active task / card kept even though >24h old
    expect(db.getWorkUpload('wupl-active-task')).not.toBeNull();
    expect(fs.existsSync(activeTaskPath)).toBe(true);
    expect(db.getWorkUpload('wupl-active-card')).not.toBeNull();
    expect(fs.existsSync(activeCardPath)).toBe(true);

    // Referenced by trashed task kept while still in trash
    expect(db.getWorkUpload('wupl-trashed-task')).not.toBeNull();
    expect(fs.existsSync(trashedTaskPath)).toBe(true);
  });

  it('removes unreferenced work_uploads when a trashed task is permanently purged by retention, while keeping shared uploads', () => {
    const { db, config } = server;
    const now = Date.now();
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, trashRetentionDays: { tasks: 7 } }, settings.p, null);

    try {
      // Both uploads are recent (<24h old), so only entity-purge cleanup (not the 24h orphan pass) can remove them
      const exclusivePath = seedWorkUpload('wupl-purge-exclusive', new Date(now - 60 * 1000).toISOString());
      const sharedPath = seedWorkUpload('wupl-purge-shared', new Date(now - 60 * 1000).toISOString());

      db.writeRow('tasks', 'tsk-purge-target', {
        id: 'tsk-purge-target',
        title: 'مهمة ستُحذف نهائياً',
        status: 'TODO',
        assigneeId: 'usr-1',
        deletedAt: new Date(now - 10 * DAY).toISOString(),
        deliverables: [
          { id: 'dlv-ex', kind: 'file', uploadId: 'wupl-purge-exclusive', url: `${WORK_FILE_URL_PREFIX}wupl-purge-exclusive`, name: 'ex.txt' },
          { id: 'dlv-sh', kind: 'file', uploadId: 'wupl-purge-shared', url: `${WORK_FILE_URL_PREFIX}wupl-purge-shared`, name: 'sh.txt' },
        ],
      }, 0, null);

      db.writeRow('tasks', 'tsk-still-alive', {
        id: 'tsk-still-alive',
        title: 'مهمة أخرى تشارك نفس الملف',
        status: 'TODO',
        assigneeId: 'usr-1',
        deliverables: [
          { id: 'dlv-sh-2', kind: 'file', uploadId: 'wupl-purge-shared', url: `${WORK_FILE_URL_PREFIX}wupl-purge-shared`, name: 'sh.txt' },
        ],
      }, 0, null);

      const res = runRetention(db, config.dataDir, { trashDays: 7, notificationDays: 0, logDays: 0, auditLogDays: 0 }, now);
      expect(res.removed.tasks).toBeGreaterThanOrEqual(1);
      expect(db.getRow('tasks', 'tsk-purge-target')).toBeNull();

      // Exclusive upload cleaned up immediately on permanent purge
      expect(db.getWorkUpload('wupl-purge-exclusive')).toBeNull();
      expect(fs.existsSync(exclusivePath)).toBe(false);

      // Shared upload still referenced by tsk-still-alive is preserved
      expect(db.getWorkUpload('wupl-purge-shared')).not.toBeNull();
      expect(fs.existsSync(sharedPath)).toBe(true);
    } finally {
      db.writeRow('settings', settings.id, settings.d, settings.p, null);
    }
  });

  it('cleans up unreferenced work_uploads when a productionCard is hard-deleted via sync', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const up = await admin
      .post('/api/v1/work/upload')
      .set(H)
      .set('Content-Type', 'text/plain')
      .set('X-File-Name', encodeURIComponent('card-delete-gc.txt'))
      .send(Buffer.from('CARD-DELETE-GC'))
      .expect(201);
    const deliverable = up.body.deliverable;
    const record = server.db.getWorkUpload(deliverable.uploadId)!;
    const diskPath = path.join(uploadsDir(server.config.dataDir), record.storedName);
    expect(fs.existsSync(diskPath)).toBe(true);

    const stepTypeId = stepTypesOf(server.db.getRow('settings', 'singleton')?.d)[0].id;
    const createRes = await admin.post('/api/v1/data/sync').set(H).send({
      ops: [{
        c: 'productionCards',
        op: 'upsert',
        id: 'crd-hard-delete-gc',
        d: {
          id: 'crd-hard-delete-gc',
          title: 'بطاقة للحذف النهائي عبر المزامنة',
          kind: 'OPERATIONS',
          status: 'OPEN',
          priority: 'NORMAL',
          ownerId: 'usr-1',
          steps: [{ id: 'stp-gc-1', title: 'خطوة', type: stepTypeId, status: 'TODO', assigneeId: 'usr-1', complexity: 1 }],
          deliverables: [deliverable],
        },
      }],
    });
    expect(createRes.body.results[0].ok).toBe(true);

    const created = server.db.getRow('productionCards', 'crd-hard-delete-gc')!;
    const delRes = await admin.post('/api/v1/data/sync').set(H).send({
      ops: [{
        c: 'productionCards',
        op: 'delete',
        id: 'crd-hard-delete-gc',
        baseV: created.v,
      }],
    });
    expect(delRes.body.results[0].ok).toBe(true);
    expect(server.db.getRow('productionCards', 'crd-hard-delete-gc')).toBeNull();
    expect(server.db.getWorkUpload(deliverable.uploadId)).toBeNull();
    expect(fs.existsSync(diskPath)).toBe(false);
  });

  it('paginates past older referenced uploads without starving newer orphans when limit is reached by active rows', () => {
    const { db, config } = server;
    const now = Date.now();
    // Seed 3 older referenced uploads (older than the orphans), then 3 newer orphans past limit=2
    const refPaths = [
      seedWorkUpload('wupl-page-ref-1', new Date(now - 20 * DAY).toISOString()),
      seedWorkUpload('wupl-page-ref-2', new Date(now - 19 * DAY).toISOString()),
      seedWorkUpload('wupl-page-ref-3', new Date(now - 18 * DAY).toISOString()),
    ];
    const orphanPath1 = seedWorkUpload('wupl-page-orphan-1', new Date(now - 10 * DAY).toISOString());
    const orphanPath2 = seedWorkUpload('wupl-page-orphan-2', new Date(now - 9 * DAY).toISOString());
    const orphanPath3 = seedWorkUpload('wupl-page-orphan-3', new Date(now - 8 * DAY).toISOString());

    db.writeRow('tasks', 'tsk-page-refs', {
      id: 'tsk-page-refs',
      title: 'مهمة بمرفقات قديمة نشطة',
      status: 'TODO',
      assigneeId: 'usr-1',
      deliverables: [
        { id: 'dlv-p1', kind: 'file', uploadId: 'wupl-page-ref-1', url: `${WORK_FILE_URL_PREFIX}wupl-page-ref-1`, name: 'r1.txt' },
        { id: 'dlv-p2', kind: 'file', uploadId: 'wupl-page-ref-2', url: `${WORK_FILE_URL_PREFIX}wupl-page-ref-2`, name: 'r2.txt' },
        { id: 'dlv-p3', kind: 'file', uploadId: 'wupl-page-ref-3', url: `${WORK_FILE_URL_PREFIX}wupl-page-ref-3`, name: 'r3.txt' },
      ],
    }, 0, null);

    // limit=2, batchSize=2: first pages only contain referenced rows, yet pagination must reach and remove 2 orphans
    const cutoffIso = new Date(now - DAY).toISOString();
    const removedFirst = purgeOrphanWorkUploads(db, config.dataDir, cutoffIso, 2, 2);
    expect(removedFirst).toBe(2);

    // All 3 referenced uploads remain intact
    for (let i = 0; i < refPaths.length; i++) {
      expect(db.getWorkUpload(`wupl-page-ref-${i + 1}`)).not.toBeNull();
      expect(fs.existsSync(refPaths[i])).toBe(true);
    }
    // First 2 orphans removed, 3rd orphan deferred to next run
    expect(db.getWorkUpload('wupl-page-orphan-1')).toBeNull();
    expect(fs.existsSync(orphanPath1)).toBe(false);
    expect(db.getWorkUpload('wupl-page-orphan-2')).toBeNull();
    expect(fs.existsSync(orphanPath2)).toBe(false);
    expect(db.getWorkUpload('wupl-page-orphan-3')).not.toBeNull();
    expect(fs.existsSync(orphanPath3)).toBe(true);

    // Second pass picks up the remaining orphan
    const removedSecond = purgeOrphanWorkUploads(db, config.dataDir, cutoffIso, 2, 2);
    expect(removedSecond).toBe(1);
    expect(db.getWorkUpload('wupl-page-orphan-3')).toBeNull();
    expect(fs.existsSync(orphanPath3)).toBe(false);
  });
});
