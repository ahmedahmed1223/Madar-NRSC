const archiveMimeByExtension: Readonly<Record<string, string>> = {
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  mkv: 'video/x-matroska', avi: 'video/x-msvideo', mxf: 'video/mxf', mpeg: 'video/mpeg', mpg: 'video/mpeg', ts: 'video/mp2t',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', aac: 'audio/aac', flac: 'audio/flac',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif',
  gif: 'image/gif', tif: 'image/tiff', tiff: 'image/tiff', bmp: 'image/bmp', heic: 'image/heic', heif: 'image/heif',
};

const thumbnailMime = /^(image\/(?:jpeg|png|webp|avif|gif))$/;
const playbackMime = /^(audio|video)\/[a-z0-9.+-]+$/;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function mediaInfo(value: Record<string, unknown>, name: unknown) {
  const declared = typeof value.contentType === 'string' ? value.contentType.split(';', 1)[0].trim().toLowerCase() : '';
  const hinted = typeof value.mimeType === 'string' ? value.mimeType.split(';', 1)[0].trim().toLowerCase() : '';
  const extension = typeof name === 'string' ? name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() : undefined;
  const fallback = extension && Object.hasOwn(archiveMimeByExtension, extension) ? archiveMimeByExtension[extension] : undefined;
  const isSpecificMime = (mime: string) => mime !== 'application/octet-stream' && /^[a-z]+\/[a-z0-9.+-]+$/.test(mime);
  const isMediaKind = (kind: unknown): kind is 'image' | 'audio' | 'video' | 'other' =>
    kind === 'image' || kind === 'audio' || kind === 'video' || kind === 'other';
  const declaredKind = isMediaKind(declared) ? declared : isMediaKind(value.mediaKind) ? value.mediaKind : undefined;
  const suggestedMime = fallback && (!declaredKind || fallback.startsWith(declaredKind + '/')) ? fallback : undefined;
  const mime = isSpecificMime(declared) ? declared : isSpecificMime(hinted) ? hinted : suggestedMime;
  const kind = mime?.split('/', 1)[0] || declaredKind;
  const mediaKind = kind === 'image' || kind === 'audio' || kind === 'video' ? kind : 'other';
  return { mediaKind, ...(mime && { contentType: mime }) };
}

function thumbnailHint(provided: unknown, providerFile: boolean, mediaKind: string, canPlay?: unknown) {
  if (typeof provided === 'boolean') return provided;
  if (!providerFile || mediaKind === 'audio') return false;
  if (mediaKind === 'image' || mediaKind === 'video' || canPlay === true) return true;
  return undefined;
}

export function archiveMediaMetadata(value: unknown) {
  const item = record(value);
  if (!item) return value;
  const info = mediaInfo(item, item.title);
  return {
    ...item, ...info,
    canThumbnail: thumbnailHint(item.canThumbnail, typeof item.materialId === 'string' && item.materialId.startsWith('id:'),
      info.mediaKind, item.canPlay),
  };
}

function storageMediaMetadata(value: unknown) {
  const item = record(value);
  if (!item || item.kind !== 'file') return value;
  const material = record(item.material);
  const info = mediaInfo({ contentType: material?.contentType, mediaKind: material?.mediaKind, ...item }, item.name);
  const providerFile = typeof item.id === 'string' && item.id.startsWith('id:');
  return {
    ...item, ...info, material: archiveMediaMetadata(item.material),
    canThumbnail: thumbnailHint(item.canThumbnail ?? material?.canThumbnail, providerFile, info.mediaKind, item.canPlay ?? material?.canPlay),
    canPlay: typeof item.canPlay === 'boolean' ? item.canPlay :
      typeof material?.canPlay === 'boolean' ? material.canPlay :
        providerFile && (info.mediaKind === 'audio' || info.mediaKind === 'video'),
  };
}

export function archiveMediaPage(value: unknown, storage = false) {
  const page = record(value);
  return page && Array.isArray(page.items)
    ? { ...page, items: page.items.map(storage ? storageMediaMetadata : archiveMediaMetadata) }
    : value;
}

export function archiveMediaFacets(value: unknown) {
  const facets = record(value);
  if (!facets || !Array.isArray(facets.categories)) return value;
  return {
    ...facets,
    categories: facets.categories.flatMap((entry: unknown) => {
      if (typeof entry === 'string' && entry) return [{ id: entry, label: entry }];
      const category = record(entry);
      if (!category || typeof category.id !== 'string' || !category.id) return [];
      return [{ id: category.id, label: typeof category.label === 'string' && category.label ? category.label : category.id }];
    }),
  };
}

export function archiveMediaType(header: string | null, action: 'stream' | 'thumbnail') {
  const type = header?.split(';', 1)[0].trim().toLowerCase() || '';
  if (action === 'thumbnail') return thumbnailMime.test(type) ? type : null;
  if (!type || type === 'application/octet-stream') return 'application/octet-stream';
  return playbackMime.test(type) ? header : null;
}
