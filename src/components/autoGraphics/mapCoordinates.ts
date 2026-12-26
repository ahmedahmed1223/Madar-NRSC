import { z } from 'zod';

export const mapBounds = z.object({
  projection:z.enum(['flat','mercator']),
  north:z.number().min(-90).max(90),south:z.number().min(-90).max(90),
  west:z.number().min(-180).max(180),east:z.number().min(-180).max(180),
}).refine(b => b.north-b.south > 1e-8 && b.east-b.west > 1e-8 &&
  (b.projection === 'flat' || b.north <= 85.051129 && b.south >= -85.051129));
export type Bounds = z.infer<typeof mapBounds>;

export function coordinate(input:string) {
  const value = input.trim().replace(/[٠-٩۰-۹]/g,c => String(c.charCodeAt(0)&15)).replace(/[٫,]/g,'.').replace('−','-');
  return /^[+-]?\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
}

export function mapPoint(bounds:Bounds,latitude:number,longitude:number) {
  if (!mapBounds.safeParse(bounds).success || !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
    latitude > bounds.north || latitude < bounds.south || longitude > bounds.east || longitude < bounds.west) return;
  const ordinate = (degrees:number) => bounds.projection === 'flat' ? degrees : Math.asinh(Math.tan(degrees*Math.PI/180));
  return {
    x:(longitude-bounds.west)/(bounds.east-bounds.west),
    y:(ordinate(bounds.north)-ordinate(latitude))/(ordinate(bounds.north)-ordinate(bounds.south)),
  };
}
