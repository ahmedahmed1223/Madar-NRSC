import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('task attachment quick peek keeps scope, keyboard focus and a separately opened source', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const id = 'task-attachment-peek';
  const taskTitle = 'مهمة معاينة المرفق التجريبية';
  const base = '/api/v1/media-archive/attachments/tasks/' + id;
  const sample = readFileSync('tests/fixtures/archive-timing.webm');
  const readonlyTitle = 'مادة متاحة للتوصيف فقط';
  const playTitle = 'مقطع مرجعي للمهمة';
  let delay = false;
  let release = () => {};
  const barrier = new Promise<void>(resolve => { release = resolve; });
  try {
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'tasks', id, op: 'upsert', d: { id, title: taskTitle, priority: 'NORMAL', status: 'TODO', assigneeId: 'usr-1' } }] } });
    expect((await response.json()).results[0].ok).toBe(true);
    await page.context().route('**/api/v1/media-archive/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/capabilities')) return route.fulfill({ json: { enabled: true, play: true, binding: 'a'.repeat(64) } });
      if (path === base) return route.fulfill({ json: { editable: false, items: [
        { id: 'read', startMs: null, endMs: null },
        { id: 'play', startMs: 1250, endMs: 4000 },
        { id: 'denied', startMs: null, endMs: null },
      ] } });
      if (path === base + '/read') {
        if (delay) await barrier;
        await route.fulfill({ json: { materialId: 'id:read', title: readonlyTitle, state: 'archived', canPlay: false } }).catch(() => {});
        return;
      }
      if (path === base + '/play') return route.fulfill({ json: { materialId: 'id:play', title: playTitle, state: 'active', canPlay: true } });
      if (path === base + '/denied') return route.fulfill({ status: 403, json: { title: 'عنوان لا ينبغي عرضه' } });
      if (path === base + '/play/stream') {
        const start = Number(/^bytes=(\d+)-/.exec(route.request().headers().range ?? '')?.[1] || 0);
        return route.fulfill({ status: start ? 206 : 200, body: sample.subarray(start), contentType: 'video/webm',
          headers: { 'Accept-Ranges': 'bytes', ...(start ? { 'Content-Range': 'bytes ' + start + '-' + (sample.length - 1) + '/' + sample.length } : {}) } });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/tasks/' + id);
    const task = page.getByRole('dialog', { name: taskTitle });
    if (!await task.isVisible()) await page.getByRole('button', { name: 'التفاصيل والتسليم: ' + taskTitle }).click();
    const attachments = task.getByRole('region', { name: 'مرفقات الأرشيف', exact: true });
    const peek = attachments.getByRole('region', { name: 'معاينة مرفق الأرشيف', exact: true });
    const read = attachments.getByRole('button', { name: 'فتح المرفق 1' });
    await read.press('Enter');
    await expect(peek.getByRole('heading', { name: readonlyTitle })).toBeVisible();
    await expect(peek).toBeFocused();
    await expect(peek.locator('video, audio, a')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(peek).toHaveCount(0);
    await expect(task).toBeVisible();
    await expect(read).toBeFocused();

    delay = true;
    const delayed = page.waitForRequest(request => new URL(request.url()).pathname === base + '/read');
    await read.click();
    await delayed;
    const denied = attachments.getByRole('button', { name: 'فتح المرفق 3' });
    await denied.click();
    await expect(peek.getByRole('status')).toContainText('غير متاح ضمن صلاحياتك');
    release();
    await expect(attachments.getByText(readonlyTitle, { exact: true })).toHaveCount(0);
    await expect(attachments.getByText('عنوان لا ينبغي عرضه', { exact: true })).toHaveCount(0);
    await expect(peek.locator('video, audio, a')).toHaveCount(0);

    await page.setViewportSize({ width: 1440, height: 900 });
    const play = attachments.getByRole('button', { name: 'فتح المرفق 2' });
    await play.click();
    await expect(peek.getByRole('heading', { name: playTitle })).toBeVisible();
    await expect(peek.locator('video')).toHaveAttribute('src', base + '/play/stream');
    const source = peek.getByRole('link', { name: 'فتح ملف المصدر في تبويب جديد' });
    await expect(source).toHaveAttribute('href', base + '/play/stream');
    await expect(source).toHaveAttribute('target', '_blank');
    const tabOpened = page.context().waitForEvent('page');
    await source.click();
    const sourceTab = await tabOpened;
    await expect(sourceTab).toHaveURL(base + '/play/stream');
    await sourceTab.close();
    await peek.getByRole('button', { name: 'إغلاق معاينة المرفق' }).click();
    await expect(play).toBeFocused();
    await expect(task).toBeVisible();
    await expect(page).toHaveURL('/tasks/' + id);
    expect(errors).toEqual([]);
  } finally {
    release();
    await page.context().close();
  }
});

test('an episode user selects one protected archive reference and sees revocation without an AI request', async ({ browser }, info) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const { page, errors } = session;
  try {
    const data = await (await page.request.get('/api/v1/data')).json();
    const id = data.collections.episodes[0].id;
    const attachmentId = 'selected-protected-attachment';
    const base = '/api/v1/media-archive/attachments/episodes/' + id;
    const protectedSource = '/api/v1/workspace-assistant/archive-source';
    const attempts: unknown[] = [];
    let aiRequests = 0;
    await page.route('**/api/v1/ai/copilot', route => { aiRequests++; return route.abort(); });
    await page.route('**/api/v1/media-archive/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/capabilities')) return route.fulfill({ json: { enabled: true, play: false, binding: 'a'.repeat(64) } });
      if (path === base) return route.fulfill({ json: { editable: false, items: [{ id: attachmentId, startMs: 0, endMs: 1800 }] } });
      if (path === base + '/' + attachmentId) return route.fulfill({ json: { materialId: 'id:protected-fixture',
        title: 'مرفق حلقة تجريبي', state: 'archived', canPlay: false } });
      return route.fulfill({ status: 404, json: {} });
    });
    await page.route('**' + protectedSource, route => {
      const request = route.request();
      if (request.method() === 'GET') return route.fulfill({ json: { available: true } });
      attempts.push(request.postDataJSON());
      if (attempts.length > 1) return route.fulfill({ status: 404, json: { code: 'ASSISTANT_SOURCE_UNAVAILABLE', error: 'private-fixture' } });
      return route.fulfill({ json: { success: true,
        scope: { userId: request.headers()['x-nrcs-assistant-actor'], dbId: request.headers()['x-nrcs-assistant-database'] },
        data: {
          kind: 'protected-archive-source', classification: 'local-only',
          source: { target: 'episodes', targetId: id, attachmentId, checkedAt: '2026-12-10T13:32:00.000Z' },
          suggestions: ['راجع المقطع المحدّد في مَشهد وثبّت سياق الاقتباس قبل الاستشهاد به.'],
        },
      } });
    });
    await page.goto('/episodes/' + id);
    const attachments = page.getByRole('region', { name: 'مرفقات الأرشيف', exact: true });
    await attachments.getByRole('button', { name: 'فتح المرفق 1' }).press('Enter');
    const peek = attachments.getByRole('region', { name: 'معاينة مرفق الأرشيف', exact: true });
    const selected = peek.getByRole('button', { name: 'اختيار المرفق مصدرًا محميًا' });
    await expect(selected).toBeVisible();
    expect(attempts).toEqual([]);
    await selected.press('Enter');
    await expect(peek.getByRole('status').filter({ hasText: 'اقتراح محلي عن مرجع مَشهد' })).toBeVisible();
    await peek.screenshot({ path: info.outputPath('protected-mashhad-source-390.png') });
    await selected.press('Enter');
    await expect(peek.getByRole('alert')).toContainText('لم يعد المصدر المحدّد متاحًا للاقتراح');
    await expect(peek.getByText('اقتراح محلي عن مرجع مَشهد')).toHaveCount(0);
    await expect(peek).not.toContainText('private-fixture');
    expect(attempts).toEqual([
      { target: 'episodes', targetId: id, attachmentId },
      { target: 'episodes', targetId: id, attachmentId },
    ]);
    expect(aiRequests).toBe(0);
    expect(errors).toEqual([]);
  } finally { await session.close(); }
});
