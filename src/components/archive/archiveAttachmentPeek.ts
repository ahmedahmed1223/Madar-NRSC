/** A just-closed or superseded preview must not replace the latest attachment with a stale response. */
export function createArchiveAttachmentRequests() {
  let active: AbortController | undefined;
  const cancel = () => {
    active?.abort();
    active = undefined;
  };
  return {
    begin() {
      cancel();
      active = new AbortController();
      return active;
    },
    cancel,
    isCurrent: (request: AbortController) => active === request && !request.signal.aborted,
  };
}
