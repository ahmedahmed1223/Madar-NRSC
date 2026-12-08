import { handoverRequest } from './handoverTransport';

export type TransferWorkspace = { userId: string; dbId: string };
export type TransferOffer = {
  id: string; taskId: string; title: string; expiresAt: string; role: 'issuer' | 'recipient';
  state: 'pending' | 'scheduled' | 'accepted'; recipientName?: string;
};
export type TransferDiscovery = {
  scope: TransferWorkspace;
  offers: TransferOffer[];
  issuerTasks: { id: string; title: string; version: number }[];
  recipients: { id: string; name: string; expiresAt: string }[];
};
export type TransferIntent = {
  taskId: string; expectedTaskVersion: number; recipientId: string; requestId: string; expiresAt: string;
};

function request<T>(scope: TransferWorkspace, publicationId: string, suffix: string, options: { method?: 'POST'; json?: unknown }, signal?: AbortSignal) {
  return handoverRequest<{ success: true; data: T }>(
    `/api/v1/shift-handovers/${encodeURIComponent(publicationId)}/transfer-offers${suffix}`,
    { ...options, cache: 'no-store', headers: { 'X-Madar-Actor': scope.userId, 'X-Madar-Workspace': scope.dbId } }, signal,
  ).then(result => result.data);
}

export const discoverTransfers = (scope: TransferWorkspace, publicationId: string, taskId: string, signal: AbortSignal) =>
  request<TransferDiscovery>(scope, publicationId, taskId ? '?taskId=' + encodeURIComponent(taskId) : '', {}, signal);
export const offerTransfer = (scope: TransferWorkspace, publicationId: string, intent: TransferIntent, signal: AbortSignal) =>
  request<unknown>(scope, publicationId, '', { method: 'POST', json: intent }, signal);
export const acceptTransfer = (scope: TransferWorkspace, publicationId: string, offerId: string, signal: AbortSignal) =>
  request<unknown>(scope, publicationId, '/' + encodeURIComponent(offerId) + '/accept', { method: 'POST', json: {} }, signal);
