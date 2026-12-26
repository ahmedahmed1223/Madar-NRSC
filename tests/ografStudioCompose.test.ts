import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const studio = read('compose.ograf-studio.yml');
const standalone = read('compose.ograf-worker.yml');
const service = (text: string, id: string) => {
  const section = text.split('\n  ' + id + ':\n')[1];
  expect(section).toBeTruthy();
  return section.split(/\n(?=\S|  \w)/)[0].trimEnd();
};

// Keep source guards available on machines without Docker. CI additionally resolves both
// projects using Compose itself, including interpolation and network isolation.
it('exposes only the editor and requires an explicit existing queue volume', () => {
  const editor = service(studio,'editor');
  expect(editor).toContain('context: ./integrations/ograf-studio');
  expect(editor).toContain('MADAR_ORIGIN: "${MADAR_ORIGIN:?');
  expect(editor).toContain('Host(`${OGRAF_STUDIO_HOST:?');
  expect(editor).toContain('loadbalancer.server.port=8080');
  expect(editor).toContain('networks: [proxy]');
  expect(editor).not.toMatch(/\b(?:volumes|depends_on|environment|ports|env_file|privileged):/);
  expect(service(studio,'spool')).toContain('external: true');
  expect(service(studio,'spool')).toContain('name: "${MADAR_OGRAF_SPOOL_VOLUME}"');
  expect(service(studio,'channel')).toContain('org.madar.ograf.spool: "${MADAR_OGRAF_SPOOL_VOLUME:?');
  expect(studio + standalone).not.toMatch(/docker\.sock|DOCKER_HOST|privileged: true|network_mode: host/);
});

it('ships both isolated workers inline, matching standalone builds without a second consumer', () => {
  expect(studio).not.toMatch(/^\s*(?:extends|include):/m);
  for (const name of ['broker','renderer']) {
    const original = service(standalone,name);
    expect(service(studio,name)).toBe(original);
    expect(original).toContain('network_mode: none');
    expect(original).toContain('cap_drop: [ALL]');
    expect(original).toContain('read_only: true');
    expect(original).not.toMatch(/\b(?:networks|environment|ports|env_file|expose):/);
  }
  expect(service(standalone,'renderer')).not.toContain('spool');
  expect(service(standalone,'renderer')).toContain('channel:/channel:ro');
  expect(studio.match(/^  \w+:$/gm)).toEqual(['  editor:', '  broker:', '  renderer:', '  proxy:', '  spool:', '  channel:']);
});

it('resolves build contexts, worker stages, fixture allowlist and editor healthcheck', () => {
  const editor = read('integrations/ograf-studio/Dockerfile');
  const worker = read('integrations/ograf-studio/Worker.Dockerfile');
  const context = read('integrations/ograf-studio/Worker.Dockerfile.dockerignore');
  expect(editor).toContain('ARG MADAR_ORIGIN');
  expect(editor).toContain('EXPOSE 8080');
  expect(read('integrations/ograf-studio/nginx.conf')).toContain('listen 8080;');
  expect(service(studio, 'editor')).toContain('http://127.0.0.1:8080/index.html');
  for (const name of ['broker', 'renderer']) {
    expect(service(studio, name)).toContain('context: .\n      dockerfile: integrations/ograf-studio/Worker.Dockerfile\n      target: ' + name);
    expect(worker).toContain(' AS ' + name + '\n');
  }
  expect(context).toContain('!tests/fixtures/ograf-certification/**');
  expect(context).toContain('!tests/fixtures/ograf-output-rehearsal/arabic-two-items.ogs');
});
