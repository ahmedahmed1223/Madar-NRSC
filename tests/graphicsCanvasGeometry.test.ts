import { describe, expect, it } from 'vitest';
import { transformGraphic } from '../src/components/media/GraphicsCanvas';
import { ografCanvasSizes } from '../src/shared/ografTemplateDocument';

const origin = { x: 81, y: 103, width: 300, height: 127 };
const canvas = ografCanvasSizes['16:9'];

describe('GraphicsCanvas layer transforms in document pixels', () => {
  it('keeps the opposite corner fixed even if the pointer crosses it', () => {
    expect(transformGraphic(origin, canvas, 'nw', 900, 900, true))
      .toEqual({ x: 380, y: 229, width: 1, height: 1 });
    expect(transformGraphic(origin, canvas, 'se', -900, -900))
      .toEqual({ x: 81, y: 103, width: 1, height: 1 });
  });

  it('snaps only the dragged axes and allows precise one-pixel keyboard adjustments', () => {
    expect(transformGraphic(origin, canvas, 'move', 25, 0, true)).toEqual({ ...origin, x: 100 });
    expect(transformGraphic(origin, canvas, 'move', 1, -1)).toEqual({ ...origin, x: 82, y: 102 });
    expect(transformGraphic(origin, canvas, 'w', -5, 100, true)).toEqual({ ...origin, x: 80, width: 301 });
    expect(transformGraphic(origin, canvas, 's', 80, 31, true)).toEqual({ ...origin, height: 157 });
    expect(transformGraphic(origin, canvas, 'ne', 40, -12, true)).toEqual({ x: 81, y: 100, width: 339, height: 130 });
  });

  it('constrains all handles and movement to the active canvas at both orientations', () => {
    for (const size of Object.values(ografCanvasSizes)) {
      for (const handle of ['move', 'n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'] as const) {
        for (const dx of [-9000, 9000]) for (const dy of [-9000, 9000]) {
          const result = transformGraphic(origin, size, handle, dx, dy, true)!;
          expect(result.x).toBeGreaterThanOrEqual(0);
          expect(result.y).toBeGreaterThanOrEqual(0);
          expect(result.width).toBeGreaterThan(0);
          expect(result.height).toBeGreaterThan(0);
          expect(result.x + result.width).toBeLessThanOrEqual(size.width);
          expect(result.y + result.height).toBeLessThanOrEqual(size.height);
        }
      }
    }
  });

  it('does not emit invalid geometry during incomplete numeric edits or canvas collapse', () => {
    expect(transformGraphic({ ...origin, width: NaN }, canvas, 'e', 1, 0)).toBeNull();
    expect(transformGraphic({ ...origin, height: 0 }, canvas, 's', 1, 0)).toBeNull();
    expect(transformGraphic({ ...origin, x: 1920 }, canvas, 'move', 0, 1)).toBeNull();
    expect(transformGraphic(origin, canvas, 'se', Infinity, 0)).toBeNull();
  });
});
