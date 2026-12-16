/* The opaque frame receives public stream URLs only. It cannot access the Madar session. */
const video = document.querySelector('video');
const playButton = document.querySelector('#play');
const pipButton = document.querySelector('#pip');
const parentOrigin = location.origin;
let engine;
let timeout;
let current;
let sequence = 0;
let progress;
let frozen = false;
function resetProgress() {
  progress = undefined;
  frozen = false;
}
function position() {
  return video.getVideoPlaybackQuality?.().totalVideoFrames ?? video.currentTime;
}
setInterval(() => {
  if (!current || !progress || video.paused) return;
  const now = Date.now();
  const elapsed = now - progress.at;
  const value = position();
  if (value !== progress.value) {
    progress = { at: now, value };
    if (frozen) status('playing', Math.round(elapsed / 1000));
    frozen = false;
  } else if (elapsed >= 15000 && !frozen) {
    frozen = true;
    clearTimeout(timeout);
    status('frozen');
  }
}, 1000);

function status(value, outage) {
  parent.postMessage({ kind: 'monitor-status', sequence, value, outage }, parentOrigin);
}

function fail() {
  resetProgress();
  clearTimeout(timeout);
  engine?.destroy();
  engine = undefined;
  video.pause();
  pipButton.hidden = true;
  status('error');
}

function pending(value) {
  if (frozen) return;
  clearTimeout(timeout);
  status(value);
  timeout = setTimeout(fail, 25000);
}

function play() {
  playButton.hidden = true;
  video.play().catch(error => {
    if (error.name !== 'NotAllowedError') return;
    clearTimeout(timeout);
    playButton.hidden = false;
    status('gesture');
  });
}

function stop() {
  resetProgress();
  clearTimeout(timeout);
  engine?.destroy();
  engine = undefined;
  video.removeAttribute('src');
  video.load();
  playButton.hidden = true;
  pipButton.hidden = true;
  current = undefined;
}

function start(url, format) {
  stop();
  current = url;
  pending('loading');
  if (format === 'hls' && !video.canPlayType('application/vnd.apple.mpegurl')) {
    if (!window.Hls?.isSupported()) {
      clearTimeout(timeout);
      status('unsupported');
      return;
    }
    engine = new window.Hls({ enableWorker: false, capLevelToPlayerSize: true, maxBufferLength: 12,
      fetchSetup: (context, params) => new Request(context.url, { ...params, credentials: 'omit' }) });
    engine.on(window.Hls.Events.ERROR, (_event, data) => { if (data.fatal) fail(); });
    engine.on(window.Hls.Events.MANIFEST_PARSED, play);
    engine.loadSource(url);
    engine.attachMedia(video);
    return;
  }
  video.crossOrigin = 'anonymous';
  video.src = url;
  play();
}

playButton.addEventListener('click', play);
pipButton.addEventListener('click', async () => {
  try {
    if (document.pictureInPictureElement === video) await document.exitPictureInPicture();
    else await video.requestPictureInPicture();
  } catch {
    // Display remains in the monitor if this browser disallows picture-in-picture.
    pipButton.hidden = true;
  }
});
video.addEventListener('enterpictureinpicture', () => pipButton.setAttribute('aria-pressed', 'true'));
video.addEventListener('leavepictureinpicture', () => pipButton.setAttribute('aria-pressed', 'false'));
video.addEventListener('pause', () => {
  if (!current || !progress || !video.paused || video.ended) return;
  resetProgress();
  clearTimeout(timeout);
  status('paused');
});
video.addEventListener('playing', () => {
  clearTimeout(timeout);
  if (frozen) return;
  progress ??= { at: Date.now(), value: position() };
  pipButton.hidden = !document.pictureInPictureEnabled || typeof video.requestPictureInPicture !== 'function';
  status('playing');
});
video.addEventListener('waiting', () => { if (current && !video.paused) pending('waiting'); });
video.addEventListener('stalled', () => { if (current && !video.paused) pending('waiting'); });
video.addEventListener('ended', () => { if (current) fail(); });
video.addEventListener('error', () => { if (current && video.error) fail(); });

window.addEventListener('message', event => {
  if (event.source !== parent || event.origin !== parentOrigin) return;
  if (event.data?.kind === 'monitor-ping') {
    parent.postMessage({ kind: 'monitor-ready' }, parentOrigin);
    return;
  }
  if (event.data?.kind !== 'monitor-command') return;
  const { url, format, muted, playing } = event.data;
  sequence = event.data.sequence;
  video.muted = muted !== false;
  if (!playing) {
    stop();
    status('idle');
    return;
  }
  if (typeof url !== 'string' || !url.startsWith('https://') || !['hls', 'video'].includes(format)) return;
  if (url !== current) start(url, format);
});

parent.postMessage({ kind: 'monitor-ready' }, parentOrigin);
