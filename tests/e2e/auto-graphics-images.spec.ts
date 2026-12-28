import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function landscape(page: Page, sunset = false) {
  const png = await page.evaluate((sunset) => {
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 600;
    const ctx = canvas.getContext('2d')!;
    const sky = ctx.createLinearGradient(0, 0, 0, 400);
    sky.addColorStop(0, sunset ? '#664267' : '#648fbd');
    sky.addColorStop(1, sunset ? '#ff9160' : '#ffcf8d');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 900, 600);
    ctx.fillStyle = '#fff0bd';
    ctx.beginPath();
    ctx.arc(325, 190, 68, 0, Math.PI * 2);
    ctx.fill();
    ['#6b838b', '#386460', '#163f47'].forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, 600);
      for (let x = 0; x <= 900; x++) ctx.lineTo(x, 315 + i * 70 + Math.sin(x / 120 + i * 2) * 60);
      ctx.lineTo(900, 600);
      ctx.fill();
    });
    return canvas.toDataURL().split(',')[1];
  }, sunset);
  return { name: 'hills.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') };
}

const offered = { provider: 'openai', model: 'gpt-image-2' };

async function openPoster(page: Page, generated?: string) {
  const calls: Record<string, unknown>[] = [];
  const reviews: { requestKey: string; confirmation: string }[] = [];
  const unexpected: string[] = [];
  const models = generated ? [{ ...offered, reference: true }] : [];
  await page.route(/\/api\/v1\/(?:ai|media|graphics-studio|cg|ograf)(?:[-/]|$)/, route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/ai-workspace/images') {
      if (request.method() === 'GET') return route.fulfill({ json: { data: { models } } });
      if (generated && request.method() === 'POST') {
        const command = request.postDataJSON();
        calls.push(command);
        if (command.action === 'review') {
          const data = { requestKey: Date.now() + '.' + randomUUID(), confirmation: String(reviews.length + 1).repeat(64) };
          reviews.push(data);
          return route.fulfill({ json: { data: { ...data, maximum: '0.2' } } });
        }
        if (command.action === 'generate') return route.fulfill({ json: { data: { image: generated } } });
      }
    }
    if (request.method() === 'GET') return route.continue();
    unexpected.push(request.method() + ' ' + path);
    return route.abort();
  });
  await page.goto('/media/auto-graphics');
  await page.getByRole('button', { name: 'الصور', exact: true }).click();
  const poster = page.getByRole('region', { name: 'تصميم منشور', exact: true });
  const preview = poster.getByLabel('معاينة المنشور');
  const frame = () => preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  return { poster, preview, frame, calls, reviews, unexpected };
}

test('an offered image model requires review and sends only the opted-in reference and background description', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const generated = 'data:image/png;base64,' + (await landscape(page, true)).buffer.toString('base64');
    const { poster, frame, calls, reviews, unexpected } = await openPoster(page, generated);
    await expect(poster.getByLabel('نموذج التصميم')).toHaveValue('openai:gpt-image-2');
    const title = poster.getByLabel('عنوان المنشور');
    const headline = 'موسم الزيتون في قرى الجبل';
    const copy = 'انضمّ إلى يوم القطاف الجماعي.';
    const prompt = 'سماء بنفسجية عند الغروب فوق التلال، دون كتابة';
    await title.fill(headline);
    await poster.getByLabel('نص المنشور').fill(copy);
    await poster.getByLabel('وصف الخلفية').fill(prompt);
    await poster.getByLabel('صورة مرجعية').setInputFiles(await landscape(page));
    const share = poster.getByRole('checkbox', { name: /إرسال الصورة المرجعية/ });
    await expect(share).toBeEnabled();
    await expect(share).not.toBeChecked();
    expect(calls).toEqual([]);
    const start = poster.getByRole('button', { name: 'توليد الخلفية', exact: true });
    const dialog = page.getByRole('alertdialog');
    const approve = dialog.getByRole('button', { name: 'توليد الصورة', exact: true });
    await start.click();
    await expect(approve).toBeVisible();
    await expect(dialog).toContainText(prompt);
    await expect(dialog).toContainText('لن تُرسل أي صورة');
    expect(calls).toEqual([{ action: 'review', ...offered, prompt: expect.stringContaining(prompt), aspect: '1:1' }]);
    expect(calls[0].prompt).not.toContain(headline);
    expect(calls[0].prompt).not.toContain(copy);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await share.check();
    expect(calls).toHaveLength(1);
    const local = await frame();
    await start.click();
    await expect(approve).toBeVisible();
    await expect(dialog).toContainText('ستُرسل الصورة المرجعية');
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ ...calls[0], reference: expect.stringMatching(/^data:image\/(jpeg|png);base64,/) });
    await approve.click();
    await expect(poster.getByRole('button', { name: 'الرجوع للأصل' })).toBeVisible();
    await expect.poll(async () => (await frame()) !== local).toBe(true);
    expect(calls[2]).toEqual({ ...calls[1], ...reviews[1], action: 'generate', consent: true });
    await expect(title).toHaveValue(headline);
    await expect(poster.getByLabel('نص المنشور')).toHaveValue(copy);
    const composed = await frame();
    await title.fill('موعد القطاف الجماعي');
    await expect.poll(async () => (await frame()) !== composed).toBe(true);
    await poster.getByRole('button', { name: 'مسح المسودة', exact: true }).click();
    await dialog.getByRole('button', { name: 'مسح الآن', exact: true }).click();
    await expect(title).toHaveValue('');
    expect(calls).toHaveLength(3);
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('a caption-free image edit stays a preview until accepted and can be restored to the original pixels', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const generated = 'data:image/png;base64,' + (await landscape(page, true)).buffer.toString('base64');
    const { poster, preview, frame, calls, reviews, unexpected } = await openPoster(page, generated);
    await expect(poster.getByLabel('نموذج التصميم')).toHaveValue('openai:gpt-image-2');
    await expect(poster.getByLabel('عنوان المنشور')).toHaveValue('');
    await expect(poster.getByLabel('نص المنشور')).toHaveValue('');
    await poster.getByLabel('صورة مرجعية').setInputFiles(await landscape(page));
    const button = (name: string) => poster.getByRole('button', { name, exact: true });
    await button('تعديل صورة').click();
    const description = poster.getByLabel('وصف التعديل');
    const prompt = 'حوّل لون السماء إلى البنفسجي وقت الغروب وأبقِ التلال كما هي';
    const dialog = page.getByRole('alertdialog');
    const save = button('تنزيل PNG');
    const accept = button('اعتماد التعديل');
    const sky = () => preview.evaluate((canvas: HTMLCanvasElement) => Array.from(
      canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 10, 1, 1).data,
    ));
    await expect(preview).toBeVisible();
    await expect.poll(async () => (await sky())[3]).toBe(255);
    const original = await frame();
    const originalSky = await sky();
    expect(calls).toEqual([]);

    async function requestEdit() {
      const before = calls.length;
      await description.fill(prompt);
      await button('معاينة التعديل').click();
      await expect(dialog).toContainText(prompt);
      expect(calls).toHaveLength(before + 1);
      expect(calls[before]).toMatchObject({
        ...offered, action: 'review', prompt: expect.stringContaining(prompt),
        reference: expect.stringMatching(/^data:image\/(jpeg|png);base64,/),
      });
      await dialog.getByRole('button', { name: 'توليد الصورة', exact: true }).click();
      await expect(accept).toBeEnabled();
      await expect(save).toBeDisabled();
      await expect.poll(sky).not.toEqual(originalSky);
      expect(calls[before + 1]).toEqual({ ...calls[before], ...reviews.at(-1), action: 'generate', consent: true });
    }

    await requestEdit();
    await button('تجاهل التعديل').click();
    await expect(accept).toBeHidden();
    await expect.poll(async () => (await frame()) === original).toBe(true);
    await requestEdit();
    const variation = await frame();
    const screenshots = process.env.E2E_POSTER_SCREENSHOT_DIR;
    if (screenshots) await poster.screenshot({ path: join(screenshots, 'poster-edit-review.png'), animations: 'disabled' });
    await accept.click();
    await expect(save).toBeEnabled();
    await expect.poll(async () => (await frame()) === variation).toBe(true);
    await button('الرجوع للأصل').click();
    await expect.poll(sky).toEqual(originalSky);
    await expect.poll(async () => (await frame()) === original).toBe(true);
    await button('مسح المسودة').click();
    await dialog.getByRole('button', { name: 'مسح الآن', exact: true }).click();
    await expect(preview).toBeHidden();
    expect(calls).toHaveLength(4);
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('loads a local brand font, matches a cropped Arabic line and releases the font on clear', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { poster, preview, unexpected } = await openPoster(page);
    const screenshots = process.env.E2E_POSTER_SCREENSHOT_DIR;
    const line = 'موسم قطف الزيتون';
    const title = poster.getByLabel('عنوان المنشور');
    const save = poster.getByRole('button', { name: 'تنزيل PNG', exact: true });
    const registered = () => page.evaluate(() => Array.from(document.fonts)
      .map(face => face.family.replace(/["']/g, '')).find(family => family.startsWith('MadarPost')) ?? '');
    const rendered = () => preview.evaluate((canvas: HTMLCanvasElement) => canvas.getContext('2d')!.font);
    await title.fill(line);
    await expect(save).toBeEnabled();
    expect(await registered()).toBe('');
    expect(await rendered()).not.toContain('MadarPost');
    if (screenshots) await preview.screenshot({ path: join(screenshots, 'poster-font-default.png') });
    await page.route('**/*', route => {
      const request = route.request();
      if (request.method() !== 'POST') return route.fallback();
      const type = request.headers()['content-type'] ?? '';
      if (!/multipart|font\/|image\/|octet-stream/i.test(type) && !/data:(image|font)\/|\.woff2/i.test(request.postData() ?? '')) {
        return route.fallback();
      }
      unexpected.push(new URL(request.url()).pathname);
      return route.abort();
    });
    await poster.getByLabel('تحميل خط خاص').setInputFiles(
      'node_modules/@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-400-normal.woff2',
    );
    await expect.poll(registered).toMatch(/^MadarPost/);
    const family = await registered();
    await expect.poll(rendered).toContain(family);
    if (screenshots) await preview.screenshot({ path: join(screenshots, 'poster-font-custom.png') });

    const sample = await page.evaluate(({ family, line }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 1024;
      canvas.height = 320;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fafafa';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.direction = 'rtl';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '82px "' + family + '"';
      ctx.fillStyle = '#182434';
      ctx.fillText(line, 512, 160);
      return canvas.toDataURL().split(',')[1];
    }, { family, line });
    await poster.getByLabel('صورة مرجعية').setInputFiles({
      name: 'sample-line.png', mimeType: 'image/png', buffer: Buffer.from(sample, 'base64'),
    });
    await poster.locator('summary').filter({ hasText: 'مطابقة الخط' }).click();
    const crop = poster.getByLabel('تحديد سطر المرجع');
    await expect(crop).toBeVisible();
    await crop.scrollIntoViewIfNeeded();
    const box = await crop.boundingBox();
    if (!box) throw new Error('Reference crop was not rendered');
    await page.mouse.move(box.x + box.width * 0.08, box.y + box.height * 0.15);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.92, box.y + box.height * 0.85, { steps: 8 });
    await page.mouse.up();
    await poster.getByLabel('السطر كما يظهر في الصورة').fill(line);
    await poster.getByRole('button', { name: 'اقتراح أقرب خط' }).click();
    await expect(poster.getByText(/أقرب تطابق/)).toBeVisible();
    if (screenshots) await poster.screenshot({ path: join(screenshots, 'poster-font-match.png'), animations: 'disabled' });
    await poster.getByRole('button', { name: 'مسح المسودة', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'مسح الآن', exact: true }).click();
    await expect(title).toHaveValue('');
    await expect.poll(registered).toBe('');
    await expect(crop).toBeHidden();
    await title.fill(line);
    await expect(save).toBeEnabled();
    expect(await rendered()).not.toContain('MadarPost');
    await poster.getByRole('button', { name: 'مسح المسودة', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'مسح الآن', exact: true }).click();
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
  test(`local Arabic poster previews edits, downloads a PNG and clears only on confirmation at ${viewport.width}px`, async ({ browser }) => {
    const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { viewport, serviceWorkers: 'block' });
    try {
      const { poster, preview, frame, unexpected } = await openPoster(page);
      const title = poster.getByLabel('عنوان المنشور');
      const body = poster.getByLabel('نص المنشور');
      const model = poster.getByLabel('نموذج التصميم');
      const upload = poster.getByLabel('صورة مرجعية');
      const save = poster.getByRole('button', { name: 'تنزيل PNG', exact: true });
      await expect(title).toBeVisible();
      await expect(body).toBeVisible();
      await expect(model).toBeVisible();
      await expect(model).toHaveValue('');
      await expect(upload).toHaveAttribute('accept', /image\/(?:\*|png)/);
      await title.fill('موسم الزيتون');
      await expect(preview).toBeVisible();
      await expect(save).toBeEnabled();
      await page.evaluate(() => document.fonts.ready);
      const initial = await frame();
      const headline = 'انطلاق موسم قطف الزيتون';
      await title.fill(headline);
      await expect.poll(async () => (await frame()) !== initial).toBe(true);
      const titled = await frame();
      await body.fill('متطوعون يساندون المزارعين في أول أيام القطاف على سفوح التلال.');
      await expect.poll(async () => (await frame()) !== titled).toBe(true);
      const textOnly = await frame();
      await upload.setInputFiles(await landscape(page));
      await expect.poll(async () => (await frame()) !== textOnly).toBe(true);
      await expect(model).toHaveValue('');
      await expect.poll(() => poster.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      const screenshots = process.env.E2E_POSTER_SCREENSHOT_DIR;
      if (screenshots) await poster.screenshot({ path: join(screenshots, `poster-${viewport.width}.png`), animations: 'disabled' });
      if (viewport.width === 390) {
        await poster.getByRole('button', {name:'معاينة',exact:true}).click();
        await expect(preview).toBeInViewport({ratio:0.95});
        if (screenshots) await page.screenshot({ path: join(screenshots, 'mobile-preview.png'), animations:'disabled' });
      }

      const file = page.waitForEvent('download');
      await save.click();
      const download = await file;
      expect(download.suggestedFilename()).toMatch(/\.png$/i);
      const png = await readFile((await download.path())!);
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual(
        await preview.evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.height]),
      );

      const clear = poster.getByRole('button', { name: 'مسح المسودة', exact: true });
      await clear.click();
      const confirm = page.getByRole('alertdialog').getByRole('button', { name: 'مسح الآن', exact: true });
      await expect(confirm).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(confirm).toBeHidden();
      await expect(title).toHaveValue(headline);
      await clear.click();
      await confirm.click();
      await expect(title).toHaveValue('');
      await expect(body).toHaveValue('');
      await expect(preview).toBeHidden();
      expect(unexpected).toEqual([]);
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}
