// A short, seekable MediaSource window. No file paths enter the renderer.
function endpoint(src, action) {
  const url = new URL(src);
  if (!/^\/media\/[a-f0-9-]{36}$/.test(url.pathname) ||
      url.protocol !== 'madar-playout:' || url.host !== 'app') throw Error('Invalid media');
  return '/avi/' + url.pathname.slice(7) + '/' + action;
}
const mime = audio => 'video/mp4; codecs="avc1.42C028' + (audio ? ', mp4a.40.2' : '') + '"';

export async function inspectAvi(file, t) {
  try {
    const result = await fetch(endpoint(file.src, 'info'), {signal:AbortSignal.timeout(12000)});
    if (result.status === 503) return {...file,duration:0,avi:null,
      error:t('ثبّت FFmpeg من المتطلبات لتشغيل AVI مباشرة.')};
    if (!result.ok) throw Error('AVI probe');
    const {audio,duration} = await result.json();
    if (duration > 0 && Number.isFinite(duration) && MediaSource.isTypeSupported(mime(audio))) {
      return {...file,duration,avi:{audio,duration},error:''};
    }
  } catch { /* Report a short recommendation instead of process diagnostics. */ }
  return {...file,duration:0,avi:null,error:t('تعذّرت قراءة AVI. تحقّق من الملف والاتصال ثم أعد الربط.')};
}

export function attachAvi(el, src, info, start, signal) {
  if (signal.aborted) return;
  const ms = new MediaSource();
  const url = URL.createObjectURL(ms);
  let buffer, active, cursor = start, failed = false;
  function cleanup() {
    active?.abort();
    URL.revokeObjectURL(url);
  }
  function fail() {
    if (signal.aborted || failed) return;
    failed = true;
    cleanup();
    el.dispatchEvent(new Event('error'));
  }
  // Read only as fast as the deck needs data, even on pause or long holds.
  async function feed(position) {
    active?.abort();
    const owner = active = new AbortController();
    const stop = owner.signal;
    const offset = Math.max(0,position - .25);
    cursor = position;
    let reader;
    function update(action) {
      return new Promise((resolve,reject) => {
        function complete() {
          // The previous append may already have cleared updating while its
          // updateend was queued. It must not unlock a newer seek/removal.
          if (buffer.updating) return;
          stop.removeEventListener('abort',cancel);
          buffer.removeEventListener('updateend',complete);
          resolve();
        }
        function cancel() {
          buffer.removeEventListener('updateend',complete);
          reject(stop.reason);
        }
        stop.throwIfAborted();
        action();
        stop.addEventListener('abort',cancel,{once:true});
        buffer.addEventListener('updateend',complete);
      });
    }
    try {
      if (buffer.updating) await update(()=>{});
      stop.throwIfAborted();
      if (ms.readyState === 'open') buffer.abort();
      buffer.timestampOffset = offset;
      ms.duration = info.duration;
      const reply = await fetch(endpoint(src,'stream?start='+offset.toFixed(3)),{signal:stop});
      if (!reply.ok || !reply.body) throw Error('AVI stream');
      reader = reply.body.getReader();
      while (!stop.aborted) {
        const ranges = buffer.buffered;
        for (let i=0;i<ranges.length;i++) {
          if (ranges.start(i) <= cursor+.04 && ranges.end(i) > cursor) cursor = ranges.end(i);
        }
        const time = el.currentTime;
        // During a seek Chromium can defer eviction until the requested frame
        // arrives. Feed that frame first, then trim the old playback window.
        const ready = !el.seeking && el.readyState >= 2;
        if (ready && ranges.length && ranges.start(0) < time - 12) {
          await update(()=>buffer.remove(0,time-6));
          continue;
        }
        if (ready && ranges.length > 1 && ranges.start(ranges.length-1) > time + 12) {
          await update(()=>buffer.remove(time+10,info.duration+1));
          continue;
        }
        const ahead = Array.from({length:ranges.length},(_,i)=>i)
          .some(i=>ranges.start(i) <= time+.04 && ranges.end(i) > time+6);
        if (ahead) {
          await new Promise(resolve=>setTimeout(resolve,120));
          continue;
        }
        const part = await reader.read();
        stop.throwIfAborted();
        if (part.done) {
          if (ms.readyState === 'open') ms.endOfStream();
          break;
        }
        await update(()=>buffer.appendBuffer(part.value));
      }
    } catch {
      if (!stop.aborted) fail();
    } finally {
      await reader?.cancel().catch(()=>{});
    }
  }
  signal.addEventListener('abort',cleanup,{once:true});
  ms.addEventListener('sourceopen',()=>{
    try {
      buffer = ms.addSourceBuffer(mime(info.audio));
      buffer.addEventListener('error',fail,{signal});
      let target = start;
      el.addEventListener('seeking',()=>{
        const time = el.currentTime;
        const ranges = el.buffered;
        for (let i=0;i<ranges.length;i++) {
          // A second seek can land in leftover frames from an earlier request.
          // Keep the stream only if it will continue that same buffered range.
          if (time >= ranges.start(i) && time < ranges.end(i) &&
              cursor >= ranges.start(i) && cursor <= ranges.end(i)+.04) return;
        }
        if (Math.abs(target-time) < .04 && !ranges.length) return;
        target=time;
        void feed(time);
      },{signal});
      void feed(start);
    } catch { fail(); }
  },{once:true,signal});
  el.src = url;
  el.load();
}
