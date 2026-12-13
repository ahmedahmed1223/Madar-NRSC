import { ApiError, apiFetch, streamApiResponse } from './http';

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

/** Streams copilot execution progress over SSE and resolves with the final structured payload. */
export function createCopilotStreamCaller() {
  let pending: { body: string; key?: string } | undefined;
  return async function callCopilotStream<T extends { data: unknown }>(
    payload: object,
    signal: AbortSignal,
    onAccepted?: () => void,
  ): Promise<T> {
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
      const response = await streamApiResponse('/api/v1/ai/copilot/stream', {
        method: 'POST',
        cache: 'no-store',
        signal,
        body,
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.key },
      });
      if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        throw new Error('تعذّر بدء البث المباشر لرد المساعد.');
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalResult: T | undefined;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let end = buffer.indexOf('\n\n');
          while (end >= 0) {
            const frame = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (frame.startsWith('data: ')) {
              const event = JSON.parse(frame.slice(6)) as {
                type?: string; status?: number; code?: string; message?: string;
              } & Partial<T>;
              if (event.type === 'accepted') onAccepted?.();
              else if (event.type === 'result' && event.data !== undefined) finalResult = event as T;
              else if (event.type === 'error') {
                throw new ApiError(event.status ?? 502, event.message || 'تعذر الحصول على رد من المساعد.', event.code);
              }
            }
            end = buffer.indexOf('\n\n');
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      if (!finalResult) throw new Error('انقطع الاتصال قبل استلام النتيجة.');
      if (!signal.aborted && pending === attempt) pending = undefined;
      return finalResult;
    } catch (error) {
      if (pending === attempt && (!attempt.key || (error instanceof ApiError &&
          (error.code === 'AI_REQUEST_ALREADY_RESERVED' || error.code === 'AI_REQUEST_KEY_EXPIRED')))) {
        pending = undefined;
      }
      throw error;
    }
  };
}
