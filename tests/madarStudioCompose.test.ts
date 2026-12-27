import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { loadConfig } from '../src/server/config';

const file = 'compose.madar-studio.yml';
const read = (path: string) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');

// Raw Coolify needs an independent file. Do not let its sandbox drift from
// the reviewed standalone pair, even on development machines without Compose.
it('keeps the isolated consumers identical and does not inherit the Madar environment', () => {
  const compose = read(file);
  const services = compose.split('\nnetworks:')[0];
  const workers = (text: string) => text.slice(text.indexOf('\n  broker:')).trimEnd();
  expect(workers(services)).toBe(workers(read('compose.ograf-worker.yml').split('\nvolumes:')[0]));
  const studio = services.slice(services.indexOf('\n  editor:'));
  expect(studio).not.toMatch(/\b(?:environment|env_file|secrets|ports|privileged):|\/run\/madar|\/data\b|\/backups\b/);
  const editor = studio.split('\n  broker:')[0];
  expect(editor).toContain('networks: [proxy]');
  expect(editor).not.toMatch(/\b(?:volumes|depends_on):/);
  const origin = compose.match(/^      APP_URL: (.+)$/m)?.[1];
  expect(origin).toMatch(/^"https:\/\/\$\{MADAR_HOST:\?/);
  expect(editor).toContain('MADAR_ORIGIN: ' + origin);
  expect(compose).not.toMatch(/docker\.sock|DOCKER_HOST|^\s*(?:env_file|include|extends|ports):/m);
  expect(services.match(/^  \w+:$/gm)).toEqual(['  nrcs:', '  editor:', '  broker:', '  renderer:']);
});

it('requires existing data, backups, queue and private settings only for the application', () => {
  const compose = read(file);
  for (const key of ['MADAR_DATA_VOLUME', 'MADAR_BACKUPS_VOLUME', 'MADAR_OGRAF_SPOOL_VOLUME', 'MADAR_DATABASE_NETWORK']) {
    expect(compose).toContain('external: true\n    name: "${' + key + '}"');
    expect(compose).toContain('${' + key + ':?');
  }
  const app = compose.split('\n  editor:')[0];
  expect(app).toContain('${MADAR_RUNTIME_ENV_FILE:?');
  expect(app).toContain('target: /run/madar.env\n        read_only: true');
  expect(app).toContain('create_host_path: false');
  expect(app).toContain('--env-file=/run/madar.env');
  expect(app).toContain('networks: [proxy, database]');
  expect(app).toContain('MADAR_OGRAF_STUDIO_URL: "https://${OGRAF_STUDIO_HOST:?');
  expect(app).toContain('data:/data');
  expect(app).toContain('backups:/backups');
  expect(app).toContain('spool:/spool');
  expect(app).not.toContain('depends_on:');
});

// Resolve only synthetic values. No daemon, .env, production volumes or secret files.
const fixture = {
  COMPOSE_PROJECT_NAME: 'madar-isolated-check',
  COMPOSE_DISABLE_ENV_FILE: '1',
  MADAR_HOST: 'newsroom.example.test',
  OGRAF_STUDIO_HOST: 'studio.example.test',
  OGRAF_PROXY_NETWORK: 'test-proxy',
  MADAR_DATABASE_NETWORK: 'test-private',
  MADAR_DATA_VOLUME: 'existing-data',
  MADAR_BACKUPS_VOLUME: 'existing-backups',
  MADAR_OGRAF_SPOOL_VOLUME: 'existing-queue',
  MADAR_RUNTIME_ENV_FILE: resolve('tests', 'synthetic-only.env'),
};
const { PATH, HOME, USERPROFILE, SystemRoot } = process.env;
const options = { env: { PATH, HOME, USERPROFILE, SystemRoot, ...fixture }, windowsHide: true };
const hasCompose = spawnSync('docker', ['compose', 'version'], { ...options, stdio: 'ignore' }).status === 0;
const config = (overrides = {}) => JSON.parse(execFileSync('docker',
  ['compose', '-f', file, 'config', '--format', 'json'],
  { ...options, env: { ...options.env, ...overrides }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));

it.skipIf(!hasCompose)('resolves isolated HTTPS origins, one queue and no shared credential mounts', () => {
  const { services, volumes, networks } = config();
  const { nrcs, editor, broker, renderer } = services;
  expect(nrcs.environment.APP_URL).toBe('https://newsroom.example.test');
  expect(editor.build.args).toEqual({ MADAR_ORIGIN: nrcs.environment.APP_URL });
  expect(loadConfig(nrcs.environment).graphicsStudioUrl).toBe('https://studio.example.test/');
  const conflict = config({ OGRAF_STUDIO_HOST: fixture.MADAR_HOST });
  expect(() => loadConfig(conflict.services.nrcs.environment)).toThrow(/OGraf/);
  for (const [service, router, host, port] of [
    [nrcs, 'madar', fixture.MADAR_HOST, 3000],
    [editor, 'studio', fixture.OGRAF_STUDIO_HOST, 8080],
  ] as const) {
    const id = fixture.COMPOSE_PROJECT_NAME + '-' + router;
    expect(service.labels['traefik.http.routers.' + id + '.rule']).toBe('Host(`' + host + '`)');
    expect(service.labels['traefik.http.routers.' + id + '.tls']).toBe('true');
    expect(service.labels['traefik.http.services.' + id + '.loadbalancer.server.port']).toBe(String(port));
    expect(service.ports).toBeUndefined();
  }
  expect(networks.database.name).toBe('test-private');
  expect(Object.keys(editor.networks)).toEqual(['proxy']);
  expect(editor.volumes).toBeUndefined();
  for (const service of [editor, broker, renderer]) {
    expect(service.environment).toBeUndefined();
    expect(service.secrets).toBeUndefined();
  }
  expect(broker.network_mode).toBe('none');
  expect(renderer.network_mode).toBe('none');
  expect(renderer.volumes).toEqual([expect.objectContaining({ source: 'channel', target: '/channel', read_only: true })]);
  for (const [target, name] of [['/data', 'existing-data'], ['/backups', 'existing-backups'], ['/spool', 'existing-queue']]) {
    const mount = nrcs.volumes.find(v => v.target === target);
    expect(volumes[mount.source]).toMatchObject({ name, external: true });
    if (target === '/spool') expect(broker.volumes.find(v => v.target === target).source).toBe(mount.source);
  }
  expect(nrcs.volumes.find(v => v.target === '/run/madar.env')).toMatchObject({ type: 'bind', read_only: true });
  for (const key of ['MADAR_HOST', 'OGRAF_STUDIO_HOST', 'MADAR_DATA_VOLUME', 'MADAR_BACKUPS_VOLUME',
    'MADAR_DATABASE_NETWORK', 'MADAR_OGRAF_SPOOL_VOLUME', 'MADAR_RUNTIME_ENV_FILE']) {
    expect(() => config({ [key]: '' })).toThrow(new RegExp(key));
  }
});
