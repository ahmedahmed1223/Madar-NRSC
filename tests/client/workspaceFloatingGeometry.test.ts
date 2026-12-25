import { describe, expect, it } from 'vitest';
import { placeWorkspaceDock } from '../../src/components/layout/workspaceFloatingGeometry';

const area = { left: 12, top: 100, right: 308, bottom: 560 };
describe('Midone floating workspace geometry', () => {
  it('protects actual header, navigation and rail bounds even for out-of-range coordinates', () => {
    expect(placeWorkspaceDock({ x: -99, y: -99, width: 44, height: 44 }, area)).toEqual({ x: 12, y: 100 });
    expect(placeWorkspaceDock({ x: 999, y: 999, width: 44, height: 44 }, area)).toEqual({ x: 264, y: 516 });
  });
  it('finds a nearby collision-free location beside both movable controls', () => {
    const others = [{ x: 12, y: 100, width: 46, height: 46 }, { x: 12, y: 150, width: 132, height: 44 }];
    const p = placeWorkspaceDock({ x: 12, y: 100, width: 44, height: 44 }, area, others);
    expect(p).toEqual({ x: 62, y: 100 });
  });
  it('keeps the requested location when two tools do not overlap', () => {
    expect(placeWorkspaceDock({ x: 196, y: 380, width: 44, height: 44 }, area, [{ x: 50, y: 100, width: 46, height: 46 }])).toEqual({ x: 196, y: 380 });
  });
});
