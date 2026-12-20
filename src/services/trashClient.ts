import type { TrashFilters, TrashItem, TrashPage, TrashScreen } from '../shared/trash';
import { apiFetch } from './http';

export async function listTrash(section: TrashScreen, cursor: string | null, signal: AbortSignal, filters: TrashFilters = {}): Promise<TrashPage> {
  const query = new URLSearchParams({ section });
  if (cursor) query.set('cursor', cursor);
  for (const [key, value] of Object.entries(filters)) if (value) query.set(key, String(value));
  const response = await apiFetch<{ data: TrashPage }>(`/api/v1/trash?${query}`, { signal });
  return response.data;
}

export async function restoreTrashItem(item: TrashItem): Promise<void> {
  const response = await apiFetch<{ success: boolean }>(`/api/v1/trash/${item.collection}/${encodeURIComponent(item.id)}/restore`, {
    method: 'POST',
    json: { baseV: item.version },
    signal: AbortSignal.timeout(15_000),
  });
  if (response?.success !== true) throw new Error('لم يؤكد الخادم استعادة السجل. حدّث السلة وحاول مرة أخرى.');
}

/** Available online only. Do not queue a destructive action for offline replay. */
export async function purgeTrashItem(item: TrashItem): Promise<void> {
  const response = await apiFetch<{ success: boolean }>(`/api/v1/trash/${item.collection}/${encodeURIComponent(item.id)}/purge`, {
    method: 'POST',
    json: { baseV: item.version, confirmed: true },
    signal: AbortSignal.timeout(15_000),
  });
  if (response?.success !== true) throw new Error('لم يؤكد الخادم الحذف النهائي. حدّث السلة للتحقق.');
}
