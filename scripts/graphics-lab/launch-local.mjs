import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importMadarZip } from './import-madar-zip.mjs';
import { startGraphicsLab } from './server.mjs';

const usage = 'Usage: launch-local.mjs (--source <directory> | --package <Madar ZIP> | --cached-only) --cache <directory> [--ograf <directory>] [--port 4278]';

export function parseLocalOptions(args) {
  const options = new Map();
  for (let index = 0; index < args.length; index += 1) {
    const name = args[index];
    if (!['--source', '--package', '--cached-only', '--cache', '--ograf', '--port'].includes(name)) throw new Error('Unknown option: ' + name);
    if (options.has(name)) throw new Error('Repeated option: ' + name);
    if (name === '--cached-only') {
      options.set(name, true);
      continue;
    }
    const value = args[++index];
    if (!value || value.startsWith('--')) throw new Error('Missing value: ' + name);
    options.set(name, value);
  }
  const cachedOnly = options.has('--cached-only');
  if (['--source', '--package', '--cached-only'].filter(option => options.has(option)).length !== 1) {
    throw new Error('Choose exactly one mode: --source, --package or --cached-only');
  }
  if (!options.has('--cache')) throw new Error('--cache path is required');
  const rawPort = options.get('--port') ?? '4278';
  const port = Number(rawPort);
  if (!/^[1-9]\d{0,4}$/.test(rawPort) || port > 65535) throw new Error('Invalid --port');
  return { cachedOnly, source: options.get('--source') ?? null, archive: options.get('--package') ?? null, cache: options.get('--cache'), ograf: options.get('--ograf') ?? null, port };
}

export function pathsOverlap(a, b, paths = path) {
  function contains(parent, child) {
    const part = paths.relative(parent, child);
    return part === '' || (part !== '..' && !part.startsWith('..' + paths.sep) && !paths.isAbsolute(part));
  }
  return contains(a, b) || contains(b, a);
}

async function canonicalPath(input) {
  if (!path.isAbsolute(input)) throw new Error('Use an absolute directory path: ' + input);
  const absolute = path.resolve(input);
  async function visit(item) {
    try {
      const resolved = await realpath(item);
      if (!(await stat(resolved)).isDirectory()) throw new Error('Expected a directory: ' + resolved);
      return resolved;
    } catch (error) {
      if (error.code !== 'ENOENT' || path.dirname(item) === item) throw error;
      return path.join(await visit(path.dirname(item)), path.basename(item));
    }
  }
  return visit(absolute);
}

export async function resolvePlayerPaths(config) {
  const [cache, ograf, source] = await Promise.all([
    canonicalPath(config.cache),
    config.ograf ? canonicalPath(config.ograf) : null,
    config.source === null ? null : canonicalPath(config.source),
  ]);
  if ((ograf && pathsOverlap(cache, ograf)) || (source && (pathsOverlap(source, cache) || (ograf && pathsOverlap(source, ograf))))) {
    throw new Error('Use separate source, cache and installed OGraf directories, not nested or linked copies.');
  }
  if (process.platform === 'win32' && [cache, ograf].some(item => item?.startsWith('\\\\'))) {
    throw new Error('Keep the cache and installed OGraf directory on a local drive.');
  }
  return { ...config, cache, ograf, source };
}

async function main(args) {
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) { console.log(usage); return; }
  const config = await resolvePlayerPaths(parseLocalOptions(args));
  if (config.archive) {
    if (!path.isAbsolute(config.archive)) throw new Error('Use an absolute path to the Madar ZIP');
    const { revision } = await importMadarZip(config.archive, config.cache);
    console.log('Imported local Madar package revision ' + revision);
  }
  const close = await startGraphicsLab(config);
  console.log('Local preview only. Press Ctrl+C in this window to stop.');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    console.log('Stopping local preview; keeping cached revisions.');
    close();
  });
}

if (process.argv[1] && path.relative(fileURLToPath(import.meta.url), process.argv[1]) === '') {
  await main(process.argv.slice(2)).catch(error => {
    console.error(error.code === 'EADDRINUSE' ? 'That local port is in use. Close the previous preview or pass a different --port.' : error.message);
    console.error(usage);
    process.exitCode = 1;
  });
}
