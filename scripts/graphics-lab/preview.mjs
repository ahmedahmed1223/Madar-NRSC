import { mountOGrafGraphic } from '/ograf/ograf-player.js';
import { activeCaption } from './caption.mjs';

const media = document.querySelector('video');
const graphic = document.querySelector('#graphic');
const status = document.querySelector('#status');

async function openPreview() {
  const result = await fetch('/package.json');
  if (!result.ok) throw new Error('No complete cached package.');
  const { cues, revision, template } = await result.json();
  const player = await mountOGrafGraphic({
    container: graphic,
    manifestUrl: template,
    data: { liveTag: 'تجربة', headline: 'معاينة', location: 'مدار', breakingNews: false },
    renderCharacteristics: { resolution: { width: 1920, height: 1080 }, frameRate: 50, accessToPublicInternet: false },
  });

  let wanted = null;
  let shown = null;
  let draining = false;
  let closed = false;
  async function render() {
    if (draining || closed) return;
    draining = true;
    try {
      while (!closed && wanted !== shown) {
        const cue = wanted;
        graphic.style.visibility = 'hidden';
        if (cue) {
          await player.update({ headline: cue.title, location: cue.subtitle }, { skipAnimation: true });
          await player.play({ goto: 2, skipAnimation: true });
        } else {
          await player.stop({ skipAnimation: true });
        }
        shown = cue;
        if (!closed && wanted === shown && shown) graphic.style.visibility = 'visible';
      }
    } catch {
      status.textContent = 'تعذّر عرض قالب OGraf في المعاينة.';
      closed = true;
    } finally { draining = false; }
  }
  function draw() {
    if (closed) return;
    wanted = media.ended ? null : activeCaption(cues, Math.floor(media.currentTime * 1000));
    if (!wanted) graphic.style.visibility = 'hidden';
    void render();
  }
  for (const event of ['loadeddata', 'timeupdate', 'seeking', 'seeked', 'pause', 'ended']) {
    media.addEventListener(event, draw);
  }
  if ('requestVideoFrameCallback' in media) {
    const onFrame = () => {
      draw();
      if (!closed) media.requestVideoFrameCallback(onFrame);
    };
    media.requestVideoFrameCallback(onFrame);
  }
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    closed = true;
    void player.dispose().catch(() => {});
  });
  media.addEventListener('error', () => { status.textContent = 'تعذّر فتح فيديو الحزمة المحلية.'; });
  status.textContent = 'نسخة المعاينة المحلية: ' + revision;
  media.src = '/video/' + revision;
}

openPreview().catch(() => { status.textContent = 'تعذّر فتح الحزمة المحلية أو قالب OGraf المثبّت.'; });
