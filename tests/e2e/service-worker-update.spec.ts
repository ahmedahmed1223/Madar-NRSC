import { browserBuildDir } from './buildDir';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';

test('replaces a saved app release with the complete current build', async ({ page }) => {
  await page.goto('/icon.svg');

  const seeded = await page.evaluate(async () => {
    const oldCacheName = `madar-app-${'0'.repeat(24)}`;
    const obsoleteCacheName = `madar-app-${'1'.repeat(24)}`;
    await caches.open(obsoleteCacheName);
    const oldFiles = ['/assets/previous-release.11111111.js', '/assets/previous-release.22222222.css'];
    const oldBodies = [
      'window.previousReleaseLoaded = true;',
      'body { --previous-release-style: loaded; }',
    ];
    const oldCache = await caches.open(oldCacheName);
    for (const [index, path] of oldFiles.entries()) {
      await oldCache.put(path, new Response(oldBodies[index]));
    }

    const control = await caches.open('madar-control-app');
    await control.put('/active-app', new Response(oldCacheName));
    await control.put('/previous-app', new Response(obsoleteCacheName));
    return { oldCacheName, oldFiles, oldBodies };
  });

  await page.route('**/previous-release-tab', route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html><head>
      <link rel="stylesheet" href="${seeded.oldFiles[1]}">
      <script src="${seeded.oldFiles[0]}"></script>
    </head><body>Previous release tab</body></html>`,
  }));
  await page.route('**/assets/previous-release.*', route => {
    const path = new URL(route.request().url()).pathname;
    const body = seeded.oldBodies[seeded.oldFiles.indexOf(path)];
    return route.fulfill({
      status: body ? 200 : 404,
      contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript',
      body: body || '',
    });
  });
  await page.goto('/previous-release-tab');

  await expect.poll(() => page.evaluate(() => ({
    scriptLoaded: (window as Window & { previousReleaseLoaded?: boolean }).previousReleaseLoaded === true,
    styleLoaded: getComputedStyle(document.body).getPropertyValue('--previous-release-style').trim() === 'loaded',
  }))).toEqual({ scriptLoaded: true, styleLoaded: true });
  await page.unroute('**/assets/previous-release.*');
  await page.unroute('**/previous-release-tab');

  const result = await page.evaluate(async ({ oldCacheName, oldFiles, oldBodies }) => {
    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>(resolve => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }));
    }

    const manifestResponse = await fetch('/app-assets.json', { cache: 'no-store' });
    if (!manifestResponse.ok) throw new Error(`Could not load the built app manifest: ${manifestResponse.status}`);
    const manifest = await manifestResponse.json();
    const expectedCacheName = `madar-app-${manifest.version}`;
    registration.active?.postMessage({ type: 'precache-app' });

    const deadline = performance.now() + 25_000;
    let activeCacheName = '';
    let completionMarker = '';
    while (performance.now() < deadline) {
      const control = await caches.open('madar-control-app');
      const activeResponse = await control.match('/active-app');
      activeCacheName = activeResponse ? await activeResponse.text() : '';
      const currentCache = await caches.open(expectedCacheName);
      const marker = await currentCache.match('/app-complete');
      completionMarker = marker ? await marker.text() : '';
      if (activeCacheName === expectedCacheName && completionMarker === manifest.version) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    const previousReleaseResponses = await Promise.all(oldFiles.map(async (path, index) => {
      const response = await fetch(path, { cache: 'no-store' });
      return {
        path,
        status: response.status,
        body: await response.text(),
      };
    }));
    const currentCache = await caches.open(expectedCacheName);
    const missingFiles: string[] = [];
    for (const path of manifest.assets) {
      if (!await currentCache.match(path)) missingFiles.push(path);
    }

    const retainedPreviousCaches = (await caches.keys()).filter(name => name.startsWith('madar-app-') && name !== expectedCacheName);
    const copiedOldFiles = [];
    for (const oldFile of oldFiles) if (await currentCache.match(oldFile)) copiedOldFiles.push(oldFile);

    return {
      version: manifest.version,
      expectedCacheName,
      activeCacheName,
      completionMarker,
      missingFiles,
      previousReleaseResponses,
      retainedPreviousCaches,
      copiedOldFiles,
    };
  }, seeded);

  expect(result.activeCacheName, `Expected the new build cache to become active; active cache was ${result.activeCacheName || '(none)'}`).toBe(result.expectedCacheName);
  expect(result.completionMarker, `The new build cache was not marked complete for ${result.version}`).toBe(result.version);
  expect(result.missingFiles, `New build files missing from ${result.expectedCacheName}: ${result.missingFiles.join(', ')}`).toEqual([]);
  expect(result.previousReleaseResponses, 'The open previous-release tab must still be able to fetch its hashed files').toEqual(
    seeded.oldFiles.map((path, index) => ({
      path,
      status: 200,
      body: seeded.oldBodies[index],
    })),
  );
  expect(result.copiedOldFiles, 'The active build should contain only its own assets').toEqual([]);
  expect(result.retainedPreviousCaches, 'Only the immediately previous release may remain cached').toEqual([seeded.oldCacheName]);
});

test('refreshes the release when an open app visits another page after a build changes', async ({ page }) => {
  const manifestPath = path.join(browserBuildDir, 'app-assets.json');
  const newManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { version: string; assets: string[] };
  const oldVersion = '0'.repeat(24);
  const oldCacheName = `madar-app-${oldVersion}`;
  expect(newManifest.version).not.toBe(oldVersion);

  // This tab was opened by the previous release. Seed its completed cache in this browser
  // instead of changing the build files shared by the other isolated browser specs.
  await page.route('**/saved-release-preview', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><title>Previous release</title><p>Previous release</p>',
  }));
  await page.goto('/saved-release-preview');
  await page.evaluate(async ({ name, version }) => {
    const oldCache = await caches.open(name);
    await oldCache.put('/app-complete', new Response(version));
    const control = await caches.open('madar-control-app');
    await control.put('/active-app', new Response(name));
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
  }, { name: oldCacheName, version: oldVersion });
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await page.unroute('**/saved-release-preview');

  await page.goto('/login');

  const result = await page.evaluate(async ({ expectedVersion, expectedAssets, oldCacheName }) => {
    const expectedCacheName = `madar-app-${expectedVersion}`;
    const deadline = performance.now() + 25_000;
    let activeCacheName = '';
    let completionMarker = '';
    while (performance.now() < deadline) {
      const control = await caches.open('madar-control-app');
      const activeResponse = await control.match('/active-app');
      activeCacheName = activeResponse ? await activeResponse.text() : '';
      const currentCache = await caches.open(expectedCacheName);
      const marker = await currentCache.match('/app-complete');
      completionMarker = marker ? await marker.text() : '';
      if (activeCacheName === expectedCacheName && completionMarker === expectedVersion) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    const currentCache = await caches.open(expectedCacheName);
    const missingFiles: string[] = [];
    for (const asset of expectedAssets) {
      if (!await currentCache.match(asset)) missingFiles.push(asset);
    }

    return {
      expectedCacheName,
      activeCacheName,
      completionMarker,
      missingFiles,
      oldCacheStillExists: (await caches.keys()).includes(oldCacheName),
    };
  }, {
    expectedVersion: newManifest.version,
    expectedAssets: newManifest.assets,
    oldCacheName,
  });

  expect(result.activeCacheName, 'The open app did not activate the new release after navigation').toBe(result.expectedCacheName);
  expect(result.completionMarker).toBe(newManifest.version);
  expect(result.missingFiles, `New release files missing: ${result.missingFiles.join(', ')}`).toEqual([]);
  expect(result.oldCacheStillExists, 'An already-open previous release keeps its own cache').toBe(true);
});


test('borrows shared immutable chunks from a verified completed build without another asset request', async ({ page }) => {
  const manifest = JSON.parse(await readFile(path.join(browserBuildDir, 'app-assets.json'), 'utf8')) as { version: string; assets: string[] };
  // Actual production-generated hashed asset names and bytes, not fake content under a hash.
  const shared = ['.js', '.css', '.woff2'].map(ext => manifest.assets.find(url => url.endsWith(ext))!);
  expect(shared.every(Boolean)).toBe(true);
  const fresh = manifest.assets.find(url => !shared.includes(url))!;
  const oldOnly = '/assets/Previous-Abc12345.js';
  const donorAssets = [...shared, oldOnly].sort();
  const oldVersion = createHash('sha256').update(donorAssets.join('\n')).digest('hex').slice(0, 24);
  const donorName = `madar-app-${oldVersion}`;
  await page.goto('/icon.svg');
  await page.evaluate(async ({ shared, oldOnly, oldVersion, donorName }) => {
    const donor = await caches.open(donorName);
    for (const url of shared) {
      // Populate CacheStorage but avoid warming the separate HTTP cache.
      const response = await fetch(url, { cache: 'no-store', credentials: 'omit' });
      if (!response.ok) throw new Error(`Unable to seed asset ${url}`);
      await donor.put(url, response);
    }
    await donor.put(oldOnly, new Response('previous build only'));
    await donor.put('/index.html', new Response('previous shell'));
    await donor.put('/theme-init.js', new Response('previous theme'));
    await donor.put('/app-complete', new Response(oldVersion));
    await (await caches.open('madar-control-app')).put('/active-app', new Response(donorName));
  }, { shared, oldOnly, oldVersion, donorName });

  const requests: string[] = [];
  page.context().on('request', request => {
    if (request.serviceWorker()) requests.push(new URL(request.url()).pathname);
  });
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    registration.active?.postMessage({ type: 'precache-app' });
  });
  const targetName = `madar-app-${manifest.version}`;
  await expect.poll(() => page.evaluate(async () => {
    const control = await caches.open('madar-control-app');
    return (await control.match('/active-app'))?.text();
  }), { timeout: 25_000 }).toBe(targetName);

  const copied = await page.evaluate(async ({ targetName, donorName, shared, oldOnly, assets }) => {
    const target = await caches.open(targetName), donor = await caches.open(donorName);
    const digest = async (response: Response) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await response.arrayBuffer()))).join(',');
    return {
      bodyParity: await Promise.all(shared.map(async url => (await digest((await target.match(url))!)) === (await digest((await donor.match(url))!)))),
      missing: (await Promise.all(assets.map(async url => await target.match(url) ? null : url))).filter(Boolean),
      oldOnly: !!await target.match(oldOnly),
      freshShell: (await (await target.match('/index.html'))?.text())?.includes('application-version'),
      freshTheme: (await (await target.match('/theme-init.js'))?.text()) !== 'previous theme',
    };
  }, { targetName, donorName, shared, oldOnly, assets: manifest.assets });
  expect(copied).toEqual({ bodyParity: [true, true, true], missing: [], oldOnly: false, freshShell: true, freshTheme: true });
  expect(requests).toContain(fresh); // The browser observed real SW-created network requests.
  expect(requests).toContain('/index.html');
  expect(requests).toContain('/theme-init.js');
  expect(requests.filter(url => shared.includes(url))).toEqual([]);
});
