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
  expect(capability).toContain('|10.8.1|10.9.0)');
  expect(capability).toContain('*) return 1');
});
