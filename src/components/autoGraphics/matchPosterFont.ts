// Infer polarity from the border, then sample only the ink bounds on a common grid.
function silhouette(canvas: HTMLCanvasElement) {
  const { width, height } = canvas;
  if (!width || !height) return;
  const pixels = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, width, height).data;
  const gray = new Uint8Array(width * height);
  let low = 255, high = 0, border = 0, edges = 0;
  for (let i = 0; i < gray.length; i++) {
    const p = i * 4;
    const value = gray[i] = 128 + ((pixels[p] + 2 * pixels[p+1] + pixels[p+2]) / 4 - 128) * pixels[p+3] / 255;
    low = Math.min(low, value);
    high = Math.max(high, value);
    if (i < width || i >= gray.length - width || !((i + 1) % width) || !(i % width)) {
      border += value;
      edges++;
    }
  }
  if (high - low < 32) return;
  const mid = (low + high) / 2;
  let left = width, right = 0, top = height, bottom = 0, count = 0;
  for (let i = 0; i < gray.length; i++) {
    gray[i] = Number((gray[i] > mid) !== (border / edges > mid));
    if (!gray[i]) continue;
    count++;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = y;
  }
  const w = right - left + 1, h = bottom - top + 1;
  if (w < 5 || h < 5 || count > w * h * .85) return;
  const mask = new Uint8Array(96 * 32);
  for (let i = 0; i < mask.length; i++) {
    const x = Math.floor((i % 96 + .5) * w / 96);
    const y = Math.floor((Math.floor(i / 96) + .5) * h / 32);
    mask[i] = gray[(top + y) * width + left + x];
  }
  return { mask, aspect: w / h };
}

export function matchPosterFont(crop: HTMLCanvasElement, text: string, candidates: string[]): number {
  const error = 'حدّد كلمة واضحة على خلفية موحّدة واكتبها كما تظهر في الصورة.';
  const reference = silhouette(crop);
  if (!reference || !text.trim() || /[\r\n]/.test(text)) throw Error(error);
  const canvas = document.createElement('canvas');
  canvas.width = 1800;
  canvas.height = 192;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  let best = .6, index = -1;
  candidates.forEach((family, i) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = '700 84px ' + family;
    ctx.fillText(text.trim(), 1760, 126, 1720);
    const sample = silhouette(canvas);
    if (!sample) return;
    let distance = 0, total = 0;
    sample.mask.forEach((bit, j) => {
      distance += bit ^ reference.mask[j];
      total += bit + reference.mask[j];
    });
    const score = distance / total + .1 * Math.abs(Math.log(sample.aspect / reference.aspect));
    if (score < best) {
      index = i;
      best = score;
    }
  });
  if (index < 0) throw Error(error);
  return index;
}
