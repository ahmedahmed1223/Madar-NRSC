import { apiFetch } from './http';
import type { OgrafTemplateDocument } from '../shared/ografTemplateDocument';

export type GraphicsDraftSummary = { id: string; name: string; revision: number; state: 'draft'; updatedAt: string };
export type GraphicsDraft = GraphicsDraftSummary & { source: string };
const root = '/api/v1/graphics-studio/drafts';
const pathOf = (id: string) => root + '/' + encodeURIComponent(id);

export const listGraphicsDrafts = (signal?: AbortSignal) =>
  apiFetch<{ items: GraphicsDraftSummary[]; studioUrl?: string; isolatedCertification?: boolean }>(root, { signal, cache: 'no-store' });
export const openGraphicsDraft = (id: string, signal?: AbortSignal) =>
  apiFetch<GraphicsDraft>(pathOf(id), { signal, cache: 'no-store' });
export const saveGraphicsDraft = (id: string, revision: number, source: string, signal?: AbortSignal) =>
  apiFetch<GraphicsDraftSummary>(pathOf(id), { method: 'PUT', json: { revision, source }, signal });

export type GraphicsCandidateSummary = {
  id: string;
  draftId: string;
  revision: number;
  state: 'pending_certification' | 'certifying' | 'verified_evidence' | 'certification_failed' | 'approved' | 'changes_requested';
  changeRequest?: string;
  name: string;
  submittedAt: string;
  sha256: string;
};
export type GraphicsReviewItem = Pick<GraphicsCandidateSummary, 'id' | 'revision' | 'name' | 'submittedAt'> &
  { ownerId: string };
export type GraphicsLibraryItem = Pick<GraphicsCandidateSummary, 'id' | 'revision' | 'name'> &
  { reviewedByName: string; reviewedAt: string; selfApproved?: boolean };
const reviewPath = (ownerId: string, candidateId: string) =>
  root + '/review/' + encodeURIComponent(ownerId) + '/' + encodeURIComponent(candidateId);

export const listGraphicsCandidates = (id: string, signal?: AbortSignal) =>
  apiFetch<{ items: GraphicsCandidateSummary[] }>(pathOf(id) + '/certification-candidates', { signal, cache: 'no-store' });
export const stageGraphicsCandidate = (id: string, revision: number, signal?: AbortSignal) =>
  apiFetch<GraphicsCandidateSummary>(pathOf(id) + '/certification-candidates', { method: 'POST', json: { revision }, signal });
export const listGraphicsReviewQueue = (signal?: AbortSignal) =>
  apiFetch<{ items: GraphicsReviewItem[]; canSelfApprove?: boolean }>(root + '/review-queue', { signal, cache: 'no-store' });
export const getGraphicsReview = (ownerId: string, id: string, signal?: AbortSignal) =>
  apiFetch<GraphicsCandidateSummary & { packageSha256: string; document?: OgrafTemplateDocument }>(reviewPath(ownerId, id), { signal, cache: 'no-store' });
export const approveGraphicsReview = (
  ownerId: string, id: string, revision: number, packageSha256: string, signal?: AbortSignal,
) => apiFetch<GraphicsCandidateSummary & { reviewedBy: string; reviewedByName: string; reviewedAt: string }>(
  reviewPath(ownerId, id), { method: 'POST', json: { revision, packageSha256 }, signal },
);
export const graphicsReviewPackageUrl = (ownerId: string, id: string) => reviewPath(ownerId, id) + '/package';
export const returnGraphicsReview = (
  ownerId: string, id: string, revision: number, packageSha256: string, changeRequest: string, signal: AbortSignal,
) => apiFetch<GraphicsCandidateSummary>(
  reviewPath(ownerId, id), { method: 'POST', json: { revision, packageSha256, changeRequest }, signal },
);
export const listApprovedGraphics = (signal?: AbortSignal) =>
  apiFetch<{ items: GraphicsLibraryItem[] }>(root + '/library', { signal, cache: 'no-store' });
export const approvedGraphicsPackageUrl = (id: string) => root + '/library/' + encodeURIComponent(id) + '/package';
export const getApprovedGraphicsFields = (id: string, signal?: AbortSignal) =>
  apiFetch<{ revision: number; fields: unknown; document?: OgrafTemplateDocument }>(
    root + '/library/' + encodeURIComponent(id) + '/editorial-fields', { signal, cache: 'no-store' },
  );

export const approvedGraphicsPosterUrl = (id: string, revision: number) =>
  root + '/library/' + encodeURIComponent(id) + '/poster/' + encodeURIComponent(String(revision));
