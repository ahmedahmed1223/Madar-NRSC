import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const HEADERS = { 'X-NRCS-Client': 'web' };

for (const width of [390, 1440]) {
  test(`W09 hides a linked library attachment after media access is revoked (${width}px)`, async ({ browser }) => {
    const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width, height: 900 }, serviceWorkers: 'block' });
    const editor = await signIn(browser, 'editor@akhbar.tv', { viewport: { width, height: 900 }, serviceWorkers: 'block' });
    let originalEditor: any;
    let cardId = '';
    let uploadId = '';
    const cardSyncRequest = (request: any) => {
      if (!request.url().endsWith('/api/v1/data/sync') || request.method() !== 'POST') return false;
      try { return request.postDataJSON().ops?.some((op: any) => op.c === 'productionCards' && op.id === cardId) || false; }
      catch { return false; }
    };
    try {
      const bootstrap = await (await admin.page.request.get('/api/v1/data')).json();
      const editorRow = bootstrap.collections.users.find((row: any) => row.d.email === 'editor@akhbar.tv');
      expect(editorRow).toBeTruthy();
      originalEditor = editorRow.d;
      const suffix = `${Date.now()}-${width}`;
      cardId = `w09-media-card-${suffix}`;
      const mediaId = `w09-media-${suffix}`;

      const upload = await admin.page.request.post('/api/v1/media/upload', {
        headers: { ...HEADERS, 'Content-Type': 'image/png', 'X-File-Name': encodeURIComponent('w09-private-attachment.png') },
        data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/7xoAAAAASUVORK5CYII=', 'base64'),
      });
      expect(upload.status()).toBe(201);
      const uploaded = await upload.json();
      const uploadUrl = uploaded.data.url as string;
      uploadId = uploadUrl.split('/').pop()!;
      const now = new Date().toISOString();
      const media = {
        id: mediaId, title: 'W09 attachment title must disappear', fileName: 'w09-private-attachment.png',
        originalName: 'w09-private-attachment.png', mimeType: 'video/mp4', mediaType: 'VIDEO', durationSeconds: 10,
        ownerId: 'usr-1', uploadedById: 'usr-1', tags: [], url: uploadUrl, fileUrl: uploadUrl,
        createdAt: now,
      };
      const card = {
        id: cardId, title: 'W09 attachment permission fixture', kind: 'OPERATIONS', priority: 'NORMAL',
        status: 'OPEN', ownerId: editorRow.id, mediaIds: [mediaId], createdById: 'usr-1', createdAt: now,
        steps: [{ id: `step-${suffix}`, title: 'مراجعة المرفق', type: 'ops_execute', status: 'TODO', complexity: 1, assigneeId: editorRow.id }],
      };
      const setup = await admin.page.request.post('/api/v1/data/sync', {
        headers: HEADERS,
        data: { ops: [
          { c: 'media', id: mediaId, op: 'upsert', d: media },
          { c: 'productionCards', id: cardId, op: 'upsert', d: card },
        ] },
      });
      const setupResult = await setup.json();
      expect(setup.ok(), JSON.stringify(setupResult.results)).toBe(true);
      expect(setupResult.results.every((result: any) => result.ok), JSON.stringify(setupResult.results)).toBe(true);

      await editor.page.goto(`/cards/${encodeURIComponent(cardId)}`);
      const startRequest = editor.page.waitForRequest(cardSyncRequest);
      const startResponse = editor.page.waitForResponse(response => cardSyncRequest(response.request()));
      await editor.page.getByRole('button', { name: 'بدء العمل', exact: true }).click();
      const startPayload = (await startRequest).postDataJSON();
      expect(startPayload.ops.find((op: any) => op.c === 'productionCards' && op.id === cardId).d).toHaveProperty('mediaIds', [mediaId]);
      expect((await startResponse).ok()).toBe(true);
      const beforePartial = await (await editor.page.request.get('/api/v1/data')).json();
      const workingCard = beforePartial.collections.productionCards.find((row: any) => row.id === cardId);
      const rangeEntryId = `w09-range-${suffix}`;
      const initialPartial = await editor.page.request.post('/api/v1/data/sync', {
        headers: HEADERS,
        data: { ops: [{ c: 'productionCards', id: cardId, op: 'upsert', baseV: workingCard.v, d: {
          ...workingCard.d,
          log: [...(workingCard.d.log || []), { id: rangeEntryId, kind: 'NOTE', delivery: 'PARTIAL', stepId: workingCard.d.steps[0].id,
            text: 'أُرفق من المكتبة: W09 attachment title must disappear', mediaIds: [mediaId],
            partial: { range: { mediaId, startSeconds: 0, endSeconds: 1 } } }],
        } }] },
      });
      const initialPartialBody = await initialPartial.json();
      expect(initialPartialBody.results[0].ok, JSON.stringify(initialPartialBody.results)).toBe(true);
      const libraryMaterials = editor.page.getByRole('region', { name: 'المواد والروابط' });
      const attachment = libraryMaterials.getByRole('link', { name: 'فتح الملف', exact: true });
      await expect(libraryMaterials.getByText('W09 attachment title must disappear', { exact: true })).toBeVisible();
      await expect(attachment).toHaveAttribute('href', uploadUrl);
      const before = await editor.page.request.get(uploadUrl);
      expect(before.status()).toBe(200);
      expect((await before.body()).byteLength).toBeGreaterThan(0);
      const beforeAccess = await (await editor.page.request.get('/api/v1/data')).json();

      const revoke = await admin.page.request.post('/api/v1/data/sync', {
        headers: HEADERS,
        data: { ops: [{ c: 'users', id: editorRow.id, op: 'upsert', baseV: editorRow.v,
          d: { ...originalEditor, customPermissions: [...new Set([...(originalEditor.customPermissions || []), '!media.view'])] } }] },
      });
      const revokeBody = await revoke.json();
      expect(revoke.ok(), JSON.stringify(revokeBody.results)).toBe(true);
      expect(revokeBody.results.every((result: any) => result.ok), JSON.stringify(revokeBody.results)).toBe(true);

      const denied = await editor.page.request.get(uploadUrl);
      expect(denied.status()).toBe(403);
      const changes = await (await editor.page.request.get(
        `/api/v1/data/changes?since=${beforeAccess.rev}&access=${encodeURIComponent(beforeAccess.access)}`,
      )).json();
      expect(changes.reset).toBe(true);
      const afterRevoke = await (await editor.page.request.get('/api/v1/data')).json();
      const revokedCardRow = afterRevoke.collections.productionCards.find((row: any) => row.id === cardId);
      expect(revokedCardRow).toBeTruthy();
      expect(revokedCardRow.d).not.toHaveProperty('mediaIds');
      const serializedCard = JSON.stringify(revokedCardRow.d);
      expect(serializedCard).not.toContain(mediaId);
      expect(serializedCard).not.toContain(uploadId);
      expect(serializedCard).not.toContain('W09 attachment title must disappear');
      expect(serializedCard).not.toContain('w09-private-attachment.png');
      expect(JSON.stringify(afterRevoke.collections.notifications)).not.toContain(mediaId);
      expect(JSON.stringify(afterRevoke.collections.notifications)).not.toContain('W09 attachment title must disappear');

      await editor.page.reload();
      await expect(editor.page.getByRole('heading', { name: 'W09 attachment permission fixture' })).toBeVisible();
      await editor.page.getByPlaceholder('وثّق ما أنجزته أو ما يحتاجه الزميل التالي…').fill('تحديث متابعة بعد سحب صلاحية الوسائط');
      const cardWriteRequest = editor.page.waitForRequest(cardSyncRequest);
      const cardWriteResponse = editor.page.waitForResponse(response => cardSyncRequest(response.request()));
      await editor.page.getByRole('button', { name: 'توثيق', exact: true }).click();
      const submittedCard = (await cardWriteRequest).postDataJSON().ops.find((op: any) => op.c === 'productionCards' && op.id === cardId);
      expect(submittedCard).toBeTruthy();
      expect(submittedCard.d).not.toHaveProperty('mediaIds');
      const cardWrite = await cardWriteResponse;
      expect(cardWrite.ok()).toBe(true);
      const cardAfterUiEdit = await (await editor.page.request.get('/api/v1/data')).json();
      const cardRow = cardAfterUiEdit.collections.productionCards.find((row: any) => row.id === cardId);
      expect(cardRow).toBeTruthy();
      expect(cardRow.d).not.toHaveProperty('mediaIds');

      // The editor can keep working on the assigned step after media permission is removed.
      // A partial output also exercises the acknowledged replay path used when a save response is lost.
      const logId = `w09-partial-${suffix}`;
      const operation = {
        c: 'productionCards', id: cardId, op: 'upsert', baseV: cardRow.v,
        requestId: `${Date.now().toString(16).padStart(16, '0')}${String(width).padStart(16, '0')}`,
        d: {
          ...cardRow.d,
          log: [...(cardRow.d.log || []), {
            id: logId, kind: 'NOTE', stepId: cardRow.d.steps[0].id, delivery: 'PARTIAL',
            text: 'تسليم جزئي بعد سحب صلاحية الوسائط', partial: { remaining: 'استكمال المراجعة' },
          }],
        },
      };
      const saved = await (await editor.page.request.post('/api/v1/data/sync', { headers: HEADERS, data: { ops: [operation] } })).json();
      expect(saved.results[0].ok, JSON.stringify(saved.results)).toBe(true);
      expect(saved.results[0].row.d).not.toHaveProperty('mediaIds');
      expect(JSON.stringify(saved.results[0].row.d)).not.toContain(mediaId);
      const revisionAfterSave = saved.results[0].row.v;
      const replay = await (await editor.page.request.post('/api/v1/data/sync', { headers: HEADERS, data: { ops: [operation] } })).json();
      expect(replay.results[0].ok, JSON.stringify(replay.results)).toBe(true);
      expect(replay.results[0].row.v).toBe(revisionAfterSave);
      expect(replay.results[0].row.d.log.filter((entry: any) => entry.id === logId)).toHaveLength(1);

      // A stale sanitized full-record update must retain server-owned references.
      const savedRow = replay.results[0].row;
      const adminAfterSave = await (await admin.page.request.get('/api/v1/data')).json();
      const retained = adminAfterSave.collections.productionCards.find((row: any) => row.id === cardId);
      expect(retained.d.mediaIds).toEqual([mediaId]);
      expect(JSON.stringify(retained.d.log)).toContain('W09 attachment title must disappear');

      const guessed = {
        c: 'productionCards', id: cardId, op: 'upsert', baseV: savedRow.v,
        d: { ...savedRow.d, mediaIds: [mediaId, `w09-guessed-${suffix}`] },
      };
      const deniedReference = await (await editor.page.request.post('/api/v1/data/sync', { headers: HEADERS, data: { ops: [guessed] } })).json();
      expect(deniedReference.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
      const deniedLogAttachment = {
        ...savedRow.d,
        log: [...savedRow.d.log, { id: `w09-guess-log-${suffix}`, kind: 'NOTE', delivery: 'PARTIAL',
          stepId: savedRow.d.steps[0].id, text: 'محاولة ربط', mediaIds: [mediaId], partial: {} }],
      };
      const deniedLog = await (await editor.page.request.post('/api/v1/data/sync', { headers: HEADERS, data: { ops: [{
        c: 'productionCards', id: cardId, op: 'upsert', baseV: savedRow.v, d: deniedLogAttachment,
      }] } })).json();
      expect(deniedLog.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
      const deniedRange = await (await editor.page.request.post('/api/v1/data/sync', { headers: HEADERS, data: { ops: [{
        c: 'productionCards', id: cardId, op: 'upsert', baseV: savedRow.v,
        d: { ...savedRow.d, log: [...savedRow.d.log, { id: `w09-guess-range-${suffix}`, kind: 'NOTE', delivery: 'PARTIAL',
          stepId: savedRow.d.steps[0].id, text: 'محاولة نطاق', partial: { range: { mediaId, startSeconds: 0, endSeconds: 1 } } }] },
      }] } })).json();
      expect(deniedRange.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
      const stillRetained = await (await admin.page.request.get('/api/v1/data')).json();
      expect(stillRetained.collections.productionCards.find((row: any) => row.id === cardId).d.mediaIds).toEqual([mediaId]);

      await editor.page.reload();
      await expect(editor.page.getByRole('heading', { name: 'W09 attachment permission fixture' })).toBeVisible();
      await expect(editor.page.getByText('W09 attachment title must disappear', { exact: true })).toHaveCount(0);
      await expect(editor.page.getByRole('link', { name: 'فتح الملف', exact: true })).toHaveCount(0);
      await expect(editor.page.getByText('إرفاق من مكتبة الوسائط', { exact: true })).toHaveCount(0);
      const exposed = await editor.page.locator('body').innerText();
      expect(exposed).not.toContain(uploadId);
      expect(exposed).not.toContain('w09-private-attachment.png');
      expect(await editor.page.locator('a[href*="/api/v1/media/files/"]').count()).toBe(0);
    } finally {
      if (originalEditor && cardId) {
        const latest = await (await admin.page.request.get('/api/v1/data')).json();
        const row = latest.collections.users.find((item: any) => item.d.id === originalEditor.id);
        if (row) await admin.page.request.post('/api/v1/data/sync', {
          headers: HEADERS,
          data: { ops: [{ c: 'users', id: row.id, op: 'upsert', baseV: row.v, d: originalEditor }] },
        });
      }
      await editor.close();
      await admin.close();
    }
  });
}
