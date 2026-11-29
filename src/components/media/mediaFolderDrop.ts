export const MEDIA_DRAG_TYPE = "application/x-madar-media-ids";
export function resolveMediaDrop<T extends { id: string }>(
	payload: string,
	assets: T[],
	mayMove: (asset: T) => boolean,
	accepts: (asset: T) => boolean,
): T[] {
	try {
		const ids: unknown = JSON.parse(payload);
		if (
			!Array.isArray(ids) ||
			!ids.length ||
			ids.some((id) => typeof id !== "string")
		)
			return [];
		const records = [...new Set(ids)].map((id) =>
			assets.find((asset) => asset.id === id),
		);
		if (records.some((asset) => !asset || !mayMove(asset) || !accepts(asset)))
			return [];
		return records as T[];
	} catch {
		return [];
	}
}
