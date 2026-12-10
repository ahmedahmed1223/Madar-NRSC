import type { AiAttemptFailure } from '../shared/aiAdminUsageReport';

export class CopilotConnectorError extends Error {
  constructor(readonly classification: AiAttemptFailure) {
    super(classification === 'provider-invalid' ? 'AI_BAD_RESPONSE' : 'AI_UPSTREAM_ERROR');
  }
}

export function copilotHttpError(status: number): CopilotConnectorError {
  if (status === 429) return new CopilotConnectorError('rate-limited');
  if (status === 408 || status === 504) return new CopilotConnectorError('upstream-timeout');
  return new CopilotConnectorError('provider-failure');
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
