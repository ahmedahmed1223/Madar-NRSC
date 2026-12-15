import { Readable } from 'node:stream';
import type { AiAttemptFailure } from '../shared/aiAdminUsageReport';

export class CopilotConnectorError extends Error {
  constructor(readonly classification: AiAttemptFailure) {
    super(classification === 'provider-invalid' ? 'AI_BAD_RESPONSE' : 'AI_UPSTREAM_ERROR');
  }
}

export function copilotProviderNotice(error: unknown): string | undefined {
  if (!(error instanceof CopilotConnectorError)) return;
  if (error.classification === 'insufficient-credit') {
    return 'رصيد حساب المزوّد أو حصته غير كافٍ لهذا الطلب. راجع المسؤول للتحقق من الرصيد وحدّ الإنفاق لدى المزوّد.';
  }
  if (error.classification === 'rate-limited') return 'بلغ المزوّد حدّ الطلبات المؤقت. حاول لاحقًا.';
}

const creditCodes = new Set(['402', 'insufficient_quota', 'credit_balance_exhausted', 'insufficient_credits',
  'insufficient_balance', 'billing_hard_limit_reached', 'out_of_credits', 'insufficient_funds']);
const rateCodes = new Set(['429', 'rate_limit_exceeded', 'rate_limit_error', 'too_many_requests']);

// Inspect only the provider's error fields. Never retain its payload on a thrown error.
export function copilotHttpError(status: number, payload?: unknown): CopilotConnectorError {
  const value = payload && typeof payload === 'object' && 'error' in payload ? payload.error : payload;
  const fields = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const codes = [fields.code, fields.type, fields.status].map(code =>
    typeof code === 'string' || typeof code === 'number' ? String(code).toLowerCase() : '');
  const message = typeof value === 'string' ? value : typeof fields.message === 'string' ? fields.message : '';
  if (status === 402 || codes.some(code => creditCodes.has(code)) ||
      /\b(?:insufficient (?:credits?|balance|funds)|credit balance (?:is )?(?:too low|exhausted)|out of credits|requires more credits)\b/i.test(message)) {
    return new CopilotConnectorError('insufficient-credit');
  }
  if (status === 429 || codes.some(code => rateCodes.has(code))) return new CopilotConnectorError('rate-limited');
  if (status === 408 || status === 504) return new CopilotConnectorError('upstream-timeout');
  return new CopilotConnectorError(status === 200 ? 'provider-invalid' : 'provider-failure');
}

// Failed HTTP replies can include an entire prompt or an HTML error page. Keep a small
// bounded sample only for structured errors, falling back to the known HTTP status.
export async function copilotResponseError(status: number, body: ReadableStream<Uint8Array> | Readable | null) {
  if (!body) return copilotHttpError(status);
  const stream = body instanceof Readable ? body : Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]);
  try {
    if (status === 402 || (status !== 200 && status < 400) || status >= 500) return copilotHttpError(status);
    let bytes = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      bytes += chunk.length;
      if (bytes > 16_384) return copilotHttpError(status);
      chunks.push(chunk);
    }
    return copilotHttpError(status, JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')));
  } catch {
    return copilotHttpError(status);
  } finally {
    stream.destroy();
  }
}

/** Delivery stays ambiguous only when a dispatched raw fetch had no HTTP response. */
export function copilotTransportError(error: unknown, deadline: AbortSignal, noHttpReply: boolean): Error {
  if (error instanceof CopilotConnectorError) return error;
  if (deadline.aborted && deadline.reason instanceof DOMException && deadline.reason.name === 'TimeoutError' &&
      (error === deadline.reason || error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TimeoutError'))) {
    return new CopilotConnectorError('upstream-timeout');
  }
  return noHttpReply ? new CopilotConnectorError('delivery-unknown') : new Error('AI_UPSTREAM_ERROR');
}
