import { apiFetch } from './http';

export type GraphicsDraftSummary = { id: string; name: string; revision: number; state: 'draft'; updatedAt: string };
export type GraphicsDraft = GraphicsDraftSummary & { source: string };
const root = '/api/v1/graphics-studio/drafts';
const pathOf = (id: string) => root + '/' + encodeURIComponent(id);

export const listGraphicsDrafts = (signal?: AbortSignal) =>
  apiFetch<{ items: GraphicsDraftSummary[] }>(root, { signal, cache: 'no-store' });
export const openGraphicsDraft = (id: string, signal?: AbortSignal) =>
  apiFetch<GraphicsDraft>(pathOf(id), { signal, cache: 'no-store' });
export const saveGraphicsDraft = (id: string, revision: number, source: string, signal?: AbortSignal) =>
  apiFetch<GraphicsDraftSummary>(pathOf(id), { method: 'PUT', json: { revision, source }, signal });
