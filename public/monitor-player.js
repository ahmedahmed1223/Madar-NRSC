/* The opaque frame receives public stream URLs only. It cannot access the Madar session. */
const video = document.querySelector('video');
const playButton = document.querySelector('button');
const parentOrigin = location.origin;
let engine;
let timeout;
let current;
let sequence = 0;

function status(value) {
  parent.postMessage({ kind: 'monitor-status', sequence, value }, parentOrigin);
}

function fail() {
  clearTimeout(timeout);
  engine?.destroy();
  engine = undefined;
  video.pause();
  status('error');
}

function pending(value) {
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
  clearTimeout(timeout);
  engine?.destroy();
  engine = undefined;
  video.removeAttribute('src');
  video.load();
  playButton.hidden = true;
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
video.addEventListener('playing', () => {
  clearTimeout(timeout);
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
