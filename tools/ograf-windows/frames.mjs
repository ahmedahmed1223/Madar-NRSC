// Only the compositor produces bytes for the native host. Never forward data
// supplied by the embedded graphic. At most one write may be outstanding.
export const frameBytes = 1920 * 1080 * 4;
// This is a sample of the compositor, not an acknowledgement from an output
// device. Sample the existing premultiplied BGRA buffer without another full
// surface copy. The preview canvas needs straight RGBA.
export function thumbnail(frame) {
  const pixels = new Uint8ClampedArray(384 * 216 * 4);
  let pos = 0;
  for (let y = 2; y < 1080; y += 5) {
    for (let x = 2; x < 1920; x += 5, pos += 4) {
      const i = 4 * (y * 1920 + x), alpha = frame[i + 3];
      if (!alpha) continue;
      const scale = 255 / alpha;
      pixels[pos] = frame[i + 2] * scale;
      pixels[pos + 1] = frame[i + 1] * scale;
      pixels[pos + 2] = frame[i] * scale;
      pixels[pos + 3] = alpha;
    }
  }
  return pixels;
}

export function latestFrame(stream, halt) {
  let closed = false, writing = false, frame;
  let version = 0, lastWrite = -Infinity;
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
      version++;
    },
    monitor(previous) {
      if (closed || !frame || performance.now() - lastWrite > 750) return null;
      return previous === version ? { version } : { version, pixels: thumbnail(frame) };
    },
    tick() {
      if (closed || writing || !frame) return;
      writing = true;
      stream.write(frame, error => {
        writing = false;
        if (error) stop();
        else lastWrite = performance.now();
      });
    },
    stop,
  };
}
