import { dataFromSchemaDefaults, mountOGrafGraphic } from './ograf-player.js';

// The frame has no cookies or shared origin. Only its creating controller receives this channel.
const { host, manifest } = document.body.dataset;
const manifestUrl = new URL(manifest, document.URL).href;
let player, defaults;
window.addEventListener('pagehide', () => { void player?.dispose().catch(() => {}); });
function connect(event) {
  if (event.source !== parent || event.origin !== host || event.data !== 'madar.rehearsal' || !event.ports[0]) return;
  window.removeEventListener('message', connect);
  const port = event.ports[0];
  port.onmessage = async ({ data: { action, values, id, firstStep } }) => {
    try {
      if (action === 'play' && !player) {
        const response = await fetch(manifestUrl, { credentials: 'omit', redirect: 'error' });
        if (!response.ok) throw Error();
        const graphic = await response.json();
        defaults = dataFromSchemaDefaults(graphic.schema) ?? {};
        const container = document.querySelector('#stage');
        player = await mountOGrafGraphic({ container, manifestUrl,
          renderCharacteristics: { accessToPublicInternet: false }, data: { ...defaults, ...values } });
        const { width, height } = player.renderCharacteristics.resolution;
        container.style.maxWidth = (100 * width / height) + 'vh';
        await player.play({ goto: firstStep ? 0 : (graphic.stepCount ?? 1) - 1, skipAnimation: false });
      } else if (action === 'next' && player) {
        await player.next();
      } else if (action === 'update' && player) {
        await player.update({ ...defaults, ...values });
      } else if (action === 'stop' && player) {
        await player.stop({ skipAnimation: false });
        await player.dispose();
        player = null;
      } else throw Error();
      port.postMessage({ id, action, ok: true });
    } catch { port.postMessage({ id, ok: false }); }
  };
}
window.addEventListener('message', connect);
