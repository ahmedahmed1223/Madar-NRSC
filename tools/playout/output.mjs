import {createAudioDesk} from './mixAudio.mjs';
import {createMixer} from './mixEngine.mjs';
import {durations,overlap,paintMix,ramp} from './mixTransition.mjs';
import { frameRect, validScale } from './model.mjs';

(() => {
  const bridge = window.engine;
  const screen = document.querySelector('canvas');
  const ctx = screen.getContext('2d', { alpha: false });
  const thumb = document.createElement('canvas');
  thumb.width = 320;
  thumb.height = 180;
  const small = thumb.getContext('2d', { alpha: false });
  const black = thumb.toDataURL('image/jpeg', .72);
  let thumbnail = black, encoding = false, revision = 0, lastPicture = -1;
  let current, cue, following = [], state = 'idle', message = '', muted = true;
  let studioTake = 0, trimResult;
  let audio, main, bedBus, master, bed, logo, recording, audioDesk;
  let fade, frozenByMixer;
  const mixer = createMixer({
    sound,context:()=>audio,desk:()=>audioDesk,notice:text=>{message=text;},
    available:()=>!!current && state!=='error',
    hold:()=>{
      if(state!=='playing')return;
      frozenByMixer=current;
      current.offset=position();state='paused';
      clearTimeout(current.endTimer);current.el.pause?.();
    },
    resume:()=>{
      if(frozenByMixer && frozenByMixer===current && state==='paused')begin(current);
      frozenByMixer=null;
    },
  });
  let graphicsImage, graphicsSession, graphicsAt=0, graphicsTicket=0;
  function forgetGraphics(){
    graphicsTicket++;
    graphicsImage?.close();
    graphicsImage=null;
    graphicsSession=null;
    draw();
    report();
  }
  async function graphicsFrame(cmd){
    if(!cmd.session)return forgetGraphics();
    graphicsAt=performance.now();
    if(!cmd.bytes)return;
    const ticket=++graphicsTicket;
    try{
      const image=await createImageBitmap(new Blob([cmd.bytes],{type:'image/png'}));
      if(ticket!==graphicsTicket){image.close();return;}
      if(image.width!==1920||image.height!==1080){image.close();forgetGraphics();return;}
      graphicsImage?.close();
      graphicsSession=cmd.session;
      graphicsImage=image;
      draw();
      report();
    }catch{if(ticket===graphicsTicket)forgetGraphics();}
  }
  let meters=[];
  const peak = ({node,samples}) => {
    node.getFloatTimeDomainData(samples);
    let v=0;
    for(const x of samples)v=Math.max(v,Math.abs(x));
    return Math.max(-72,20*Math.log10(v));
  };
  const emptyOverlay = () => ({title:'', subtitle:'', logo:'', visible:false});
  const mix = { mainGain: 1, bedGain: .25, bedSrc: '', overlay: emptyOverlay() };
  const clamp = (n, min, max) => Math.max(min, Math.min(n, max));

  function source(src) {
    if (typeof src !== 'string' || !src) return '';
    try {
      const url = new URL(src);
      if (url.protocol === location.protocol && url.host === location.host &&
          !url.username && !url.password && !url.search && !url.hash && /^\/media\/[\w-]+$/.test(url.pathname)) return url.href;
    } catch { /* Reject unregistered or missing local media. */ }
    return '';
  }

  function position() {
    if (!current) return 0;
    const { row, el, started, offset } = current;
    if (state === 'held') return row.outSec;
    const value = row.kind === 'image' ? offset + (state === 'playing' ? (performance.now() - started) / 1000 : 0) : el.currentTime;
    return clamp(value, row.inSec, row.outSec);
  }

  const scheduledTail = () => !!(cue && !cue.auto ? cue.row : current?.row)?.scheduledId;
  function repeatPass(deck) {
    const marker = deck?.row.range;
    return marker && !deck.segment?.exiting && (marker.count === 0 || deck.pass < marker.count);
  }
  function effectiveEnd(deck) {
    return repeatPass(deck) ? 'next' : deck?.row.end;
  }
  function reportedRange(deck) {
    const marker = deck?.row.range;
    if (marker) return { ...marker, pass:deck.pass, exiting:!!deck.segment?.exiting };
  }
  function abandonRange(deck) {
    if (!deck?.row.range) return;
    // The deck owns its row. Leave the original cuts and editor list intact.
    delete deck.row.range;
    deck.segment = undefined;
  }
  function preloadNext(deck) {
    const marker = deck.row.range;
    if (marker) {
      const { clips } = deck.segment;
      if (marker.index + 1 < marker.size)
        return prepare(clips[marker.index+1], true, false, deck.segment, deck.pass);
      if (repeatPass(deck)) return prepare(clips[0], true, false, deck.segment, deck.pass+1);
    }
    prepare(following.shift(), true);
  }
  function exitRange(cmd) {
    if (!['playing','paused'].includes(state) || !repeatPass(current) ||
        current.row.range.id !== cmd.id || current.pass !== cmd.pass ||
        !cue?.auto || cue.taking || cue.segment !== current.segment) return;
    current.segment.exiting = true;
    // If we have already prepared a wrap, revoke its token and load the
    // original tail exactly once. An earlier exit keeps this pass intact.
    if (cue.pass !== current.pass) preloadNext(current);
    else report();
  }
  function mayOverrideEnd() {
    return !!current && ['playing','paused'].includes(state) && current.row.end !== 'loop' &&
      !current.row.range && !current.row.scheduledId && !scheduledTail() && cue?.status === 'ready' && !cue.taking;
  }
  function autoTake() {
    if (mixer.detached() || mixer.switching() || !current || cue?.status !== 'ready' || cue.taking) return false;
    const end = effectiveEnd(current);
    return cue.autoTake ?? (end === 'cue' || (end === 'next' && cue.auto));
  }

  function mayTrimLive(outSec = current?.row.outSec) {
    if (!current || !['playing','paused'].includes(state) || current.scheduled || current.rangeCut ||
        current.row.end === 'loop' || cue?.taking || (cue?.immediate && cue.status === 'loading')) return false;
    const {row,el} = current;
    if (!['audio','video'].includes(row.kind) || !Number.isFinite(el.duration) || el.ended || el.error) return false;
    // Use decoder time rather than the last desk snapshot. A late extension
    // must not revive a cut that the end timer has already committed to TAKE.
    const earliest = Math.max(row.inSec,el.currentTime) + .5;
    return row.outSec >= earliest && Number.isFinite(outSec) && outSec >= earliest && outSec <= el.duration;
  }
  function trimLive({id,take,expectedOut,outSec,requestId}) {
    const ok = !!current && id === current.row.id && take === studioTake &&
      expectedOut === current.row.outSec && mayTrimLive(outSec);
    trimResult = {requestId,ok};
    if (ok) {
      // Only the playing deck owns this copy. Leave the playlist, second
      // decoder, CUE token, playback position and studio take untouched.
      current.row.outSec = outSec;
      if (state === 'playing') startClock(current);
    }
    report();
  }

  function report() {
    try {
      bridge.report({ state, currentId: current?.row.id ?? null, position: position(),
        currentIn: current?.row.inSec, currentOut: current?.row.outSec, mayTrimLive:mayTrimLive(), trimResult,
        studioTake, studioCurrent: current?.row.sync, studioNext: cue?.status === 'ready' ? cue.row.sync : undefined,
        cueId: cue?.row.id ?? null, cueAuto: !!cue?.auto, cueState: cue?.status ?? 'empty', muted, thumbnail,
        cueToken: cue?.status === 'ready' && !cue.taking ? cue.cueToken : null,
        taking: cue?.status === 'loading' ? cue.immediate : !!cue?.taking && cue.status === 'ready',
        graphicsLinked: !!graphicsSession, scheduledTail: scheduledTail(),
        scheduledId: current?.row.scheduledId, currentEnd: effectiveEnd(current), cueEnd: effectiveEnd(cue),
        currentRange: reportedRange(current), cueRange: reportedRange(cue),
        mayOverrideEnd: mayOverrideEnd(), autoTake: autoTake() && ['playing','paused'].includes(state),
        mixer:mixer.report(),audioDesk:audioDesk?.report(),
        transitionActive:!!fade,
        message: message || cue?.error || '', meters:meters.map(peak), mix: { ...mix, overlay: { ...mix.overlay } } });
    } catch { /* The control window can be closed and attached again. */ }
  }

  function snapshot() {
    if (encoding || lastPicture === revision) return;
    encoding = true;
    const captured = revision;
    small.drawImage(screen, 0, 0, thumb.width, thumb.height);
    thumb.toBlob(blob => {
      if (!blob) { encoding = false; return; }
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string' && lastPicture <= captured) {
          thumbnail = reader.result;
          lastPicture = captured;
        }
        encoding = false;
      };
      reader.readAsDataURL(blob);
    }, 'image/jpeg', .74);
  }

  function contain(el, x, y, w, h) {
    const width = el.videoWidth || el.naturalWidth, height = el.videoHeight || el.naturalHeight;
    if (!width || !height) return;
    const scale = Math.min(w / width, h / height);
    ctx.drawImage(el, x + (w - width * scale) / 2, y + (h - height * scale) / 2, width * scale, height * scale);
  }

  function graphics() {
    const { title, subtitle, visible } = mix.overlay;
    if (!visible) return;
    if (logo?.complete) contain(logo, 1550, 65, 268, 136);
    if (!title && !subtitle) return;
    ctx.save();
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const font = ' "Segoe UI", Tahoma, Arial, sans-serif';
    ctx.font = '700 61px' + font;
    const headline = ctx.measureText(title || subtitle).width;
    ctx.font = '400 39px' + font;
    const width = clamp(Math.max(headline, ctx.measureText(subtitle).width) + 130, 670, 1640);
    const both = title && subtitle;
    const right = 1816, left = right - width, top = both ? 796 : 855;
    const shade = ctx.createLinearGradient(left, 0, right, 0);
    shade.addColorStop(0, 'rgba(5,18,34,.9)');
    shade.addColorStop(1, 'rgba(10,34,49,.98)');
    ctx.fillStyle = shade;
    ctx.fillRect(left, top, width, 983 - top);
    ctx.fillStyle = '#39e2c0';
    ctx.fillRect(right - 12, top, 12, 983 - top);
    ctx.fillRect(left, 979, 160, 4);
    ctx.fillStyle = '#f7fbff';
    ctx.font = '700 61px' + font;
    ctx.fillText(title || subtitle, right - 57, top + 60, width - 107);
    if (both) {
      ctx.fillStyle = '#bcdfeb';
      ctx.font = '400 39px' + font;
      ctx.fillText(subtitle, right - 57, top + 133, width - 107);
    }
    ctx.restore();
  }

  function paint(target,deck) {
    target.fillStyle='#000';target.fillRect(0,0,1920,1080);
    if (!deck || deck.row.kind==='audio' || (deck===current && state==='error')) return;
    const {el,row}=deck;
    const rect=frameRect(el.videoWidth || el.naturalWidth,el.videoHeight || el.naturalHeight,row);
    if (rect) target.drawImage(el,rect.x,rect.y,rect.w,rect.h);
  }
  function endFade() {
    if(!fade)return;
    release(fade.from);
    fade=undefined;
    if(current?.gain){
      current.gain.gain.cancelScheduledValues(audio.currentTime);
      current.gain.gain.setValueAtTime(1,audio.currentTime);
    }
  }
  function draw() {
    const now=performance.now();
    if(fade && now-fade.at>=fade.fx.totalMs)endFade();
    // Hold on the last good picture while a trim seek resolves.
    if (current?.row.kind === 'video' && state !== 'error' &&
        (current.el.seeking || (state === 'playing' && current.el.currentTime >= current.row.outSec)) && !mixer.busy()) return;
    if(!mixer.busy() && !fade)paint(ctx,current);
    else mixer.draw(ctx,target=>{
      if(!fade)return paint(target,current);
      if(fade.from.el.currentTime>=fade.from.row.outSec && !fade.from.el.paused){
        fade.from.el.pause();
        fade.from.el.currentTime=Math.max(fade.from.row.inSec,fade.from.row.outSec-.001);
      }
      const p=fade.fx.videoMs?(now-fade.at)/fade.fx.videoMs:1;
      // Blend the complete incoming frame as one opaque layer including pillarboxes.
      if(p>=1)return paint(target,current);
      const next=fade.buffer;
      paint(next,current);
      paintMix(target,fade.fx.video,p,()=>paint(target,fade.from),()=>target.drawImage(next.canvas,0,0));
    },now);
    graphics();
    if(graphicsImage)ctx.drawImage(graphicsImage,0,0);
    revision++;
  }

  // Only the two active buses feed the monitor and, on demand, the recorder.
  function sound() {
    if (!audio) {
      audio = new AudioContext({sampleRate:48000});
      main = audio.createGain();
      bedBus = audio.createGain();
      master = audio.createGain();
      main.gain.value = mix.mainGain;
      bedBus.gain.value = mix.bedGain;
      master.gain.value = muted ? 0 : 1;
      audioDesk=createAudioDesk(audio,{main,bed:bedBus,master});
      const split=audio.createChannelSplitter(2);
      master.connect(split);
      meters=[0,1].map(channel=>{
        const node=audio.createAnalyser();
        node.fftSize=4096;
        split.connect(node,channel);
        return {node,samples:new Float32Array(node.fftSize)};
      });
    }
    if (audio.state === 'suspended') void audio.resume().catch(() => {});
  }

  // Chromium can retain each MediaElementAudioSourceNode and its element for
  // the entire lifetime of the audio context, even after disconnect(). Reuse
  // only the decoder pair, never a deck, token, timer, or listener. PGM and
  // CUE need two slots per kind; the sound bed uses at most one more audio.
  const idlePlayers = {audio:[], video:[]};
  function player(kind) {
    return idlePlayers[kind].pop() ?? {el:document.createElement(kind)};
  }
  function release(deck) {
    if (!deck || deck.abort.signal.aborted) return;
    deck.abort.abort();
    clearTimeout(deck.timeout);
    clearTimeout(deck.endTimer);
    deck.node?.disconnect();
    deck.gain?.disconnect();
    if (deck.el instanceof HTMLMediaElement) {
      const {el,node} = deck;
      el.pause();
      el.muted = true;
      el.loop = false;
      el.removeAttribute('src');
      el.load();
      idlePlayers[el.localName].push({el,node});
    } else deck.el?.removeAttribute('src');
  }

  function setBed(src) {
    release(bed);
    bed = null;
    mix.bedSrc = '';
    if (src) {
      const address = source(src);
      if (!address) { message = 'مصدر صوت الخلفية غير متاح محليًا.'; report(); return; }
      sound();
      const {el,node} = player('audio');
      const track = bed = { el, abort: new AbortController(), node: node ?? audio.createMediaElementSource(el) };
      track.node.connect(bedBus);
      el.muted = false;
      track.el.loop = true;
      const fail = () => {
        if (track !== bed) return;
        message = 'تعذّر تشغيل صوت الخلفية.';
        setBed('');
      };
      el.addEventListener('error', fail, {signal:track.abort.signal});
      mix.bedSrc = address;
      el.src = address;
      el.play().catch(fail);
    }
    report();
  }

  function setOverlay(cmd) {
    const text = value => typeof value === 'string' ? value.trim().slice(0,240) : '';
    const overlay = mix.overlay = { visible: cmd.visible === true, title: text(cmd.title),
      subtitle: text(cmd.subtitle), logo: source(cmd.logo) };
    if (cmd.logo && !overlay.logo) message = 'الشعار غير متاح محليًا.';
    if (logo?.src !== overlay.logo) {
      logo = null;
      if (overlay.logo) {
        const image = logo = new Image();
        image.onload = () => { if (logo === image) draw(); };
        image.onerror = () => {
          if (logo !== image) return;
          logo = null;
          mix.overlay.logo = '';
          message = 'تعذّر تحميل الشعار.';
          draw();
          report();
        };
        image.src = overlay.logo;
      }
    }
    draw();
    report();
  }

  function failCue(deck, reason) {
    if (deck !== cue) return;
    if (deck.row.range || current?.row.range) {
      abandonRange(current);
      abandonRange(deck);
      following = [];
    }
    release(deck);
    deck.status = 'error';
    deck.error = reason;
    message = '';
    report();
  }

  function prepare(row, auto = false, immediate = false, segment, pass = 1, {scheduled, manualTake} = {}) {
    release(cue);
    cue = null;
    if (!row && auto) { report(); return; }
    const deck = cue = { row: { ...row }, status: 'loading', auto, immediate, segment, pass,
      scheduled:!!(scheduled || (auto && current?.scheduled) || row?.scheduledId), rangeCut:!!row?.range,
      autoTake:manualTake ? false : undefined,
      cueToken:crypto.randomUUID(), abort: new AbortController() };
    const src = source(row?.src);
    if (!src || !row?.id) return failCue(deck,'ملف المادة غير موجود أو غير مسجّل على هذا الجهاز.');
    const {kind, inSec, outSec, end} = row;
    if (!['video','audio','image'].includes(kind) || !validScale(row) || !['next','hold','loop','cue'].includes(end) ||
        !Number.isFinite(inSec) || !Number.isFinite(outSec) || inSec < 0 || outSec <= inSec) {
      return failCue(deck,'راجع نوع المادة ونقطتي الدخول والخروج.');
    }
    const options = { signal: deck.abort.signal };
    if (kind === 'image') deck.el = new Image();
    else Object.assign(deck,player(kind));
    const el = deck.el;
    const ready = () => {
      if (deck !== cue || deck.status !== 'loading') return;
      clearTimeout(deck.timeout);
      deck.status = 'ready';
      if (immediate) take(row.id,deck.cueToken);
      else report();
    };
    deck.timeout = setTimeout(() => failCue(deck,'انتهت مهلة تجهيز المادة. أعد المحاولة.'),15000);
    el.addEventListener('error', () => {
      if (deck === current) failedPlayback(deck);
      else failCue(deck,'تعذّر تشغيل الملف. تحقق من سلامته وترميزه.');
    }, options);
    if (kind === 'image') {
      el.src = src;
      el.decode().then(ready, () => failCue(deck,'تعذّر قراءة الصورة.'));
    } else {
      el.preload = 'auto';
      el.muted = true;
      el.playsInline = true;
      let sought = false;
      const check = () => {
        if (deck !== cue || deck.status !== 'loading' || !sought || el.seeking || el.readyState < 2) return;
        if (Math.abs(el.currentTime - inSec) > .06) return failCue(deck,'تعذّر الوصول إلى نقطة الدخول.');
        ready();
      };
      el.addEventListener('loadedmetadata', () => {
        if (!Number.isFinite(el.duration) || inSec >= el.duration || outSec > el.duration + .08 ||
            (kind === 'video' && !el.videoWidth)) return failCue(deck,'نطاق المقطع خارج مدة الملف أو لا توجد صورة فيديو.');
        deck.row.outSec = Math.min(outSec, el.duration);
        sought = true;
        if (inSec) el.currentTime = inSec;
        check();
      }, options);
      for (const name of ['loadeddata','seeked','canplay']) el.addEventListener(name, check, options);
      el.addEventListener('ended', () => {
        if (current === deck && state === 'playing' && el.ended) atEnd(deck);
      }, options);
      el.addEventListener('seeked', () => { if (current === deck) draw(); }, options);
      if (kind === 'video' && row.avi) {
        import('./avi.mjs').then(({attachAvi})=>{
          attachAvi(el,src,row.avi,inSec,options.signal);
        }).catch(()=>{if (!options.signal.aborted) el.dispatchEvent(new Event('error'));});
      } else {
        el.src = src;
        el.load();
      }
    }
    report();
  }

  function failedPlayback(deck) {
    if (current !== deck) return;
    if (deck.row.range) {
      abandonRange(deck);
      release(cue);
      cue = null;
      following = [];
    }
    clearTimeout(deck.endTimer);
    deck.el.pause();
    state = 'error';
    message = 'توقف الملف أثناء التشغيل. جهّز مادة بديلة.';
    draw();
    report();
  }

  function startClock(deck) {
    clearTimeout(deck.endTimer);
    if (current !== deck || state !== 'playing') return;
    const left = deck.row.outSec - position();
    if (left <= 0) return atEnd(deck);
    const lead=autoTake()?overlap(deck.row,cue.row):0;
    if(lead>0 && left<=lead && !mixer.switching()){
      take(cue.row.id,cue.cueToken);
      if(deck!==current)return;
    }
    deck.endTimer = setTimeout(() => startClock(deck), clamp((lead<left?left-lead:left) * 1000, 4, 100));
  }

  function begin(deck) {
    const token = deck.token = {};
    state = 'playing';
    deck.started = performance.now();
    if (deck.row.kind !== 'image' && deck.el.paused) {
      deck.el.play().catch(() => {
        if (deck.token === token && state === 'playing') failedPlayback(deck);
      });
    }
    startClock(deck);
    report();
  }

  function atEnd(deck) {
    if (current !== deck || state !== 'playing') return;
    clearTimeout(deck.endTimer);
    const { row, el } = deck;
    const media = row.kind !== 'image';
    if (row.end === 'loop' && !mixer.switching() && !mixer.detached()) {
      if (media) el.currentTime = row.inSec;
      deck.offset = row.inSec;
      begin(deck);
      return;
    }
    state = 'held';
    if (media) {
      el.pause();
      // Seek just inside the exclusive trim boundary, not to the first
      // frame of the following shot. Keep the reported position at OUT.
      el.currentTime = Math.max(row.inSec, row.outSec - .001);
    }
    if (autoTake()) { take(cue.row.id,cue.cueToken); return; }
    if (effectiveEnd(deck) === 'next' || row.end === 'cue') {
      message = cue?.status === 'ready'
        ? 'ثُبّتت اللقطة الأخيرة. اضغط TAKE لنقل التجهيز اليدوي.'
        : cue?.error || 'المادة التالية غير جاهزة. ثُبّتت اللقطة الأخيرة حتى تأخذ المادة يدويًا.';
    }
    report();
  }

  function take(id,cueToken) {
    const deck = cue;
    if (!deck || deck.row.id !== id || deck.status !== 'ready') {
      message = deck?.error || 'المادة المطلوبة غير جاهزة للعرض.';
      report();
      return;
    }
    if (deck.taking) return;
    if (deck.cueToken !== cueToken) {
      message = 'تغيّر التجهيز. راجع المادة المجهّزة قبل نقلها.';
      report();
      return;
    }
    if (!mixer.canLoad(deck.row.scene)) {
      // Do not overwrite a manually mixed show or run a shot with an offline guest.
      if (current && state==='playing')cue.autoTake=false;
      message='راجع مشهد الصف ومصادره أو عُد للقائمة قبل النقل.';
      report();return;
    }
    deck.taking = true;
    const commit = () => {
      if (deck !== cue || deck.status !== 'ready') return;
      clearTimeout(deck.timeout);
      if (!mixer.canLoad(deck.row.scene)) return failCue(deck,'فقد المشهد مصدرًا أثناء التجهيز.');
      // Keep the preceding source intact until the silent candidate starts.
      endFade();
      if (deck.node) {
        deck.gain=audio.createGain();
        deck.node.connect(deck.gain);deck.gain.connect(main);
      }
      const ms=overlap(current?.row,deck.row)*1000;
      if (ms && state!=='error') {
        const fx=durations(deck.row.transition);
        clearTimeout(current.endTimer);
        const buffer=document.createElement('canvas');
        buffer.width=1920;buffer.height=1080;
        fade={from:current,fx,at:performance.now(),buffer:buffer.getContext('2d',{alpha:false})};
        if(current.gain)ramp(current.gain.gain,audio.currentTime,fx.audio,fx.audioMs,false);
        if(deck.gain)ramp(deck.gain.gain,audio.currentTime,fx.audio,fx.audioMs,true);
      } else release(current);
      current = deck;
      studioTake++;
      cue = null;
      if (deck.row.range && !deck.segment) {
        // cleanCommand has validated the entire run. Consume the group once,
        // retain a single copy, and leave the remaining playlist queued.
        const clips = following.splice(0,deck.row.range.size-1);
        clips.unshift(deck.row);
        deck.segment = { clips, exiting:false };
      }
      if (deck.node) deck.el.muted = false;
      deck.offset = deck.row.inSec;
      message = '';
      mixer.load(deck.row.scene);
      begin(deck);
      // Start preloading before painting and encoding the desk thumbnail.
      // Short slides can otherwise lose a large fraction of their cue window.
      preloadNext(deck);
      draw();
      snapshot();
    };
    if (deck.row.kind === 'image') { commit(); return; }
    report();
    sound();
    deck.node ??= audio.createMediaElementSource(deck.el);
    deck.timeout = setTimeout(() => failCue(deck,'انتهت مهلة بدء المادة الجديدة.'),10000);
    deck.el.play().then(commit, () => failCue(deck,'تعذّر بدء المادة الجديدة. راجع الملف ثم أعد تجهيزه.'));
  }

  function stop() {
    frozenByMixer=null;
    mixer.stop();
    endFade();
    release(current);
    current = null;
    release(cue);
    cue = null;
    following = [];
    state = 'idle';
    release(bed);
    bed = logo = null;
    mix.bedSrc = '';
    mix.overlay = emptyOverlay();
    forgetGraphics();
    message = '';
    draw();
    thumbnail = black;
    lastPicture = revision;
    report();
  }

  // Keep a continuous stereo track, even on silent slides. Only one recorder
  // owns a stream and its ordered, bounded delivery queue at any time.
  const streamFailure = 'توقف التسجيل. تحقق من اتصال المرمّز وسرعة استقبال البيانات.';
  function closeStream(job, failed = false) {
    if (recording !== job) return;
    recording = null;
    clearInterval(job.captureTimer);
    if (job.recorder?.state !== 'inactive') job.recorder?.stop();
    job.stream?.getTracks().forEach(track => track.stop());
    if (job.dest) master.disconnect(job.dest);
    job.silence?.stop();
    if (failed) {
      message = streamFailure;
      report();
    }
  }

  function stream(cmd) {
    if (!cmd.value) {
      if (recording && cmd.session === recording.session) closeStream(recording);
      return;
    }
    if (!cmd.session || recording?.session === cmd.session) return;
    if (recording) closeStream(recording);
    const job = recording = {session:cmd.session, pending:0, chain:Promise.resolve()};
    try {
      sound();
      const mimeType = ['video/webm;codecs=vp8,opus','video/webm;codecs=vp9,opus']
        .find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw Error('codec');
      // Avoid racing a second 25 Hz canvas clock against the mixer.
      const manual = cmd.lowLatency === true &&
        typeof globalThis.CanvasCaptureMediaStreamTrack?.prototype.requestFrame === 'function';
      job.stream = screen.captureStream(manual ? 0 : 25);
      if (manual) job.capture = job.stream.getVideoTracks()[0];
      job.dest = audio.createMediaStreamDestination();
      master.connect(job.dest);
      job.silence = audio.createConstantSource();
      job.silence.offset.value = 0;
      job.silence.connect(job.dest);
      job.silence.start();
      job.stream.addTrack(job.dest.stream.getAudioTracks()[0]);
      const recorder = job.recorder = new MediaRecorder(job.stream,
        {mimeType,videoBitsPerSecond:6500000,audioBitsPerSecond:128000,audioBitrateMode:'constant'});
      // Deliver two frames per slice to the paired NDI pipes. Keep the
      // existing two-second backlog bound independent of the slice length.
      const sliceMs = cmd.lowLatency === true ? 80 : 200;
      const maxPending = 2000 / sliceMs;
      recorder.ondataavailable = event => {
        if (recording !== job || !event.data.size) return;
        if (++job.pending > maxPending) return closeStream(job,true);
        job.chain = job.chain.then(async () => {
          if (recording !== job) return;
          const bytes = new Uint8Array(await event.data.arrayBuffer());
          if (recording === job && !await bridge.packet(job.session,bytes)) closeStream(job,true);
          job.pending--;
        }).catch(() => closeStream(job,true));
      };
      recorder.onerror = () => closeStream(job,true);
      recorder.onstop = () => closeStream(job,true);
      recorder.start(sliceMs);
      // Sample twice per output frame only while NDI is active. A missed
      // browser tick then costs 20 ms, not a whole 40 ms picture. FFmpeg
      // still clocks both raw pipes at exactly 25 frames per second.
      if (job.capture) job.captureTimer = setInterval(() => {
        job.capture.requestFrame();
        draw();
      }, 20);
      if (message === streamFailure) { message = ''; report(); }
      draw();
    } catch { closeStream(job,true); }
  }

  function command(cmd) {
    if ((mixer.manual() && cmd.type==='switch' && typeof cmd.protect==='boolean') ||
        ((mixer.detached()||mixer.switching()) && ['take','resume','pause','switch','autoTake'].includes(cmd.type)) ||
        (frozenByMixer && ['following','clearCue','cue'].includes(cmd.type))) {
      message='المازج يتحكم بالهواء. ارجع للقائمة أولًا.'; report(); return;
    }
    switch (cmd.type) {
      case 'liveSources':case 'sceneTake':case 'sceneFader':
        if(cmd.type!=='liveSources' && (cue?.taking || cue?.immediate && cue.status==='loading' || fade))return;
        if(cmd.type==='sceneTake')message='';
        mixer.command(cmd);draw();report();break;
      case 'audioDesk':
        sound();void Promise.resolve(audioDesk.command(cmd)).then(report,()=>{message='تعذّر تطبيق إعداد الصوت.';report();});break;
      case 'cue':
      case 'switch':
        // A protected event can arrive after an operator has started a new
        // TAKE, even though the last snapshot at the desktop was still idle.
        if (cmd.protect && (state === 'playing' || state === 'paused' || cue?.status === 'loading' ||
            (cue?.status === 'ready' && (!cue.auto || cue.taking)))) {
          message = 'تجاوزنا الموعد لحماية التشغيل أو التجهيز الجاري.';
          report();
          break;
        }
        message = '';
        abandonRange(current);
        following = Array.isArray(cmd.following) ? cmd.following.slice() : [];
        prepare(cmd.row, false, cmd.type === 'switch', undefined, 1, {
          scheduled:typeof cmd.protect === 'boolean', manualTake:cmd.type === 'cue' && cmd.manualTake===true,
        });
        break;
      case 'following': {
        // A scheduled range is an immutable snapshot. Editing the desk list
        // must not extend it or replace its deliberately held final frame.
        if (scheduledTail() || current?.row.range || cue?.row.range || cue?.taking) break;
        if (cue && !cue.auto) {
          if (cmd.rows[0]?.id === cue.row.id && !cmd.rows[0].range) following = cmd.rows.slice(1);
          break;
        }
        if (!current) break;
        following = cmd.rows.slice();
        const next = following.shift();
        if (cue && next && !next.range && ['id','src','kind','inSec','outSec','end'].every(k=>cue.row[k]===next[k]) &&
            (cue.row.scaleMode ?? 'fit') === (next.scaleMode ?? 'fit') &&
            (cue.row.scalePercent ?? 100) === (next.scalePercent ?? 100) &&
            JSON.stringify(cue.row.transition)===JSON.stringify(next.transition) &&
            JSON.stringify(cue.row.scene)===JSON.stringify(next.scene) &&
            cue.row.sync?.showId===next.sync?.showId && cue.row.sync?.storyId===next.sync?.storyId) break;
        prepare(next,true);
        break;
      }
      case 'exitRange': exitRange(cmd); break;
      case 'trimLive': trimLive(cmd); break;
      case 'clearCue':
        abandonRange(current);
        release(cue);
        cue = null;
        following = [];
        message = '';
        report();
        break;
      case 'take': take(cmd.id,cmd.cueToken); break;
      case 'autoTake':
        if (mayOverrideEnd() && cmd.cueToken === cue.cueToken && typeof cmd.enabled === 'boolean') {
          // Exactly this preparation, never a replacement with the same row id.
          cue.autoTake = cmd.enabled;
          message = '';
        } else message = 'تغيّر التجهيز. راجع المادة المجهّزة قبل نقلها.';
        report();
        break;
      case 'pause':
        if (state !== 'playing') break;
        current.offset = position();
        state = 'paused';
        clearTimeout(current.endTimer);
        current.el.pause?.();
        report();
        break;
      case 'resume':
        if (state === 'paused') begin(current);
        break;
      case 'stop': stop(); break;
      case 'mute':
        muted = cmd.value === true;
        if (master) master.gain.value = muted ? 0 : 1;
        report();
        break;
      case 'mix':
        for (const key of ['mainGain','bedGain']) {
          if (Number.isFinite(cmd[key])) mix[key] = clamp(cmd[key],0,1);
        }
        if (main) main.gain.value = mix.mainGain;
        if (bedBus) bedBus.gain.value = mix.bedGain;
        report();
        break;
      case 'bed': setBed(cmd.src); break;
      case 'overlay': setOverlay(cmd); break;
      case 'graphicsFrame': void graphicsFrame(cmd); break;
      case 'stream': stream(cmd); break;
    }
  }

  draw();
  bridge.onCommand(command);
  setInterval(() => {
    if(graphicsSession && performance.now()-graphicsAt>1600)forgetGraphics();
    if (!recording?.capture && (fade || mixer.busy() || recording || (current?.row.kind === 'video' && state === 'playing'))) draw();
  }, 40);
  setInterval(() => { snapshot(); report(); }, 200);
  report();
})();
