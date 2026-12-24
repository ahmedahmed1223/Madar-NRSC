import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_VERSION } from '../../src/server/app';
import { BACKUP_REHEARSAL_VERSION } from '../../src/server/databaseRecovery';
import { CURRENT_VERSION, RELEASES } from '../../src/content/whatsNew';


function runNpm(args: string[], options: SpawnSyncOptionsWithStringEncoding) {
  const cli = process.env.npm_execpath || (process.platform === 'win32'
    ? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : undefined);
  if (cli) {
    return spawnSync(process.execPath, [cli, ...args], options);
  }
  return spawnSync('npm', args, options);
}

function assertVersionAt(location: string, actual: string, expected: string) {
  if (actual !== expected) {
    throw new Error(`[release version] ${location}: found "${actual}", expected "${expected}"`);
  }
}

function createReleaseFixture(root: string, readme: string) {
  const script = path.resolve('scripts/set-release-version.mjs');
  const scriptsDirectory = path.join(root, 'scripts');
  mkdirSync(scriptsDirectory);
  copyFileSync(script, path.join(scriptsDirectory, 'set-release-version.mjs'));

  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'fixture',
    version: '4.5.0',
    scripts: { 'release:version': 'node scripts/set-release-version.mjs' },
  }));
  writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({
    name: 'fixture',
    version: '4.5.0',
    packages: { '': { name: 'fixture', version: '4.5.0' } },
  }));

  const notesPath = path.join(root, 'src/content/whatsNew.ts');
  mkdirSync(path.dirname(notesPath), { recursive: true });
  writeFileSync(notesPath, "export const RELEASES = [{ version: '4.5.0' }, { version: '4.4.0' }];\n");
  writeFileSync(path.join(root, 'README.md'), readme);

  return ['package.json', 'package-lock.json', 'src/content/whatsNew.ts', 'README.md']
    .map(file => [file, readFileSync(path.join(root, file), 'utf8')] as const);
}


async function reserveReleasePort() {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('Could not reserve a port for the built server');
  return {
    port: address.port,
    release: () => new Promise<void>((resolve, reject) => probe.close(error => error ? reject(error) : resolve())),
  };
}

function launchBuiltServer(port: number, dataDir: string) {
  mkdirSync(dataDir, { recursive: true });
  const child = spawn(process.execPath, [path.resolve('dist-server/server.cjs')], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      DATABASE_ENGINE: 'sqlite',
      SEED_DEMO_DATA: 'false',
      ADMIN_PASSWORD: 'ReleaseSmokeFixture-2026!',
      BACKUP_INTERVAL_HOURS: '0',
      NOTIFY_DELIVERY_SECONDS: '0',
      STORAGE_SYNC_SECONDS: '0',
      WIRE_POLL_MINUTES: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let ready = false;
  let bindCollision = false;
  let closed = false;
  let spawnError: Error | undefined;
  function readLogs(stream: NodeJS.ReadableStream, direction: 'stdout' | 'stderr') {
    let pending = '';
    stream.on('data', chunk => {
      const text = String(chunk);
      if (direction === 'stdout') stdout = (stdout + text).slice(-4000);
      else stderr = (stderr + text).slice(-4000);
      pending += text;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) {
        try {
          const entry = JSON.parse(line);
          if (direction === 'stdout' && entry.msg === 'server listening' && entry.url === 'http://localhost:' + port) ready = true;
          if (direction === 'stderr' && entry.msg === 'failed to start server' && /\bEADDRINUSE\b/.test(String(entry.error))) bindCollision = true;
        } catch { /* non-JSON process output is diagnostic only */ }
      }
    });
  }
  readLogs(child.stdout!, 'stdout');
  readLogs(child.stderr!, 'stderr');
  child.once('error', error => { spawnError = error; });
  // 'close' follows 'exit' and guarantees both pipes have been drained.
  child.once('close', () => { closed = true; });

  const diagnostic = () => 'port=' + port + ' exit=' + child.exitCode + ' signal=' + child.signalCode +
    '\nstdout:\n' + stdout + '\nstderr:\n' + stderr;

  async function waitForStartup(): Promise<'ready' | 'collision'> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (spawnError) throw new Error('Could not spawn built server: ' + diagnostic(), { cause: spawnError });
      if (closed) {
        if (!ready && bindCollision && child.exitCode === 1) return 'collision';
        throw new Error('Built server exited during startup: ' + diagnostic());
      }
      if (ready) return 'ready';
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Built server did not report listening: ' + diagnostic());
  }

  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null || closed) return;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
    const forced = new Promise(resolve => {
      forceKillTimer = setTimeout(() => { child.kill('SIGKILL'); resolve(undefined); }, 5_000);
    });
    const result = await Promise.race([exited.then(() => 'exit'), forced.then(() => 'forced')]);
    if (forceKillTimer) clearTimeout(forceKillTimer);
    if (result === 'forced') await exited;
  }

  async function request(route: string) {
    try {
      return await fetch('http://127.0.0.1:' + port + route);
    } catch (error) {
      throw new Error('Built server request failed: ' + route + '\n' + diagnostic(), { cause: error });
    }
  }

  return { waitForStartup, stop, request, diagnostic };
}
describe('release version', () => {
  it('keeps package, lockfile, server and release notes in sync', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
    const readme = readFileSync('README.md', 'utf8');
    assertVersionAt('package-lock.json version', lock.version, pkg.version);
    assertVersionAt('package-lock.json packages[""] version', lock.packages[''].version, pkg.version);
    assertVersionAt('src/server/app.ts APP_VERSION', APP_VERSION, pkg.version);
    assertVersionAt('src/server/databaseRecovery.ts BACKUP_REHEARSAL_VERSION', BACKUP_REHEARSAL_VERSION, pkg.version);
    assertVersionAt('src/content/whatsNew.ts CURRENT_VERSION', CURRENT_VERSION, pkg.version);
    assertVersionAt('src/content/whatsNew.ts RELEASES[0].version', RELEASES[0].version, pkg.version);
    const latestReleaseLink = /\[ملاحظات الإصدار\s+(\d+\.\d+\.\d+)\]\(docs\/releases\/(\d+\.\d+\.\d+)\.md\)/.exec(readme);
    assertVersionAt('README.md latest release notes link label', latestReleaseLink?.[1] ?? 'missing', pkg.version);
    assertVersionAt('README.md latest release notes link target', latestReleaseLink?.[2] ?? 'missing', pkg.version);
    const currentNotes = `docs/releases/${pkg.version}.md`;
    expect(readFileSync('CHANGELOG.md', 'utf8')).toContain(`](${currentNotes})`);
    expect(readFileSync(currentNotes, 'utf8').split(/\r?\n/)[0]).toContain(RELEASES[0].title);
    expect(pkg.scripts['release:version']).toBe('node scripts/set-release-version.mjs');
    const latest = RELEASES[0];
    const items = latest.sections ? latest.sections.flatMap(section => section.items) : latest.items;
    expect(items.length).toBeGreaterThan(0);
    expect(new Set(RELEASES.map(release => release.version)).size).toBe(RELEASES.length);
  });

  it('keeps the built browser, health endpoint, and built release notes in sync', async () => {
    const build = runNpm(['run', 'build'], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, NODE_ENV: 'production' } });
    expect(build.status, `${build.stdout}\n${build.stderr}`).toBe(0);

    const dist = path.resolve('dist');
    const html = readFileSync(path.join(dist, 'index.html'), 'utf8');
    const packageVersion = JSON.parse(readFileSync('package.json', 'utf8')).version as string;
    const htmlVersion = /<meta name="application-version" content="([^"]+)"/.exec(html)?.[1] ?? 'missing';
    assertVersionAt('dist/index.html application-version metadata', htmlVersion, packageVersion);

    const appBundleName = readdirSync(path.join(dist, 'assets')).find(name => /^App-.+\.js$/.test(name));
    const appBundleLocation = `dist/assets/${appBundleName ?? 'App-*.js'}`;
    const appBundle = appBundleName
      ? readFileSync(path.join(dist, 'assets', appBundleName), 'utf8')
      : '';
    const browserVersion = /الإصدار: v`,\s*`([^`]+)`/.exec(appBundle)?.[1] ?? 'missing';
    assertVersionAt(`${appBundleLocation} sidebar version`, browserVersion, packageVersion);

    const releaseTitle = RELEASES[0].title;
    // Verify the actual lazy chunk referenced by the app, never an orphan from a previous build.
    const notesFile = /WhatsNewView-[\w-]+\.js/.exec(appBundle)?.[0];
    expect(notesFile).toBeDefined();
    const notesLocation = path.join(dist, 'assets', notesFile!);
    const notesBundle = readFileSync(notesLocation, 'utf8');
    const marker = `title:\`${releaseTitle}\``;
    expect(appBundle.includes(marker)).toBe(false);
    const titleIndex = notesBundle.indexOf(marker);
    const releasePrefix = titleIndex >= 0 ? notesBundle.slice(Math.max(0, titleIndex - 180), titleIndex) : '';
    const builtNotesVersion = /version:`([^`]+)`,date:`[^`]*`,/.exec(releasePrefix)?.[1] ?? 'missing';

    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'release-version-smoke-'));
    let builtServer: ReturnType<typeof launchBuiltServer> | undefined;
    try {
      expect(readdirSync(dist)).not.toContain('server.cjs');
      expect(readdirSync(dist)).not.toContain('server.cjs.map');

      // Hold a port while the real built server starts. Express 5 passes
      // EADDRINUSE to the listen callback; it must never be reported as ready.
      const occupied = await reserveReleasePort();
      try {
        const rejected = launchBuiltServer(occupied.port, path.join(dataDir, 'occupied'));
        try {
          expect(await rejected.waitForStartup(), rejected.diagnostic()).toBe('collision');
        } finally {
          await rejected.stop();
        }
      } finally {
        await occupied.release();
      }

      // Another parallel fixture could win the small reservation-to-spawn gap.
      // Reallocate only on a confirmed pre-listening bind failure, never on an
      // HTTP failure after this child's own ready event.
      for (let attempt = 0; attempt < 3; attempt++) {
        const reservation = await reserveReleasePort();
        await reservation.release();
        builtServer = launchBuiltServer(reservation.port, path.join(dataDir, 'attempt-' + attempt));
        if (await builtServer.waitForStartup() === 'ready') break;
        const collision = builtServer.diagnostic();
        await builtServer.stop();
        builtServer = undefined;
        if (attempt === 2) throw new Error('Built server could not bind after three attempts: ' + collision);
      }
      if (!builtServer) throw new Error('Built server did not start');

      const healthResponse = await builtServer.request('/api/health');
      expect(healthResponse.ok, '/api/health').toBe(true);
      const healthPayload = await healthResponse.json() as { status?: string; version?: string };
      for (const asset of ['/server.cjs', '/server.cjs.map', '/assets/example.js.map']) {
        expect((await builtServer.request(asset)).status, asset).toBe(404);
      }
      for (const route of ['/news', '/offline-air.html']) {
        const response = await builtServer.request(route);
        expect(response.ok, route).toBe(true);
        expect(response.headers.get('content-type')).toContain('text/html');
      }

      expect(healthPayload.status, '/api/health returned an unexpected status payload').toBe('ok');
      const healthVersion = healthPayload.version ?? 'missing';
      assertVersionAt('dist/index.html application-version vs /api/health', htmlVersion, healthVersion);
      assertVersionAt(`${appBundleLocation} sidebar version vs /api/health`, browserVersion, healthVersion);
      assertVersionAt(`${notesLocation} «ما الجديد» latest release vs /api/health`, builtNotesVersion, healthVersion);
      assertVersionAt('src/content/whatsNew.ts CURRENT_VERSION vs /api/health', CURRENT_VERSION, healthVersion);
    } finally {
      await builtServer?.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('reports the exact location and values when a version differs', () => {
    expect(() => assertVersionAt('package-lock.json version', '4.4.9', '4.5.0')).toThrow(
      '[release version] package-lock.json version: found "4.4.9", expected "4.5.0"',
    );
  });

  it('updates package metadata, lockfile metadata and the current release note with one command', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'release-version-'));
    const script = path.resolve('scripts/set-release-version.mjs');
    try {
      writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({
        name: 'fixture', version: '4.5.0', packages: { '': { name: 'fixture', version: '4.5.0' } },
      }));
      writeFileSync(path.join(root, 'README.md'), '[ملاحظات الإصدار 4.5.0](docs/releases/4.5.0.md) و[4.4.1](docs/releases/4.4.1.md)\n');
      const notesPath = path.join(root, 'src/content/whatsNew.ts');
      const notesDirectory = path.dirname(notesPath);
      mkdirSync(notesDirectory, { recursive: true });
      writeFileSync(notesPath, "export const RELEASES = [{ version: '4.5.0' }, { version: '4.4.0' }];\n");
      const scriptsDirectory = path.join(root, 'scripts');
      mkdirSync(scriptsDirectory);
      copyFileSync(script, path.join(scriptsDirectory, 'set-release-version.mjs'));
      const fixturePackage = {
        name: 'fixture',
        version: '4.5.0',
        scripts: { 'release:version': 'node scripts/set-release-version.mjs' },
      };
      writeFileSync(path.join(root, 'package.json'), JSON.stringify(fixturePackage));

      const result = runNpm(['run', 'release:version', '--', '4.6.0'], {
        cwd: root,
        encoding: 'utf8',
      });

      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version).toBe('4.6.0');
      const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
      expect(lock.version).toBe('4.6.0');
      expect(lock.packages[''].version).toBe('4.6.0');
      expect(readFileSync(notesPath, 'utf8')).toContain("version: '4.6.0'");
      expect(readFileSync(notesPath, 'utf8')).toContain("version: '4.4.0'");
      expect(readFileSync(path.join(root, 'README.md'), 'utf8')).toContain('[ملاحظات الإصدار 4.6.0](docs/releases/4.6.0.md)');
      expect(readFileSync(path.join(root, 'README.md'), 'utf8')).toContain('[4.4.1](docs/releases/4.4.1.md)');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects an invalid version without changing release files', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'release-version-invalid-'));
    try {
      const originalFiles = createReleaseFixture(
        root,
        '[ملاحظات الإصدار 4.5.0](docs/releases/4.5.0.md)\n',
      );

      const result = runNpm(['run', 'release:version', '--', 'not-a-version'], {
        cwd: root,
        encoding: 'utf8',
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Usage: npm run release:version -- <major.minor.patch>');
      expect(
        originalFiles.map(([file]) => [file, readFileSync(path.join(root, file), 'utf8')]),
      ).toEqual(originalFiles);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports a missing README release link without changing release files', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'release-version-missing-link-'));
    try {
      const originalFiles = createReleaseFixture(root, 'No release notes link yet.\n');

      const result = runNpm(['run', 'release:version', '--', '4.6.0'], {
        cwd: root,
        encoding: 'utf8',
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        '[release version] README.md is missing the latest release notes link',
      );
      expect(
        originalFiles.map(([file]) => [file, readFileSync(path.join(root, file), 'utf8')]),
      ).toEqual(originalFiles);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
