import type { OgrafTemplateLayer as Layer, GraphicEasing } from './ografTemplateDocument';

export function easeGraphic(t: number, easing?: GraphicEasing) {
  const p = Math.min(1, Math.max(0, t));
  return easing === 'smooth' ? p * p * (3 - 2 * p) : easing === 'linear' ? p : 1 - (1 - p) ** 3;
}

export function graphicPose(layer: Layer, time: number) {
  const duration = Math.max(1, layer.endMs - layer.startMs);
  const elapsed = time - layer.startMs;
  let point = { at: 0, x: layer.x, y: layer.y, opacity: layer.opacity ?? 100,
    scale: layer.scale ?? 100, rotation: layer.rotation ?? 0 };
  const percent = elapsed * 100 / duration;
  for (const frame of layer.frames ?? []) {
    const next = { ...frame, scale: frame.scale ?? point.scale, rotation: frame.rotation ?? point.rotation };
    if (next.at <= percent) { point = next; continue; }
    const f = easeGraphic((percent - point.at) / (next.at - point.at), layer.easing);
    point = { at: percent, x: point.x + (next.x - point.x) * f, y: point.y + (next.y - point.y) * f,
      opacity: point.opacity + (next.opacity - point.opacity) * f,
      scale: point.scale + (next.scale - point.scale) * f,
      rotation: point.rotation + (next.rotation - point.rotation) * f };
    break;
  }
  const leaving = layer.exit && layer.exitMs && elapsed >= duration - layer.exitMs;
  const effect = leaving ? layer.exit : layer.entrance;
  const offset = leaving ? easeGraphic((elapsed - duration + layer.exitMs!) / layer.exitMs!, layer.easing)
    : layer.entrance ? 1 - easeGraphic(elapsed / Math.min(duration, layer.entranceMs || 320), layer.easing) : 0;
  return {
    scale: point.scale, rotation: point.rotation,
    x: point.x + (effect === 'slideRight' ? layer.width * offset : 0),
    y: point.y + (effect === 'slideUp' ? layer.height * offset * (leaving ? -1 : 1) : 0),
    opacity: (1 - offset) * point.opacity / 100, clip: effect === 'reveal' ? offset : 0,
  };
}

export function graphicText(layer: Extract<Layer, { kind: 'text' }>, value: string, time?: number, now = new Date()) {
  const mode = layer.textMode;
  if (mode === 'clockLocal' || mode === 'clockUtc') {
    const parts = mode === 'clockLocal' ? [now.getHours(), now.getMinutes(), now.getSeconds()]
      : [now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds()];
    return { text: parts.map(n => String(n).padStart(2, '0')).join(':') };
  }
  const elapsed = Math.max(0, (time ?? layer.startMs) - layer.startMs);
  const span = Math.max(1, layer.endMs - layer.startMs);
  if (time !== undefined && mode === 'ticker') {
    const duration = layer.textMs || span;
    const progress = (elapsed % duration) / duration;
    return { text: value, ticker: layer.direction === 'rtl' ? progress : 1 - progress };
  }
  if (time !== undefined && mode === 'words') {
    const duration = layer.textMs || Math.min(span, 1500);
    if (elapsed < duration) {
      const words = value.trim().split(/\s+/u);
      return { text: words.slice(0, 1 + Math.floor(elapsed * words.length / duration)).join(' ') };
    }
  }
  return { text: value };
}
