// Offline. Resolves Compose configuration only, never starts containers or accesses the Docker socket.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const env = {
  ...process.env,
  COMPOSE_DISABLE_ENV_FILE: '1',
  COMPOSE_PROJECT_NAME: 'ograf-config-check',
  MADAR_ORIGIN: 'https://madar.example.org',
  OGRAF_STUDIO_HOST: 'studio.example.org',
  OGRAF_PROXY_NETWORK: 'test-proxy',
  OGRAF_TLS_RESOLVER: 'test-resolver',
  MADAR_OGRAF_SPOOL_VOLUME: 'existing-app_nrcs-ograf',
};
const resolve = (file, overrides = {}) => JSON.parse(execFileSync('docker',
  ['compose', '-f', file, 'config', '--format', 'json'],
  { cwd, env: { ...env, ...overrides }, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }));
const combined = 'compose.ograf-studio.yml';
const reference = resolve('compose.ograf-worker.yml');
const { services, volumes, networks } = resolve(combined);
assert.deepEqual(Object.keys(services).sort(), ['broker', 'editor', 'renderer']);
for (const name of ['broker', 'renderer']) {
  const service = services[name];
  assert.deepEqual(service, reference.services[name]);
  assert.equal(service.network_mode, 'none');
  assert.equal(service.read_only, true);
  assert.deepEqual(service.cap_drop, ['ALL']);
  assert.ok(service.security_opt.includes('no-new-privileges:true'));
  for (const key of ['networks','ports','expose','privileged','environment','devices','env_file']) {
    assert.ok(!service[key], name + ' should not set ' + key);
  }
}
const mounts = service => (service.volumes ?? []).map(v => [v.type, v.source, v.target, !!v.read_only]);
assert.deepEqual(mounts(services.renderer), [['volume', 'channel', '/channel', true]]);
assert.deepEqual(mounts(services.broker).sort(), [['volume', 'channel', '/channel', false], ['volume', 'spool', '/spool', false]]);
assert.equal(volumes.spool.external, true);
assert.equal(volumes.spool.name, env.MADAR_OGRAF_SPOOL_VOLUME);
assert.ok(!volumes.channel.external);
assert.equal(volumes.channel.labels['org.madar.ograf.spool'], env.MADAR_OGRAF_SPOOL_VOLUME);
const editor = services.editor;
assert.deepEqual(mounts(editor), []);
assert.ok(!editor.ports && !editor.privileged && !editor.environment && !editor.depends_on);
assert.deepEqual(Object.keys(editor.networks), ['proxy']);
assert.equal(networks.proxy.name, env.OGRAF_PROXY_NETWORK);
assert.equal(networks.proxy.external, true);
assert.deepEqual(editor.build.args, { MADAR_ORIGIN: env.MADAR_ORIGIN });
assert.equal(editor.labels['traefik.http.routers.ograf-config-check-studio.rule'], 'Host(`studio.example.org`)');
assert.equal(editor.labels['traefik.http.services.ograf-config-check-studio.loadbalancer.server.port'], '8080');
for (const key of ['MADAR_ORIGIN', 'OGRAF_STUDIO_HOST', 'MADAR_OGRAF_SPOOL_VOLUME']) {
  assert.throws(() => resolve(combined, { [key]: '' }), new RegExp(key));
}
console.log('OGraf Studio and standalone worker Compose isolation contracts passed.');
