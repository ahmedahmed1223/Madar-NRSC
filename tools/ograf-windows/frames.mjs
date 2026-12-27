// Only the compositor produces bytes for the native host. Never forward data
// supplied by the embedded graphic. At most one write may be outstanding.
export const frameBytes = 1920 * 1080 * 4;
export function latestFrame(stream, halt) {
  let closed = false, writing = false, frame;
  function stop() {
    if (closed) return;
    closed = true;
    frame = undefined;
    stream.end();
    halt();
  }
  stream.on('error', stop);
  return {
    paint(image) {
      if (closed) return;
      const size = image.getSize();
      // The first compositor invalidation can precede surface allocation.
      // Never turn a missing paint into a black frame or replace a valid one.
      if (!frame && size.width === 0 && size.height === 0) return;
      const bitmap = image.toBitmap({ scaleFactor: 1 });
      if (bitmap.length !== frameBytes || size.width !== 1920 || size.height !== 1080) {
        console.error('Unsupported composition dimensions', size.width, size.height, bitmap.length);
        return stop();
      }
      frame = bitmap;
    },
    tick() {
      if (closed || writing || !frame) return;
      writing = true;
      stream.write(frame, error => { writing = false; if (error) stop(); });
    },
    stop,
  };
}
