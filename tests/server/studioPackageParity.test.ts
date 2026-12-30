import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ografPackage } from '../../src/server/ografInstaller';
import { studioVersion } from '../../src/shared/studioRelease';

it('pins the same signed-off graphics archive in the site download and Windows setup', () => {
  const setup = readFileSync('tools/studio-installer/Install.cs', 'utf8');
  const version = /const string Version\s*=\s*"([^"]+)"/.exec(setup);
  const graphics = /new Package\("Graphics",\s*"([^"]+)",\s*"([a-f0-9]{64})",\s*(\d+),/.exec(setup);
  expect(version?.[1]).toBe(studioVersion);
  expect(graphics).not.toBeNull();
  expect(ografPackage).toEqual({ filename: graphics![1], digest: graphics![2], size: Number(graphics![3]) });
});
