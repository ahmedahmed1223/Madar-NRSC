import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { parseLocalOptions, pathsOverlap, resolvePlayerPaths } from '../../scripts/graphics-lab/launch-local.mjs';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

it('requires an explicit operating mode and does not expose a host or broadcast option', () => {
  const flags = ['--cache', '/cache', '--ograf', '/installed', '--port', '4281'];
  expect(() => parseLocalOptions(flags)).toThrow(/source/);
  expect(parseLocalOptions([...flags, '--cached-only'])).toMatchObject({ cache: '/cache', ograf: '/installed', port: 4281, cachedOnly: true });
  expect(() => parseLocalOptions([...flags, '--source', '/source', '--cached-only'])).toThrow(/source/);
  expect(() => parseLocalOptions([...flags, '--cached-only', '--host', '0.0.0.0'])).toThrow(/Unknown option/);
  expect(() => parseLocalOptions([...flags.slice(0, 4), '--port', '00080', '--cached-only'])).toThrow(/port/);
});

it('detects Windows case variations and nested directories but not sibling prefix matches', () => {
  expect(pathsOverlap('C:\\Madar QA\\Cache', 'c:\\madar qa\\cache\\source', win32)).toBe(true);
  expect(pathsOverlap('C:\\Madar QA\\Cache', 'c:\\madar qa\\Cache Old', win32)).toBe(false);
  expect(pathsOverlap('C:\\Madar QA\\Cache', 'D:\\Madar QA\\Cache', win32)).toBe(false);
});

it('supports missing source on restart, without letting cache overlap the upcoming source', async () => {
  // Windows can expose TEMP as an 8.3 alias; the player always returns canonical paths.
  const root = await mkdtemp(join(await realpath(tmpdir()), 'Madar Graphics launcher - '));
  roots.push(root);
  const ograf = join(root, 'OGraf installed');
  await mkdir(ograf);
  const cache = join(root, 'Cached versions');
  const source = join(root, 'Source unplugged');
  await expect(resolvePlayerPaths({ cache, ograf, source, cachedOnly: false, port: 4278 })).resolves.toMatchObject({ cache, ograf, source });
  await expect(resolvePlayerPaths({ cache, ograf, source: join(cache, 'Source'), cachedOnly: false, port: 4278 })).rejects.toThrow(/separate/);
  await expect(resolvePlayerPaths({ cache, ograf, source: null, cachedOnly: true, port: 4278 })).resolves.toMatchObject({ cache, ograf, source: null });
});

it('launches the built-in templates directly without a vendor directory', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'Madar builtins - '));
  roots.push(root);
  const cache = join(root, 'cache');
  expect(parseLocalOptions(['--cache', cache, '--cached-only'])).toMatchObject({ cache, ograf: null });
  await expect(resolvePlayerPaths({ cache, ograf: null, source: null, cachedOnly: true, port: 4278 })).resolves.toMatchObject({ cache, source: null, ograf: null });
});
