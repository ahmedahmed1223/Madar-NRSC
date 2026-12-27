import { ApiError, apiFetch, streamApiResponse, withRequestDeadline } from './http';
import type { GraphicDefaults } from '../shared/ografDefaults';
import type { OgrafTemplateDocument } from '../shared/ografTemplateDocument';

export type GraphicsListQuery = {
  page: number; pageSize?: number; q?: string; category?: string; favorite?: boolean;
  folder?: 'active' | 'archive' | 'trash'; status?: 'draft' | 'review' | 'approved' | 'returned';
};
type GraphicsItem = { id: string; name: string; revision: number; category?: string; favorite?: boolean; folder?: GraphicsListQuery['folder'] };
export type GraphicsPage<T> = { items: T[]; total?: number; page?: number; pageSize?: number; categories?: string[] };
export type GraphicsDraftSummary = GraphicsItem & { state: 'draft'; updatedAt: string; status?: GraphicsListQuery['status'];
  fileType?: 'project' | 'set'; byteLength?: number };
export type GraphicsChange = { action: 'favorite'; favorite: boolean } | { action: 'categorize'; category: string }
  | { action: 'archive' | 'restore' | 'trash' | 'duplicate' };
const search = (query?: GraphicsListQuery) => {
  if (!query) return '';
  const values = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) values.set(key, String(value));
  return '?' + values.toString();
};
export type GraphicsDraft = GraphicsDraftSummary & { source?: string; localBytes?: ArrayBuffer };
const root = '/api/v1/graphics-studio/drafts';
const pathOf = (id: string) => root + '/' + encodeURIComponent(id);

export const listGraphicsDrafts = (signal?: AbortSignal, query?: GraphicsListQuery) =>
  apiFetch<GraphicsPage<GraphicsDraftSummary> & { studioUrl?: string; isolatedCertification?: boolean }>(root + search(query), { signal, cache: 'no-store' });
export const manageGraphicsDraft = (item: GraphicsItem, change: GraphicsChange, signal: AbortSignal) =>
  apiFetch<GraphicsDraftSummary>(pathOf(item.id) + '/manage', { method: 'POST', json: { revision: item.revision, ...change }, signal });
export const manageGraphicsApproval = (item: GraphicsItem, change: GraphicsChange, signal: AbortSignal) =>
  apiFetch<{ ok: true }>(root + '/library/' + encodeURIComponent(item.id) + '/manage',
    { method: 'POST', json: { revision: item.revision, ...change }, signal });
const projectPath = (id: string, revision: number) => pathOf(id) + '/project?revision=' + revision;
export async function openGraphicsDraft(id: string, signal?: AbortSignal, expectedRevision?: number): Promise<GraphicsDraft> {
  const draft = await withRequestDeadline(30_000, signal =>
    apiFetch<GraphicsDraft>(pathOf(id), { signal, cache: 'no-store' }), signal);
  if (draft.id !== id) throw Error('Invalid draft');
  if (expectedRevision !== undefined && draft.revision !== expectedRevision) {
    throw new ApiError(409, 'تغيّرت مراجعة المسودة. حدّث القائمة ثم اختر النسخة المطلوبة.');
  }
  if (!draft.fileType) return draft;
  if (!draft.byteLength || draft.byteLength > 32 * 1024 * 1024) throw Error('Invalid project');
  return withRequestDeadline(120_000, async signal => {
    const res = await streamApiResponse(projectPath(id, draft.revision), { signal, cache: 'no-store' });
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength !== draft.byteLength || bytes.byteLength < 4 ||
        (draft.fileType === 'set') !== (new DataView(bytes).getUint32(0) === 0x504b0304)) throw Error('Invalid project');
    return draft.fileType === 'set' ? { ...draft, localBytes: bytes }
      : { ...draft, source: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  }, signal);
}
export const saveGraphicsProjectFile = (id: string, revision: number, bytes: ArrayBuffer, signal?: AbortSignal) =>
  withRequestDeadline(120_000, async signal => {
    const summary = await apiFetch<GraphicsDraftSummary>(projectPath(id, revision), { method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' }, body: bytes, signal });
    if (summary?.id !== id || summary.revision !== revision + 1 || summary.byteLength !== bytes.byteLength ||
        summary.fileType !== (new DataView(bytes).getUint32(0) === 0x504b0304 ? 'set' : 'project')) throw Error('Missing acknowledgement');
    return summary;
  }, signal);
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
export type GraphicsLibraryItem = GraphicsItem & { editorial?: GraphicDefaults } &
  { reviewedByName: string; reviewedAt: string; selfApproved?: boolean; usageCount?: number; templateId?: string; revisionCount?: number };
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
export const listApprovedGraphics = (signal?: AbortSignal, query?: GraphicsListQuery) =>
  apiFetch<GraphicsPage<GraphicsLibraryItem>>(root + '/library' + search(query), { signal, cache: 'no-store' });
export const saveGraphicDefaults = (item: GraphicsLibraryItem, editorial: GraphicDefaults, signal: AbortSignal) =>
  apiFetch<GraphicDefaults>(root + '/editorial-defaults', { method: 'PUT',
    json: { candidateId: item.id, revision: item.revision, editorial }, signal });
export const listGraphicsRevisions = async (templateId: string, signal: AbortSignal) => {
  const path = root + '/library?templateId=' + encodeURIComponent(templateId);
  const pages = await Promise.all(['active', 'archive'].map(folder =>
    apiFetch<GraphicsPage<GraphicsLibraryItem>>(path + '&folder=' + folder, { signal, cache: 'no-store' })));
  return pages.flatMap(page => page.items).sort((a, b) => b.revision - a.revision);
};
export const approvedGraphicsPackageUrl = (id: string) => root + '/library/' + encodeURIComponent(id) + '/package';
export const getApprovedGraphicsFields = (id: string, signal?: AbortSignal) =>
  apiFetch<{ revision: number; fields: unknown; document?: OgrafTemplateDocument }>(
    root + '/library/' + encodeURIComponent(id) + '/editorial-fields', { signal, cache: 'no-store' },
  );

export const approvedGraphicsPosterUrl = (id: string, revision: number) =>
  root + '/library/' + encodeURIComponent(id) + '/poster/' + encodeURIComponent(String(revision));
