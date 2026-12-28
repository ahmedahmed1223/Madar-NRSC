import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { matchPosterFont } from '../../src/components/autoGraphics/matchPosterFont';

// Pixel fixtures stand in for two locally rendered glyphs in the Node test runner.
const wide = ['00000010', '00100010', '00000010', '10000010', '11111110'];
const narrow = ['01010010', '00000010', '00111010', '00101010', '11101110'];
const families = ['"خط عريض"', '"خط ضيق"'];

function raster(rows: string[], scale: number, width: number, height: number, paper: number, ink: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const row = rows[Math.floor((Math.floor(i / width) - 4) / scale)];
    const glyph = row?.[Math.floor((i % width - 8) / scale)] === '1';
    data.fill(glyph ? ink : paper, i * 4, i * 4 + 3);
    data[i * 4 + 3] = 255;
  }
  return { data };
}

function crop(rows: string[], scale = 7, paper = 240, ink = 30) {
  const width = 8 * scale + 50, height = 5 * scale + 28;
  const pixels = raster(rows, scale, width, height, paper, ink);
  return { width, height, getContext: () => ({ getImageData: () => pixels }) } as unknown as HTMLCanvasElement;
}

beforeEach(() => {
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  let rows: string[] = [];
  const ctx = {
    font: '', direction: '', clearRect() { rows = []; },
    fillText(text: string) {
      if (text === 'خط' && this.direction === 'rtl' && this.font.startsWith('700 ')) {
        rows = this.font.endsWith(families[0]) ? wide : narrow;
      }
    },
    getImageData: () => raster(rows, 12, canvas.width, canvas.height, 255, 0),
  };
  vi.stubGlobal('document', { createElement: () => canvas });
});
afterEach(() => vi.unstubAllGlobals());

it('compares the full ink silhouette independent of font order, margins, scale and polarity', () => {
  expect(matchPosterFont(crop(narrow), 'خط', families)).toBe(1);
  expect(matchPosterFont(crop(wide, 3, 15, 195), 'خط', families)).toBe(0);
  expect(matchPosterFont(crop(wide, 20), 'خط', [...families].reverse())).toBe(1);
});

it('rejects missing or unusable input instead of defaulting to the first family', () => {
  for (const sample of [crop([]), crop(wide, 6, 81, 85), crop(['11111','11111','11111'])]) {
    expect(() => matchPosterFont(sample, 'خط', families)).toThrow(/كلمة/);
  }
  expect(() => matchPosterFont(crop(wide), '   ', families)).toThrow();
  expect(() => matchPosterFont(crop(wide), 'خط', [])).toThrow();
  expect(() => matchPosterFont(crop(wide), 'خط\nخط', families)).toThrow();
});
