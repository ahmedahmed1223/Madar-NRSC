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
        originalName: 'w09-private-attachment.png', mimeType: 'image/png', mediaType: 'IMAGE',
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
      const attachment = editor.page.getByRole('link', { name: 'فتح الملف', exact: true });
      await expect(editor.page.getByText('W09 attachment title must disappear', { exact: true })).toBeVisible();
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
      const cardRow = afterRevoke.collections.productionCards.find((row: any) => row.id === cardId);
      expect(cardRow).toBeTruthy();
      expect(cardRow.d).not.toHaveProperty('mediaIds');
      const serializedCard = JSON.stringify(cardRow.d);
      expect(serializedCard).not.toContain(mediaId);
      expect(serializedCard).not.toContain(uploadId);
      expect(serializedCard).not.toContain('W09 attachment title must disappear');
      expect(serializedCard).not.toContain('w09-private-attachment.png');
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
