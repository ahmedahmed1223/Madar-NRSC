import { z } from 'zod';

const origin = z.string().url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search;
});
const destinations = z.array(z.strictObject({
  id: z.enum(['aqsa', 'plus']),
  stations: z.array(z.string().trim().min(1)).min(1),
  endpoint: origin,
  publicOrigin: origin.refine(value => value === new URL(value).origin),
  secret: z.string().trim().min(32),
  publish: z.boolean().default(false),
})).max(2);
export function parseNewsDestinations(value?: string) {
  if (!value) return [];
  try {
    const parsed = destinations.parse(JSON.parse(value));
    if (new Set(parsed.map(d => d.id)).size !== parsed.length) throw Error();
    return parsed;
  } catch {
    // Never surface environment values in a startup exception.
    throw Error('Invalid MADAR_NEWS_DESTINATIONS configuration');
  }
}
export type NewsDestination = z.infer<typeof destinations>[number];
