import { expect, it } from 'vitest';
import { createArchiveAttachmentRequests } from '../../src/components/archive/archiveAttachmentPeek';

it('ignores a superseded response even if it resolves after a different material is opened', () => {
  const requests = createArchiveAttachmentRequests();
  const first = requests.begin();
  const second = requests.begin();
  expect(first.signal.aborted).toBe(true);
  expect(requests.isCurrent(first)).toBe(false);
  expect(requests.isCurrent(second)).toBe(true);
});

it('invalidates an in-flight request on close or scope change before its response can be shown', () => {
  const requests = createArchiveAttachmentRequests();
  const request = requests.begin();
  requests.cancel();
  expect(request.signal.aborted).toBe(true);
  expect(requests.isCurrent(request)).toBe(false);
  expect(requests.isCurrent(requests.begin())).toBe(true);
});
