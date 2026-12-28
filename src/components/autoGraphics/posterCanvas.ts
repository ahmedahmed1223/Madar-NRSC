import { fontStacks } from './appearance';

type PosterSpec = {
  title: string;
  body: string;
  source: string;
  width: number;
  height: number;
  layout: 'cover' | 'split' | 'type';
  accent: string;
  font?: string;
  photo?: CanvasImageSource & { width: number; height: number };
};

const overflow = 'لا يتّسع هذا المقاس للنص كاملًا. اختصر النص أو اختر مقاسًا أطول.';

function wrap(ctx: CanvasRenderingContext2D, paragraph: string, width: number) {
  const lines: string[] = [];
  let line = '';
  const fits = (s: string) => {
    const m = ctx.measureText(s);
    return Math.max(m.width, m.actualBoundingBoxLeft + m.actualBoundingBoxRight || 0) <= width;
  };
  for (const word of paragraph.trim().split(/\s+/)) {
    const next = line ? line + ' ' + word : word;
    if (fits(next)) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    if (fits(word)) continue;
    // Keep diacritics and joined emoji with the character they belong to.
    line = '';
    for (const { segment } of new Intl.Segmenter('ar').segment(word)) {
      if (!fits(line + segment)) {
        if (!fits(segment)) throw Error(overflow);
        lines.push(line);
        line = '';
      }
      line += segment;
    }
  }
  lines.push(line);
  return lines;
}

export function drawPoster(canvas: HTMLCanvasElement, spec: PosterSpec): void {
  const { width, height, accent, photo, layout } = spec;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('تعذّر رسم التصميم في هذا المتصفح.');
  const type = layout === 'type', split = layout === 'split';
  const inset = 76, span = width - 2 * inset;
  const ink = '#091828', paper = '#faf8f3';
  const title = spec.title.trim();
  const fields = [title || spec.body, title ? spec.body : '', spec.source];
  ctx.direction = 'rtl';
  ctx.textAlign = type ? 'center' : 'right';
  ctx.textBaseline = 'alphabetic';

  // Fit the three roles together, reserving real ink extents for tall Arabic marks.
  const compose = (scale: number) => {
    let y = 0;
    const lines: { text: string; font: string; y: number; role: number }[] = [];
    const sizes = [(title ? 44 : 31) + (type ? 96 : split ? 52 : 68) * scale, 31 + 21 * scale, 27 + 10 * scale];
    let rule = 0;
    fields.forEach((copy, role) => {
      if (!copy.trim()) return;
      if (role === 2) rule = y + 28;
      if (role) y += role === 2 ? 56 : 24;
      const size = Math.round(sizes[role]);
      const font = [700, 500, 600][role] + ' ' + size + 'px ' + (spec.font || fontStacks.madar);
      ctx.font = font;
      for (const paragraph of copy.trim().split(/\r?\n/)) {
        let rows = wrap(ctx, paragraph, span);
        // Narrow the headline until another break would add a line or split a word.
        if (!role && rows.length > 1 && rows.length <= 5) {
          let min = Math.max(...paragraph.split(/\s+/).map(word => ctx.measureText(word).width));
          let max = span;
          while (max - min > 10) {
            const target = (max + min) / 2;
            const balanced = wrap(ctx, paragraph, target);
            if (balanced.length === rows.length) {
              rows = balanced;
              max = target;
            } else min = target;
          }
        }
        for (const text of rows) {
          const m = ctx.measureText(text);
          y += Math.max(size * .88, m.actualBoundingBoxAscent || 0);
          lines.push({ text, font, y, role });
          y += Math.max(size * .31, m.actualBoundingBoxDescent || 0) + size * .16;
        }
      }
    });
    return { lines, y, rule };
  };

  const limit = height * (split ? .76 : .92) - 136;
  let low = 0, high = 32;
  let block = compose(1);
  if (block.y > limit) {
    block = compose(0);
    if (block.y > limit) throw Error(overflow);
    while (high - low > 1) {
      const mid = Math.floor((high + low) / 2);
      const candidate = compose(mid / 32);
      if (candidate.y <= limit) {
        low = mid;
        block = candidate;
      } else high = mid;
    }
  }

  const imageHeight = split ? Math.floor(Math.min(height * .58, height - block.y - 136)) : height;
  const top = type ? (height - block.y) / 2 : split
    ? (height + imageHeight - block.y) / 2 : height * .92 - block.y;
  const fill = (color: string | CanvasGradient, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  fill(ink, 0, 0, width, height);
  if (photo) {
    const factor = Math.max(width / photo.width, imageHeight / photo.height);
    const w = width / factor, h = imageHeight / factor;
    ctx.drawImage(photo, (photo.width - w) / 2, (photo.height - h) / 2, w, h, 0, 0, width, imageHeight);
  } else {
    const sky = ctx.createLinearGradient(0, 0, width, imageHeight);
    sky.addColorStop(0, accent);
    sky.addColorStop(1, ink);
    fill(sky, 0, 0, width, imageHeight);
    for (let i = 0; i < 18; i++) {
      ctx.beginPath();
      ctx.arc(split ? width : width * .12, split ? imageHeight : -70, 242 + i * 48, 0, Math.PI * 2);
      ctx.lineWidth = i === 5 ? 58 : 2;
      ctx.strokeStyle = i === 5 ? '#ffffff40' : '#ffffff66';
      ctx.stroke();
    }
  }
  if (split) {
    fill(paper, 0, imageHeight, width, height - imageHeight);
    fill(accent, width - inset - 200, imageHeight - 10, 200, 20);
  } else if (type) {
    fill(paper + 'dc', 0, 0, width, height);
    fill(accent, 0, 0, width, 28);
    fill(accent, width / 2 - 80, top - 56, 160, 12);
  } else {
    const shade = ctx.createLinearGradient(0, 0, 0, height);
    shade.addColorStop(0, ink + '00');
    shade.addColorStop(top / height, ink + 'c4');
    shade.addColorStop(1, ink);
    fill(shade, 0, 0, width, height);
    fill(accent, width - inset - 160, top - 44, 160, 12);
  }
  const colors = type || split ? [ink, '#243448', '#38495c'] : ['#ffffff', '#f7f9fa', '#dce7ef'];
  if (block.rule) fill(colors[0] + '55', inset, top + block.rule, span, 2);
  for (const line of block.lines) {
    ctx.fillStyle = colors[line.role];
    ctx.font = line.font;
    ctx.fillText(line.text, type ? width / 2 : width - inset, top + line.y);
  }
}
