import { sizedMp4Fixture } from '../uploadFixtures';
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function holdSecondLocalChunk(page: Page) {
  await page.evaluate(() => {
    const original = crypto.subtle.encrypt.bind(crypto.subtle);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const hooks = window as typeof window & { copyingFieldChunk?: boolean; releaseFieldCopy?: () => void };
    hooks.releaseFieldCopy = release;
    crypto.subtle.encrypt = async (algorithm, key, source) => {
      const iv = typeof algorithm === 'string' ? undefined : (algorithm as AesGcmParams).additionalData;
      if (iv && new TextDecoder().decode(iv).endsWith(':1')) {
        hooks.copyingFieldChunk = true;
        await hold;
      }
      return original(algorithm, key, source);
    };
  });
}

async function releaseCopy(page: Page) {
  await page.evaluate(() => (window as typeof window & { releaseFieldCopy?: () => void }).releaseFieldCopy?.());
}

async function localCopies(page: Page) {
  return page.evaluate(() => new Promise<number>((resolve, reject) => {
    const db = indexedDB.open('madar-field-media-v1');
    db.onerror = () => reject(db.error);
    db.onsuccess = () => {
      const count = db.result.transaction('chunks').objectStore('chunks').count();
      count.onsuccess = () => { db.result.close(); resolve(count.result); };
      count.onerror = () => { db.result.close(); reject(count.error); };
    };
  }));
}

function queue(page: Page) { return page.getByRole('region', { name: 'الرفع الميداني' }); }

for (const action of ['cancel', 'replace'] as const) {
  test(action + ' in another tab invalidates an older copy without leaving or overwriting encrypted chunks', async ({ browser }) => {
    const { page, close } = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
    const context = page.context();
    const second = await context.newPage();
    const name = 'held-' + action + '-' + crypto.randomUUID() + '.mp4';
    const size = 2 * 1024 * 1024 + 74;
    const latest = sizedMp4Fixture(size, 41);
    try {
      await Promise.all([page.goto('/media/field-uploads'), second.goto('/media/field-uploads')]);
      await expect(queue(page).getByRole('button', { name: 'إضافة ملفات' })).toBeEnabled();
      await expect(queue(second).getByRole('button', { name: 'إضافة ملفات' })).toBeEnabled();
      // Exercise the IndexedDB guard even on a browser with Web Locks support.
      for (const tab of [page, second]) {
        await tab.evaluate(() => Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined }));
      }
      await context.setOffline(true);
      await holdSecondLocalChunk(page);
      await queue(page).getByLabel('ملفات الرفع الميداني', { exact: true }).setInputFiles({
        name, mimeType: 'video/mp4', buffer: sizedMp4Fixture(size, 19),
      });
      await expect.poll(() => page.evaluate(() => (window as typeof window & { copyingFieldChunk?: boolean }).copyingFieldChunk)).toBe(true);
      expect(await localCopies(page)).toBe(1);
      // Listen to a local queue update even when testing a build without the copy-start notification.
      await page.evaluate(() => {
        const channel = new BroadcastChannel('madar-field-upload-v1');
        channel.postMessage('queue-change');
        channel.close();
      });
      const otherRow = queue(second).locator('li').filter({ hasText: name });
      await expect(otherRow).toBeVisible();
      if (action === 'cancel') {
        await otherRow.getByRole('button', { name: 'إلغاء', exact: true }).click();
        await second.getByRole('alertdialog').getByRole('button', { name: 'إلغاء الرفع', exact: true }).click();
        await expect(otherRow).toHaveCount(0);
        await releaseCopy(page);
        await expect(queue(page).getByRole('button', { name: 'إضافة ملفات' })).toBeEnabled();
        expect(await localCopies(page)).toBe(0);
      } else {
        await otherRow.getByLabel('إعادة اختيار الملف').setInputFiles({ name, mimeType: 'video/mp4', buffer: latest });
        await expect(otherRow.getByRole('button', { name: 'إيقاف مؤقت' })).toBeEnabled();
        await releaseCopy(page);
        await expect(queue(page).getByRole('button', { name: 'إضافة ملفات' })).toBeEnabled();
        expect(await localCopies(page)).toBe(2);
        await context.setOffline(false);
        await expect(otherRow.getByText('تم الرفع', { exact: false })).toBeVisible();
        const data = (await (await page.request.get('/api/v1/data')).json()).collections.media;
        const item = data.find((row: { d: { fileName: string } }) => row.d.fileName === name);
        expect(item).toBeTruthy();
        const bytes = await (await page.request.get(item.d.url)).body();
        expect(bytes.equals(latest)).toBeTruthy();
      }
    } finally {
      await releaseCopy(page).catch(() => {});
      await context.setOffline(false);
      await second.close();
      await close();
    }
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test('a sender whose local claim has expired cannot overwrite a confirmed upload in another tab', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  const context = page.context();
  const second = await context.newPage();
  const name = 'stale-completed-field-' + crypto.randomUUID() + '.mp4';
  const bytes = sizedMp4Fixture(2 * 1024 * 1024 + 92, 73);
  const firstPart = deferred<void>();
  const releasePart = deferred<void>();
  const serverCompleted = deferred<number>();
  const releaseCompletion = deferred<void>();
  const endpoint = /\/api\/v1\/media\/resumable(?:\/|$)/;
  try {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    });
    await page.goto('/media/field-uploads');
    await expect(queue(page).getByRole('button', { name: 'إضافة ملفات' })).toBeEnabled();
    await page.route(endpoint, async route => {
      if (route.request().method() !== 'PUT') return route.continue();
      firstPart.resolve();
      await releasePart.promise;
      // Emulate an older server that removed the temporary stage once the other request finished.
      await route.fulfill({ status: 404, json: { error: 'جلسة الرفع غير متاحة' } });
    });
    await second.route(endpoint, async route => {
      if (route.request().method() !== 'POST' || !route.request().url().endsWith('/complete')) return route.continue();
      const response = await route.fetch();
      serverCompleted.resolve(response.status());
      await releaseCompletion.promise;
      await route.fulfill({ response });
    });

    await queue(page).getByLabel('ملفات الرفع الميداني', { exact: true }).setInputFiles({ name, mimeType: 'video/mp4', buffer: bytes });
    await firstPart.promise;

    // Fast-forward the persisted lease to simulate a suspended tab without waiting for wall time.
    const expired = await page.evaluate(fileName => new Promise<boolean>((resolve, reject) => {
      const db = indexedDB.open('madar-field-media-v1');
      db.onerror = () => reject(db.error);
      db.onsuccess = () => {
        const tx = db.result.transaction('entries', 'readwrite');
        const request = tx.objectStore('entries').openCursor();
        let updated = false;
        tx.onerror = () => reject(tx.error);
        tx.oncomplete = () => { db.result.close(); resolve(updated); };
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          const row = cursor.value;
          if (row.name !== fileName) { cursor.continue(); return; }
          if (!row.sendLease) return;
          cursor.update({ ...row, sendLease: { ...row.sendLease, expiresAt: 0 } });
          updated = true;
        };
      };
    }), name);
    expect(expired).toBe(true);

    await second.goto('/media/field-uploads');
    expect(await serverCompleted.promise).toBe(200);
    const staleResponse = page.waitForResponse(response => response.request().method() === 'PUT'
      && endpoint.test(response.url()) && response.status() === 404);
    releasePart.resolve();
    await staleResponse;
    await expect(queue(page).locator('li').filter({ hasText: name }).getByText('محفوظ على الجهاز', { exact: false })).toBeVisible();
    releaseCompletion.resolve();

    for (const tab of [page, second]) {
      const row = queue(tab).locator('li').filter({ hasText: name });
      await expect(row.getByText('تم الرفع', { exact: false })).toBeVisible();
      await expect(row.getByText('يحتاج مراجعة', { exact: false })).toHaveCount(0);
    }
    const data = (await (await page.request.get('/api/v1/data')).json()).collections.media;
    const assets = data.filter((row: { d: { fileName: string } }) => row.d.fileName === name);
    expect(assets).toHaveLength(1);
    expect((await (await page.request.get(assets[0].d.url)).body()).equals(bytes)).toBe(true);
    expect(await localCopies(page)).toBe(0);
  } finally {
    releasePart.resolve();
    releaseCompletion.resolve();
    await second.close();
    await close();
  }
});
