import { ApiError, apiFetch } from './http';

/** Retain an opaque key for the same request while delivery is uncertain. */
export function createCopilotCaller() {
  let pending: { body: string; key?: string } | undefined;
  return async function callCopilot<T extends { data: unknown }>(payload: object, signal: AbortSignal): Promise<T> {
    const body = JSON.stringify(payload);
    const attempt = pending?.body === body ? pending : { body };
    pending = attempt;
    try {
      if (!attempt.key) {
        const ticket = await apiFetch<{ data?: { key?: string } }>('/api/v1/ai/request-key', { cache: 'no-store', signal });
        if (typeof ticket?.data?.key !== 'string' || !ticket.data.key)
          throw new Error('تعذّر تجهيز طلب المساعد. حاول مجددًا.');
        attempt.key ??= ticket.data.key;
      }
      signal.throwIfAborted();
      const result = await apiFetch<T>('/api/v1/ai/copilot', {
        method: 'POST', signal, body,
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.key },
      });
      if (!signal.aborted && result?.data !== undefined && pending === attempt) pending = undefined;
      return result;
    } catch (error) {
      if (pending === attempt && (!attempt.key || (error instanceof ApiError &&
          (error.code === 'AI_REQUEST_ALREADY_RESERVED' || error.code === 'AI_REQUEST_KEY_EXPIRED')))) {
        pending = undefined;
      }
      throw error;
    }
  };
}
