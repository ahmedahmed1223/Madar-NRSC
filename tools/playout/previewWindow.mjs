import {frameRect} from './model.mjs';
import {t} from './language.mjs';

// Mirror the desk's already decoded pixels. A new private channel per window
// prevents late acknowledgements from reviving a closed or superseded PVW.
export function setupPreviewWindow({api,preview,still,selected,settings,button,say}) {
  const available=typeof api.previewWindow==='function' && typeof api.onPreviewClosed==='function';
  let current;
  function release(id) {
    if (!current || id!==current.id) return;
    clearTimeout(current.timer);
    clearTimeout(current.startup);
    current.events.abort();
    if (current.callback) preview.cancelVideoFrameCallback(current.callback);
    current.channel.close();
    current=null;
    button.setAttribute('aria-pressed','false');
  }
  function close(autoOnly=false) {
    if (!current || (autoOnly && !current.automatic)) return;
    release(current.id);
    api.previewWindow(null).catch(()=>{});
  }
  function failed(s) {
    if (current!==s) return;
    close();
    say(t('تعذّر فتح نافذة المعاينة.'));
  }
  function paint(s) {
    if (s!==current) return;
    s.timer=0;
    s.dirty=false;
    const row=selected();
    let source,width,height;
    if (row?.kind==='video' && !preview.hidden && !preview.error) {
      // Don't flash black during a seek. A new selection still clears the old frame.
      if (preview.seeking && row===s.row) return;
      if (preview.readyState>=2) {
        source=preview;
        width=preview.videoWidth;
        height=preview.videoHeight;
      }
    } else if (row?.kind==='image' && !still.hidden && still.complete) {
      source=still;
      width=still.naturalWidth;
      height=still.naturalHeight;
    }
    s.row=row;
    const scale=s.width/1920;
    const rect=source && frameRect(width,height,settings() || row);
    if (s.canvas.width!==s.width) {
      s.canvas.width=s.width;
      s.canvas.height=s.width*9/16;
    }
    const ctx=s.canvas.getContext('2d',{alpha:false});
    ctx.fillStyle='#000';
    ctx.fillRect(0,0,s.canvas.width,s.canvas.height);
    if (rect) ctx.drawImage(source,rect.x*scale,rect.y*scale,rect.w*scale,rect.h*scale);
    const frame=s.canvas.transferToImageBitmap();
    s.requested=false;
    s.next=performance.now()+40;
    try { s.channel.postMessage(frame); }
    finally { frame.close(); }
  }
  // Only the latest change matters. No frames queue behind a busy receiver,
  // and a paused decoder needs no polling.
  function schedule(s) {
    if (!s.requested || !s.dirty || s.timer) return;
    s.timer=setTimeout(()=>{
      try { paint(s); } catch { failed(s); }
    },Math.max(0,s.next-performance.now()));
  }
  function refresh() {
    if (!current) return;
    current.dirty=true;
    schedule(current);
  }
  function open(automatic=true) {
    if (!available || current) return false;
    try {
      const id=crypto.randomUUID();
      current={
        id, automatic, canvas:new OffscreenCanvas(1,1), events:new AbortController(),
        channel:new BroadcastChannel('pvw-'+id), dirty:true, next:0,
      };
      connect(current);
      return true;
    } catch {
      failed(current);
      return false;
    }
  }
  function connect(s) {
    button.setAttribute('aria-pressed','true');
    s.startup=setTimeout(()=>failed(s),10000);
    s.channel.onmessage=({data})=>{
      if (current!==s || ![960,1280,1920].includes(data?.width)) return;
      clearTimeout(s.startup);
      if (data.width!==s.width) s.dirty=true;
      s.width=data.width;
      if (data.request) s.requested=true;
      schedule(s);
    };
    s.channel.onmessageerror=()=>failed(s);
    const {signal}=s.events;
    for (const event of ['loadeddata','seeked','pause','emptied','error','resize','timeupdate'])
      preview.addEventListener(event,refresh,{signal});
    for (const event of ['load','error']) still.addEventListener(event,refresh,{signal});
    function nextFrame() {
      if (s!==current) return;
      refresh();
      s.callback=preview.requestVideoFrameCallback(nextFrame);
    }
    nextFrame();
    api.previewWindow(s.id,document.documentElement.dataset.pgm==='right')
      .then(ok=>{ if (!ok) failed(s); },()=>failed(s));
  }
  function toggle() {
    if (current) close();
    else open(false);
  }
  button.setAttribute('aria-pressed','false');
  if (available) {
    api.onPreviewClosed(release);
    button.onclick=toggle;
  }
  return {open,close,refresh,toggle};
}
