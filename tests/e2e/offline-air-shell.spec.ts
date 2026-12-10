import { browserBuildDir } from './buildDir';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { offlineWorkspacePreferenceKey } from '../../src/services/offlineWorkspacePreference';
const axeSource = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
test('prepared shell opens offline and restores durable local operation after reload', async ({ browser }) => {
  const manifestPath = path.join(browserBuildDir, 'offline-air-assets.json');
  expect(fs.existsSync(manifestPath), `Missing generated offline-air manifest: ${manifestPath}`).toBe(true);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { version: string; assets: string[] };
  expect(manifest.version, 'Generated offline-air manifest has an invalid version').toMatch(/^[a-f0-9]{24}$/);
  expect(manifest.assets, 'Generated offline-air manifest must include its HTML shell').toContain('/offline-air.html');
  expect(new Set(manifest.assets).size, 'Generated offline-air manifest contains duplicate files').toBe(manifest.assets.length);

  const shellPath = path.join(browserBuildDir, 'offline-air.html');
  expect(fs.existsSync(shellPath), `Missing generated offline-air shell: ${shellPath}`).toBe(true);
  const shellHtml = fs.readFileSync(shellPath, 'utf8');
  const htmlAssets = [...shellHtml.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
  for (const asset of htmlAssets) {
    expect(manifest.assets, `Generated offline-air manifest is missing shell dependency ${asset}`).toContain(asset);
  }
  for (const asset of manifest.assets) {
    const builtFile = path.resolve(browserBuildDir, `.${asset}`);
    expect(fs.existsSync(builtFile), `Missing generated offline-air file ${asset} (${builtFile})`).toBe(true);
  }

  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { bypassCSP: true });
  try {
    for (const asset of manifest.assets) {
      const response = await page.request.get(asset);
      expect(response.ok(), `Generated offline-air file cannot be opened: ${asset} (HTTP ${response.status()})`).toBe(true);
    }
    const data = await (await page.request.get('/api/v1/data')).json();
    const id = data.collections.bulletins[0].id;
    const packet = (await (await page.request.get(`/api/v1/air-offline/packet/${id}`)).json()).packet;
    packet.show.segments.push({ ...packet.show.segments[0], id: 'reading-recovery-test', title: 'فقرة اختبار استعادة القراءة' });
    const onAirBefore = data.collections.onAir;
    const unaffectedPacketId = 'offline-shell-test-unaffected-packet';
    const shell = await page.evaluate(async ({ packet, unaffectedPacketId }) => {
      const store = await import('/offline-store-test.js' as string);
      const shell = await store.ensureOfflineShell();
      await store.savePacket({ ...packet, shellVersion: shell.version }, 'device-secret');
      // This other-account synthetic record is only a selector/idle-state control.
      await store.savePacket({ ...packet, packetId: unaffectedPacketId, userId: 'offline-shell-test-other-user', shellVersion: shell.version }, 'device-secret');
      return shell;
    }, { packet, unaffectedPacketId });
    expect(shell.version).toMatch(/^[a-f0-9]{24}$/);
    expect(shell.version, 'The service worker prepared a different offline-air build').toBe(manifest.version);
    const offlineAssetFailures: string[] = [];
    const offlineAssets = new Set(manifest.assets);
    page.on('requestfailed', request => {
      const url = new URL(request.url());
      if (offlineAssets.has(url.pathname)) offlineAssetFailures.push(url.pathname);
    });
    await page.evaluate(async () => {
      const worker = await navigator.serviceWorker.ready;
      worker.active?.postMessage({ type: 'precache-app' });
    });
    await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/active-app', { cacheName: 'madar-control-app' })))).toBe(true);
    // This test uses the offline start screen to open the air player.
    await page.evaluate(key => localStorage.setItem(key, 'true'), offlineWorkspacePreferenceKey);
    await page.context().setOffline(true);
    await page.goto('/');
    await expect(page.getByRole('status')).toContainText('غير متصل');
    const themeBootstrap = await page.evaluate(async () => (await fetch('/theme-init.js')).ok);
    expect(themeBootstrap).toBe(true);
    const offlineLink = page.getByRole('link', { name: 'فتح وضع الهواء دون اتصال', exact: true });
    await expect(offlineLink).toBeVisible();
    const [offlineNavigation] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/offline-air.html'),
      offlineLink.click(),
    ]);
    expect(offlineNavigation?.fromServiceWorker(), 'Offline-air shell navigation was not served by the service worker').toBe(true);
    await expect(page.getByLabel('كلمة فتح النسخة', { exact: true })).toBeVisible();
    expect(offlineAssetFailures, `Offline-air files failed to open: ${offlineAssetFailures.join(', ')}`).toEqual([]);
    const unlock = async () => {
      await page.getByLabel('النسخة المحفوظة', { exact: true }).selectOption(packet.packetId);
      await page.getByLabel('كلمة فتح النسخة', { exact: true }).fill('device-secret');
      await page.getByRole('button', { name: 'فتح النسخة', exact: true }).click();
    };
    await unlock();
    await expect(page.getByRole('heading', { name: packet.show.title, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'تشغيل محلي', exact: true }).click();
    await expect(page.locator('footer output')).toContainText('قيد البث المحلي');
    await expect(page.locator('footer output')).toHaveAttribute('data-status', 'RUNNING');
    await page.getByRole('button', { name: 'إيقاف مؤقت', exact: true }).click();
    await expect(page.locator('footer output')).toContainText('متوقف مؤقتًا');
    await expect(page.locator('footer output')).toHaveAttribute('data-status', 'PAUSED');
    await page.reload();
    await unlock();
    await expect(page.locator('footer output')).toContainText('متوقف مؤقتًا');
    for (let index = 0; index < packet.show.segments.length; index++) {
      await page.getByLabel('الفقرة المعروضة', { exact: true }).selectOption(String(index));
      await expect(page.getByRole('heading', { level: 2, name: packet.show.segments[index].title, exact: true })).toBeVisible();
    }
    await page.reload();
    await unlock();
    await expect(page.getByLabel('الفقرة المعروضة', { exact: true })).toHaveValue(String(packet.show.segments.length - 1));
    await page.getByRole('article', { name: 'نص الحلقة المحلي' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByLabel('الفقرة المعروضة', { exact: true })).toHaveValue(String(packet.show.segments.length - 2));
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByLabel('الفقرة المعروضة', { exact: true })).toHaveValue(String(packet.show.segments.length - 1));
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'تصدير النسخة المشفرة', exact: true }).click();
    expect((await download).suggestedFilename()).toBe(`offline-air-${packet.packetId}.json`);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.addScriptTag({ content: axeSource });
      expect(await page.evaluate(async () => (await (window as any).axe.run('main', { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map((v: any) => v.id))).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `test-results/offline-air-${width}.png` });
    }
    await page.getByRole('button', { name: 'قفل النسخة' }).click();
    await page.evaluate(() => {
      const original = crypto.subtle.deriveKey.bind(crypto.subtle);
      crypto.subtle.deriveKey = async (...args: Parameters<typeof original>) => {
        (window as any).derivationStarted = true;
        await new Promise<void>(resolve => { (window as any).releaseDerivation = resolve; });
        return original(...args);
      };
    });
    await unlock();
    await expect.poll(() => page.evaluate(() => !!(window as any).derivationStarted)).toBe(true);
    const savedPackets = page.getByLabel('النسخة المحفوظة', { exact: true });
    const openPacket = page.getByRole('button', { name: 'فتح النسخة', exact: true });
    await page.evaluate(userId => {
      const channel = new BroadcastChannel('madar-offline-air');
      channel.postMessage({ type: 'logout', userId });
      channel.close();
    }, packet.userId);
    await expect(savedPackets.locator('option')).toHaveCount(2); // placeholder + unaffected packet
    await expect(savedPackets.locator(`option[value="${packet.packetId}"]`)).toHaveCount(0);
    await expect(savedPackets).toHaveValue('');
    await expect(page.getByLabel('كلمة فتح النسخة', { exact: true })).toHaveValue('');
    await expect(openPacket).toBeDisabled();

    await page.evaluate(() => (window as any).releaseDerivation());
    await savedPackets.selectOption(unaffectedPacketId);
    // The new selection can only enable submit after the cancelled unlock settles.
    await expect(openPacket).toBeEnabled();
    await expect(page.getByRole('heading', { name: packet.show.title, exact: true })).not.toBeVisible();
    await page.context().setOffline(false);
    const after = await (await page.request.get('/api/v1/data')).json();
    expect(after.collections.onAir).toEqual(onAirBefore);
  } finally { await page.context().setOffline(false); await page.goto('/'); await close(); }
});
