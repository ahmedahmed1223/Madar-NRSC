import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQKK0EAAGXAP/XeyBSAAAAAElFTkSuQmCC', 'base64');
const image = { name: 'صورة.png', mimeType: 'image/png', buffer: tinyPng };
const tinyJpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8APv/Z', 'base64');

test('bulletin images preserve row text and use a protected revision-bound preview', async ({ browser, browserName }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const bulletin = { id: 'bulletin-media', name: 'موجز الصور', design: 'نشرة مصورة', revision: 1, page: 0, pageCount: 1,
      total: 0, onAir: false, playbackSupported: false, headlinePaste: false, canUploadPhoto: true, photoFields: ['Picture'], imageField: 'Picture',
      fields: [{ name: 'Title', label: 'عنوان الفقرة', kind: 'text', required: true, maxLength: 100 }, { name: 'Body', label: 'نص الموجز', kind: 'text', maxLength: 240 }, { name: 'Picture', label: 'الصورة الرئيسية', kind: 'media' }],
      rows: [] as { id: string; values: Record<string, string>; media: string[]; skipped: boolean }[],
    };
    // WebKit omits file parts in intercepted postDataBuffer(). Read a clone of
    // the actual request in the browser before routing to our synthetic bridge.
    const uploads: number[][] = [];
    if (browserName === 'webkit') {
      await page.exposeFunction('recordBulletinUpload', (bytes: number[]) => uploads.push(bytes));
      await page.addInitScript(() => {
        const original = window.fetch;
        window.fetch = async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input), location.href);
          if (/\/bulletins\/photo(-row)?$/.test(url.pathname)) {
            const request = new Request(input, init);
            const bytes = await request.clone().arrayBuffer();
            await (window as typeof window & { recordBulletinUpload(bytes: number[]): Promise<void> })
              .recordBulletinUpload(Array.from(new Uint8Array(bytes)));
            return original(request);
          }
          return original(input, init);
        };
      });
    }
    const stages: string[] = [];
    let forceConflict = true;
    await page.route(/\/api\/v1\/cg(?:\/|$)/, async route => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      const values = Object.fromEntries(url.searchParams);
      if (path === '/api/v1/cg') return route.fulfill({ json: { canConfigure: true, canEdit: true, canAir: false,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: false, modules: ['bulletins'] }],
      } });
      if (path.endsWith('/bulletins')) return route.fulfill({ json: {
        items: [{ id: bulletin.id, title: bulletin.name, state: 'saved', rows: bulletin.rows.length }], page: 0, pageCount: 1, total: 1,
      } });
      if (path.endsWith('/editor')) return route.fulfill({ json: bulletin });
      if (path.endsWith('/photo-row')) {
        stages.push('create');
        expect(values).toMatchObject({ id: bulletin.id, revision: '1', field: 'Picture' });
        expect(route.request().headers()['content-type']).toContain('multipart/form-data; boundary=');
        const buffer = browserName === 'webkit' ? Buffer.from(uploads.shift()!) : route.request().postDataBuffer()!;
        expect(buffer.includes(tinyJpeg)).toBe(true);
        expect(buffer.toString('utf8')).toContain('name="image"');
        expect(buffer.toString('utf8')).toContain('name="values"');
        expect(buffer.toString('utf8')).toContain('عنوان عربي محفوظ');
        bulletin.rows = [{ id: 'photo-row', values: { Title: 'عنوان عربي محفوظ' }, media: ['Picture'], skipped: false }];
        bulletin.total = 1;
        bulletin.revision++;
        return route.fulfill({ json: bulletin });
      }
      if (path.endsWith('/photo')) {
        stages.push('replace');
        expect(values).toMatchObject({ id: bulletin.id, rowId: 'photo-row', revision: String(bulletin.revision), field: 'Picture' });
        expect(route.request().headers()['content-type']).toBe('application/octet-stream');
        expect(browserName === 'webkit' ? Buffer.from(uploads.shift()!) : route.request().postDataBuffer()).toEqual(tinyPng);
        bulletin.revision++;
        if (forceConflict) {
          forceConflict = false;
          return route.fulfill({ status: 409, json: { code: 'bulletin_stale', error: 'تغيّر الموجز' } });
        }
        return route.fulfill({ json: bulletin });
      }
      if (path.endsWith('/scene-images')) {
        if (route.request().method() === 'GET') return route.fulfill({ json: { items: [{ slot: 1, label: 'لقطة المشهد' }], selection: 'scene-1', page: 0, pageCount: 1 } });
        expect(route.request().postDataJSON()).toEqual({ id: bulletin.id, rowId: 'photo-row', revision: bulletin.revision, selection: 'scene-1', slot: 1 });
        stages.push('scene');
        bulletin.revision++;
        return route.fulfill({ json: bulletin });
      }
      if (path.endsWith('/preview-image')) {
        expect(values).toEqual({ id: bulletin.id, rowId: 'photo-row', field: 'Picture', revision: String(bulletin.revision), stamp: 'stamp-' + bulletin.revision });
        return route.fulfill({ body: tinyPng, contentType: 'image/png' });
      }
      if (path.endsWith('/preview')) {
        expect(values.revision).toBe(String(bulletin.revision));
        return route.fulfill({ json: { ...bulletin, stamp: 'stamp-' + bulletin.revision, plannedCount: 0,
          rows: bulletin.rows.map(row => ({ ...row, number: 1, imageFields: ['Picture'] })) } });
      }
      return route.fulfill({ json: {} });
    });

    const open = () => page.getByRole('button', { name: 'فتح موجز الصور', exact: true }).click();
    await page.goto('/breaking');
    await open();
    await page.getByRole('button', { name: 'إضافة صف', exact: true }).click();
    const add = page.getByRole('form', { name: 'إضافة صف للموجز', exact: true });
    const caption = add.getByRole('textbox', { name: 'عنوان الفقرة', exact: true });
    expect(await caption.evaluate(field => field.tagName)).toBe('INPUT');
    const body = add.getByLabel('نص الموجز', { exact: true });
    expect(await body.evaluate(field => field.tagName)).toBe('TEXTAREA');
    await caption.fill('عنوان عربي محفوظ');
    await body.fill('نص تجريبي للموجز');
    await expect(caption).toHaveAccessibleDescription('16 / 100 حرف');
    const expandCaption = add.getByRole('button', { name: 'تكبير حقل عنوان الفقرة', exact: true });
    await expandCaption.press('Enter');
    await expect(caption).toHaveAttribute('rows', '8');
    await expect(caption).toHaveValue('عنوان عربي محفوظ');
    await add.getByRole('button', { name: 'تصغير حقل عنوان الفقرة', exact: true }).click();
    expect(await caption.evaluate(field => field.tagName)).toBe('INPUT');
    const expandBody = add.getByRole('button', { name: 'تكبير حقل نص الموجز', exact: true });
    await expandBody.click();
    await expect(body).toHaveAttribute('rows', '8');
    await expect(body).toHaveValue('نص تجريبي للموجز');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await add.getByRole('button', { name: 'تصغير حقل نص الموجز', exact: true }).click();
    await expect(body).toHaveAttribute('rows', '3');
    await add.getByLabel('الصورة (اختياري)').setInputFiles({ name: 'wrong.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
    await add.getByRole('button', { name: 'حفظ الصف' }).click();
    await expect(add.getByRole('alert')).toContainText('صيغة الصورة غير صالحة');
    await expect(caption).toHaveValue('عنوان عربي محفوظ');
    expect(stages).toEqual([]);
    await add.getByLabel('الصورة (اختياري)').setInputFiles({ name: 'صورة.jpg', mimeType: 'image/jpeg', buffer: tinyJpeg });
    await add.getByRole('button', { name: 'حفظ الصف' }).click();
    await expect(add).toHaveCount(0);
    await expect(page.getByText('عنوان عربي محفوظ', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'استبدال صورة الصورة الرئيسية', exact: true }).click();
    const upload = page.getByRole('dialog', { name: 'رفع صورة الصف', exact: true });
    await upload.getByLabel('الصورة', { exact: true }).setInputFiles(image);
    await upload.getByRole('button', { name: 'حفظ الصورة' }).click();
    await upload.getByRole('button', { name: 'استخدام النسخة الأحدث' }).click();
    await upload.getByRole('button', { name: 'حفظ الصورة' }).click();
    await expect(upload).toHaveCount(0);

    await page.getByRole('button', { name: 'اختيار من المشهد', exact: true }).click();
    const scene = page.getByRole('dialog', { name: 'اختيار صورة من المشهد', exact: true });
    await scene.getByRole('radio', { name: 'لقطة المشهد' }).check();
    await scene.getByRole('button', { name: 'حفظ الصورة', exact: true }).click();
    await expect(scene).toHaveCount(0);

    await page.reload();
    await open();
    await page.getByRole('button', { name: 'معاينة صورة الصورة الرئيسية', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'معاينة صورة الصف', exact: true });
    const displayed = preview.getByRole('img', { name: 'صورة الصورة الرئيسية' });
    await expect(displayed).toBeVisible();
    await expect.poll(() => displayed.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(1);
    expect(stages).toEqual(['create', 'replace', 'replace', 'scene']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
