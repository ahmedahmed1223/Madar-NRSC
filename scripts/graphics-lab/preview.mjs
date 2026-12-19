import { activeCaption } from './caption.mjs';

const media = document.querySelector('video');
const graphic = document.querySelector('#graphic');
const status = document.querySelector('#status');
const playButton = document.querySelector('#playback');
const position = document.querySelector('#seek');
const timecode = document.querySelector('#timecode');

function describeTime(seconds) {
  const total = Math.floor(seconds);
  return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
}

function updatePlaybackControls() {
  const ready = Number.isFinite(media.duration) && media.duration > 0 && !media.error;
  playButton.disabled = !ready;
  position.disabled = !ready;
  playButton.textContent = media.paused || media.ended ? 'تشغيل' : 'إيقاف مؤقت';
  if (!ready) return;
  position.max = String(media.duration);
  position.value = String(media.currentTime);
  timecode.value = describeTime(media.currentTime) + ' / ' + describeTime(media.duration);
  position.setAttribute('aria-valuetext', describeTime(media.currentTime));
}

playButton.addEventListener('click', () => {
  if (media.paused || media.ended) {
    void media.play().catch(() => setStatus('تعذّر تشغيل الفيديو. جرّب إعادة فتح المعاينة.', 'error'));
  } else media.pause();
});
position.addEventListener('input', () => { media.currentTime = position.valueAsNumber; });
for (const event of ['loadedmetadata', 'durationchange', 'timeupdate', 'play', 'pause', 'ended', 'error']) {
  media.addEventListener(event, updatePlaybackControls);
}


function setStatus(text, state) {
  status.textContent = text;
  status.dataset.state = state;
}

async function mountBuiltin(kind, data, renderCharacteristics) {
  const modules = {
    person: () => import('/builtins/person.mjs'),
    place: () => import('/builtins/place.mjs'),
    intro: () => import('/builtins/intro.mjs'),
    notice: () => import('/builtins/notice.mjs'),
  };
  if (!Object.hasOwn(modules, kind)) throw new Error('Unknown local template');
  const { default: ctor } = await modules[kind]();
  const tag = 'madar-local-' + kind;
  if (!customElements.get(tag)) customElements.define(tag, ctor);
  const stage = document.createElement('div');
  stage.className = 'builtin-stage';
  const element = document.createElement(tag);
  stage.append(element);
  graphic.replaceChildren(stage);
  const fit = () => { stage.style.transform = 'scale(' + graphic.clientWidth / 1920 + ')'; };
  const observer = new ResizeObserver(fit);
  observer.observe(graphic);
  fit();
  await element.load({ data, renderType: 'realtime', renderCharacteristics });
  return {
    update: (next, options) => element.updateAction({ data: next, ...options }),
    play: options => element.playAction(options),
    stop: options => element.stopAction(options),
    dispose: async () => { observer.disconnect(); await element.dispose(); stage.remove(); },
  };
}

async function openPreview() {
  const result = await fetch('/package.json');
  if (!result.ok) throw new Error('No complete cached package.');
  const { cues, revision, templates, templateId } = await result.json();
  const picker = document.querySelector('#template');
  const previewId = new URL(location.href).searchParams.get('previewTemplate');
  const template = templates.find(item => item.id === previewId)
    ?? templates.find(item => item.id === templateId)
    ?? templates.find(item => item.id === 'ogs.example') ?? templates[0];
  for (const option of templates) picker.add(new Option(option.label, option.id));
  picker.value = template.id;
  picker.disabled = false;
  picker.addEventListener('change', () => {
    const url = new URL(location.href);
    url.searchParams.set('previewTemplate', picker.value);
    location.assign(url);
  });
  const dataFor = cue => template.id === 'ogs.example'
    ? { liveTag: 'تجربة', headline: cue.title, location: cue.subtitle, breakingNews: false }
    : { title: cue.title, subtitle: cue.subtitle };
  const data = dataFor(cues[0] ?? { title: 'معاينة', subtitle: 'مدار' });
  const renderCharacteristics = { resolution: { width: 1920, height: 1080 }, frameRate: 50, accessToPublicInternet: false };
  const player = template.id === 'ogs.example'
    ? await (await import('/ograf/ograf-player.js')).mountOGrafGraphic({ container: graphic, manifestUrl: template.path, data, renderCharacteristics })
    : await mountBuiltin(template.kind, data, renderCharacteristics);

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
          await player.update(dataFor(cue), { skipAnimation: true });
          await player.play({ goto: template.step, skipAnimation: true });
        } else {
          await player.stop({ skipAnimation: true });
        }
        shown = cue;
        if (!closed && wanted === shown && shown) graphic.style.visibility = 'visible';
      }
    } catch {
      setStatus('تعذّر عرض قالب OGraf. اختر قالبًا آخر للمعاينة.', 'error');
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
  media.addEventListener('error', () => { setStatus('تعذّر فتح فيديو الحزمة المحلية. أعد فتح المعاينة بعد التحقق من الملف.', 'error'); });
  setStatus('نسخة المعاينة المحلية: ' + revision, 'ready');
  media.src = '/video/' + revision;
}

openPreview().catch(() => { setStatus('تعذّر فتح الحزمة المحلية. تحقّق من اكتمال النسخة والقالب ثم أعد فتح المعاينة.', 'error'); });
