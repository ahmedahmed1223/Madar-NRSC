/** Ask the browser for file metadata only. Never proxy a pasted URL through the server. */
export function readClipDuration(url: string, signal: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    let timer: ReturnType<typeof setTimeout>;
    function settle(duration?: number) {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      if (duration !== undefined && Number.isFinite(duration) && duration > 0) resolve(duration);
      else reject(new Error('تعذّر كشف مدة الفيديو'));
    }
    function cancel() { settle(); }
    if (signal.aborted) return cancel();
    timer = setTimeout(cancel, 8000);
    signal.addEventListener('abort', cancel, { once: true });
    video.preload = 'metadata';
    video.onloadedmetadata = () => settle(video.duration);
    video.onerror = cancel;
    video.src = url;
  });
}
