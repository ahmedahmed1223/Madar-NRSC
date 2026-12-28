import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { GraphicsCanvas } from '../../src/components/media/GraphicsCanvas';
import type { OgrafTemplateDocument } from '../../src/shared/ografTemplateDocument';
import type { OgrafEditorialFields } from '../../src/shared/ografEditorialFields';

type Template = { document: OgrafTemplateDocument; fields: OgrafEditorialFields };

function textValues(fields: OgrafEditorialFields, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Missing values');
  const values = Object.entries(input);
  if (fields.some(field => field.required && !Object.hasOwn(input, field.key))) throw Error('Missing field');
  return values.map(([key, text]) => {
    const field = fields.find(item => item.key === key);
    if (!field || typeof text !== 'string' || !text || text.length > 250 || text.trim() !== text ||
        /[\u0000-\u001f\u007f]/.test(text) || [...text].length < field.minLength || [...text].length > field.maxLength) {
      throw Error('Invalid field');
    }
    return { key, text };
  });
}

async function play(input: unknown, startedAt?: number) {
  const response = await fetch('template.json', { credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw Error('Missing document');
  // Only normalized documents and field definitions are served by the verifier.
  const { document: design, fields }: Template = await response.json();
  let values = textValues(fields, input);
  await Promise.all(design.layers.map(async layer => {
    if (layer.kind !== 'logo') return;
    const image = new Image();
    image.src = 'data:image/png;base64,' + layer.png;
    await image.decode();
  }));
  const container = document.getElementById('stage')!;
  const root = createRoot(container);
  // Each opaque iframe owns a different time origin. Rebase the preview
  // animation clock once, then keep running on the local monotonic clock.
  const start = startedAt === undefined ? performance.now() : startedAt - performance.timeOrigin;
  if (!Number.isFinite(start) || start > performance.now()) throw Error('Invalid preview clock');
  const end = Math.max(...design.layers.map(layer => layer.endMs));
  const boundaries = design.layers.flatMap(layer => [layer.startMs, layer.endMs, layer.endMs - (layer.exitMs ?? 0)])
    .sort((a, b) => a - b);
  let frame = 0, timer = 0, time = 0;
  const draw = () => flushSync(() => root.render(
    <GraphicsCanvas document={design} timeMs={time} values={values} animate transparent />,
  ));
  // Like Madar's native preview, hold the last frame and sleep between changes.
  // A text update reuses the mounted tree and the original animation clock.
  function tick() {
    time = Math.min(end - 1, Math.floor(performance.now() - start));
    draw();
    if (time >= end - 1) return;
    const moving = design.layers.some(layer => layer.startMs <= time && time < layer.endMs &&
      (layer.frames?.length || layer.kind === 'logo' && layer.clipMs ||
        layer.kind === 'text' && (layer.textMode === 'ticker' ||
          layer.textMode === 'words' && time < layer.startMs + (layer.textMs ?? 1500)) ||
        layer.entrance && time < layer.startMs + (layer.entranceMs ?? 320) ||
        layer.exit && time >= layer.endMs - (layer.exitMs ?? 0)));
    if (moving) frame = requestAnimationFrame(tick);
    else {
      const next = boundaries.find(ms => ms > time && ms < end);
      if (next !== undefined) timer = window.setTimeout(tick, next - time);
    }
  }
  function freeze() {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  }
  tick();
  return {
    startedAt: performance.timeOrigin + start,
    update(next: unknown) { values = textValues(fields, next); draw(); },
    async stop() {
      freeze();
      const visible = design.layers.filter(layer => layer.startMs <= time && time < layer.endMs);
      const rendered = container.firstElementChild!.children;
      await Promise.all(visible.map((layer, index) => {
        const target: Keyframe = { opacity: 0 };
        if (layer.exit === 'slideRight') target.translate = '100% 0';
        if (layer.exit === 'slideUp') target.translate = '0 -100%';
        if (layer.exit === 'reveal') target.clipPath = 'inset(0 0 0 100%)';
        return rendered[index].animate([{}, target], { duration: layer.exitMs ?? 320, fill: 'forwards',
          easing: layer.easing === 'linear' ? 'linear' : layer.easing === 'smooth' ? 'ease-in-out' : 'ease-out' }).finished;
      }));
    },
    dispose() { freeze(); root.unmount(); },
  };
}

function connect(event: MessageEvent) {
  if (event.source !== parent || event.origin !== document.body.dataset.host ||
      event.data !== 'madar.rehearsal' || !event.ports[0]) return;
  window.removeEventListener('message', connect);
  const port = event.ports[0];
  let current: Awaited<ReturnType<typeof play>> | undefined;
  let pending = false;
  window.addEventListener('pagehide', () => { port.close(); current?.dispose(); }, { once: true });
  port.onmessage = async ({ data }) => {
    const { action, values, id } = data ?? {};
    if (pending || typeof id !== 'string') return port.postMessage({ id, ok: false });
    pending = true;
    try {
      if (action === 'play' && !current) current = await play(values, data.start?.mode === 'preview' ? data.start.startedAt : undefined);
      else if (action === 'update' && current) current.update(values);
      else if (action === 'stop' && current) {
        await current.stop();
        current.dispose();
        current = undefined;
      } else throw Error('Invalid native command');
      port.postMessage({ id, action, ok: true, startedAt: current?.startedAt });
    } catch { port.postMessage({ id, ok: false }); }
    finally { pending = false; }
  };
}
window.addEventListener('message', connect);
