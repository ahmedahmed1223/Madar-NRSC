import type { OgrafTemplateLayer as Layer, GraphicEasing } from './ografTemplateDocument';

export function easeGraphic(t: number, easing?: GraphicEasing) {
  const p = Math.min(1, Math.max(0, t));
  return easing === 'smooth' ? p * p * (3 - 2 * p) : easing === 'linear' ? p : 1 - (1 - p) ** 3;
}

export function graphicPose(layer: Layer, time: number) {
  const duration = Math.max(1, layer.endMs - layer.startMs);
  const elapsed = time - layer.startMs;
  let point = { at: 0, x: layer.x, y: layer.y, opacity: layer.opacity ?? 100 };
  const percent = elapsed * 100 / duration;
  for (const next of layer.frames ?? []) {
    if (next.at <= percent) { point = next; continue; }
    const f = easeGraphic((percent - point.at) / (next.at - point.at), layer.easing);
    point = { at: percent, x: point.x + (next.x - point.x) * f, y: point.y + (next.y - point.y) * f,
      opacity: point.opacity + (next.opacity - point.opacity) * f };
    break;
  }
  const leaving = layer.exit && layer.exitMs && elapsed >= duration - layer.exitMs;
  const effect = leaving ? layer.exit : layer.entrance;
  const offset = leaving ? easeGraphic((elapsed - duration + layer.exitMs!) / layer.exitMs!, layer.easing)
    : layer.entrance ? 1 - easeGraphic(elapsed / Math.min(duration, layer.entranceMs || 320), layer.easing) : 0;
  return {
    x: point.x + (effect === 'slideRight' ? layer.width * offset : 0),
    y: point.y + (effect === 'slideUp' ? layer.height * offset * (leaving ? -1 : 1) : 0),
    opacity: (1 - offset) * point.opacity / 100, clip: effect === 'reveal' ? offset : 0,
  };
}
