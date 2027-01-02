import fs from 'node:fs';
import { expect, it } from 'vitest';

it('pins the 10.9 rollback rehearsal to the exact published 10.8.1 source', () => {
  const smoke = fs.readFileSync(new URL('../../scripts/smoke-release-container.sh', import.meta.url), 'utf8');
  expect(smoke).toMatch(/(?:if|elif) \[\[ "\$RELEASE_VERSION" == 10\.9\.0 \]\]; then\s+(?:#[^\n]*\n\s*)?pinned_tag="v10\.8\.1"\s+pinned_commit="1af9a1736df66d6e054ad9ede053d37e6bd966b1"/);
  // Reject moving tags; do not read a mutable branch even if package versions match.
  expect(smoke).toContain('refs/tags/$pinned_tag^{commit}');
  expect(smoke).toContain('if [[ "$actual_commit" != "$pinned_commit" ]]');
  expect(smoke).toContain('git archive "$pinned_commit"');
  const rollback = fs.readFileSync(new URL('../../scripts/rehearse-pinned-container-rollback.sh', import.meta.url), 'utf8');
  const capability = rollback.match(/release_has_notification_index\(\)\s*\{([\s\S]*?)\n\}/)?.[1];
  expect(capability).toMatch(/\|10\.8\.1\|10\.9\.0(?:\||\))/);
  expect(capability).toContain('*) return 1');
});

it('pins 10.10 to exact 10.9 and demands the tested guide at the running endpoint', () => {
  const smoke = fs.readFileSync(new URL('../../scripts/smoke-release-container.sh', import.meta.url), 'utf8');
  expect(smoke).toMatch(/(?:if|elif) \[\[ "\$RELEASE_VERSION" == 10\.10\.0 \]\]; then\s+(?:#[^\n]*\n\s*)?pinned_tag="v10\.9\.0"\s+pinned_commit="b0031a70bf343bade20bdb3bc6a32d34ff0512c9"/);
  expect(smoke).toContain('cmp "$fixture/guide.json" public/guides/madar-user-guide-ar.json');
  expect(smoke).toContain('cmp "$fixture/guide.pdf" public/guides/madar-user-guide-ar.pdf');
  expect(smoke).toContain('manifest.sha256 !== digest');
  expect(smoke).toContain('manifest.releaseVersion !== process.env.RELEASE_VERSION');
  const rollback = fs.readFileSync(new URL('../../scripts/rehearse-pinned-container-rollback.sh', import.meta.url), 'utf8');
  expect(rollback).toMatch(/\|10\.9\.0\|10\.10\.0(?:\||\))/);
});

it('rehearses 10.11 against immutable 10.10 with the candidate guide and notification index', () => {
  const smoke = fs.readFileSync(new URL('../../scripts/smoke-release-container.sh', import.meta.url), 'utf8');
  expect(smoke).toMatch(/(?:if|elif) \[\[ "\$RELEASE_VERSION" == 10\.11\.0 \]\]; then\s+pinned_tag="v10\.10\.1"\s+pinned_commit="d07137a7e01ef984df1a31286b43017390d7704c"/);
  expect(smoke).toContain('10.11.0 || "$RELEASE_VERSION" == 10.11.1 || -f public/guides/madar-user-guide-ar.json');
  expect(smoke).toMatch(/if \[\[ "\$RELEASE_VERSION" == 10\.11\.1 \]\]; then\s+pinned_tag="v10\.11\.0"\s+pinned_commit="44da9ee71c4e29609794801841894a17b1893588"/);
  const rollback = fs.readFileSync(new URL('../../scripts/rehearse-pinned-container-rollback.sh', import.meta.url), 'utf8');
  expect(rollback).toMatch(/\|10\.10\.0\|10\.10\.1\|10\.11\.0(?:\||\))/);
  expect(rollback).toContain('|10.9.0|10.10.0|10.10.1|10.11.0|10.11.1)');
  expect(smoke).toMatch(/\[\[ "\$RELEASE_VERSION" == 10\.10\.1 \]\]; then\s+pinned_tag="v10\.9\.0"\s+pinned_commit="b0031a70bf343bade20bdb3bc6a32d34ff0512c9"/);
});
