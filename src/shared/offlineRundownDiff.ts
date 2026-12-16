import type { OfflineAirPacket } from './offlineAir';

type Show = OfflineAirPacket['show'];

export function offlineRundownDiff(local: Show, server: Show) {
  const index = (show: Show) => new Map(show.segments.map(({ id, title, durationSeconds }, i) =>
    [id, { position: i + 1, title, durationSeconds }]));
  const before = index(local);
  const after = index(server);
  return Array.from(new Set([...before.keys(), ...after.keys()])).flatMap(id => {
    const from = before.get(id);
    const to = after.get(id);
    return from && to && from.position === to.position && from.durationSeconds === to.durationSeconds && from.title === to.title
      ? [] : [{ id, from, to }];
  });
}
