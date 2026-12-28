import { expect, it } from 'vitest';
import { drawPoster } from '../../src/components/autoGraphics/posterCanvas';

const brief = {
  title: 'افتتاح معرض الكتاب',
  body: 'تستمر الفعاليات حتى يوم الجمعة.',
  source: 'لجنة المعرض',
  width: 1080, height: 1080, layout: 'cover' as const, accent: '#00baad',
};

// Record ink bounds independently of the renderer, including Arabic diacritics.
function surface() {
  const lines: { text: string; font: string; direction: string; color: string;
    left: number; right: number; top: number; bottom: number }[] = [];
  const images: unknown[][] = [];
  const gradient = () => ({ addColorStop() {} });
  const ctx = {
    direction: '', textAlign: '', font: '', fillStyle: '',
    createLinearGradient: gradient, createRadialGradient: gradient,
    fillRect() {}, beginPath() {}, arc() {}, stroke() {},
    drawImage(...args: unknown[]) { images.push(args); },
    measureText(text: string) {
      const size = Number.parseInt(this.font.split(' ')[1]);
      const width = Array.from(text.replace(/\p{Mark}/gu, '')).length * size * .5;
      return { width, actualBoundingBoxLeft: width, actualBoundingBoxRight: 0,
        actualBoundingBoxAscent: size * (/\p{Mark}/u.test(text) ? 1.1 : .8), actualBoundingBoxDescent: size * .3 };
    },
    fillText(text: string, x: number, y: number) {
      const m = this.measureText(text);
      const right = this.textAlign === 'center' ? x + m.width / 2 : x;
      lines.push({ text, font: this.font, direction: this.direction, color: this.fillStyle,
        left: right - m.width, right, top: y - m.actualBoundingBoxAscent, bottom: y + m.actualBoundingBoxDescent });
    },
  };
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
  return { canvas, lines, images };
}

it.each([1080, 1350, 1920])('keeps all Arabic copy and its ink inside three distinct 1080 × %i layouts', height => {
  const title = 'افتتاح معرض الكتاب '.repeat(5).trim();
  const body = 'مُشاركة أكثر من ٢٥٠ ناشرًا في المعرض السنوي. '.repeat(8).slice(0, 320).trim();
  const source = 'اللجنة المنظمة لمعرض الكتاب الدولي بالتعاون مع البلدية';
  const positions = new Set<string>();
  for (const layout of ['cover', 'split', 'type'] as const) {
    const { canvas, lines } = surface();
    drawPoster(canvas, { ...brief, height, title, body, source, layout });
    expect([canvas.width, canvas.height]).toEqual([1080, height]);
    expect(lines.map(line => line.text).join(' ')).toBe([title, body, source].join(' '));
    positions.add(JSON.stringify(lines.map(({ left, top }) => [left, top])));
    let previous = 0;
    for (const line of lines) {
      expect(line.direction).toBe('rtl');
      expect(line.font).toContain('IBM Plex Sans Arabic');
      expect(line.left).toBeGreaterThan(0);
      expect(line.right).toBeLessThan(1080);
      expect(line.top).toBeGreaterThan(previous);
      expect(line.bottom).toBeLessThan(height);
      previous = line.bottom;
    }
  }
  expect(positions.size).toBe(3);
});

it('wraps long words between complete graphemes and respects hard line breaks', () => {
  const { canvas, lines } = surface();
  const title = 'بِ'.repeat(50);
  drawPoster(canvas, { ...brief, title, body: 'أول\nثان', source: '' });
  expect(lines.slice(-2).map(line => line.text)).toEqual(['أول', 'ثان']);
  const heading = lines.slice(0, -2);
  expect(heading.map(line => line.text).join('')).toBe(title);
  expect(heading.every(line => line.left > 0 && /^(بِ)+$/u.test(line.text))).toBe(true);
});

it('balances a centered headline to avoid leaving a short final word alone', () => {
  const { canvas, lines } = surface();
  drawPoster(canvas, { ...brief, layout: 'type', title: 'القدس في صور لم تعرض من قبل', body: '', source: '' });
  expect(lines.at(-1)?.text).toContain('من قبل');
});

it('gives standalone copy more prominence than the same copy under a headline', () => {
  const withTitle = surface(), standalone = surface();
  drawPoster(withTitle.canvas, brief);
  drawPoster(standalone.canvas, { ...brief, title: '' });
  const size = ({ lines }: ReturnType<typeof surface>) =>
    Number.parseInt(lines.find(line => brief.body.startsWith(line.text))!.font.split(' ')[1]);
  expect(size(standalone)).toBeGreaterThan(size(withTitle));
});

it('uses the supplied local photo as a centered cover crop without stretching', () => {
  const photo = { width: 1600, height: 900 } as HTMLCanvasElement;
  const { canvas, images } = surface();
  drawPoster(canvas, { ...brief, photo });
  expect(images).toEqual([[photo, 350, 0, 900, 900, 0, 0, 1080, 1080]]);
});

it('rejects overflow with guidance before drawing any partial copy', () => {
  const { canvas, lines } = surface();
  expect(() => drawPoster(canvas, { ...brief, body: 'سطر\n'.repeat(50) })).toThrow(/اختصر/);
  expect(lines).toHaveLength(0);
});
