/** @param {unknown} value @returns {'video/mp4' | 'video/webm' | null} */
export function ografVideoMime(value) {
  if (typeof value !== 'string') return null;
  const mime = value.split(';', 1)[0].trim().toLowerCase();
  return mime === 'video/mp4' || mime === 'video/webm' ? mime : null;
}

/** @param {'video/mp4' | 'video/webm'} mime */
export function ografVideoFilename(mime) {
  return mime === 'video/mp4' ? 'video.mp4' : 'video.webm';
}
