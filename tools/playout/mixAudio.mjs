// Shared command boundary, engine and zero-lookahead worklet. Importing this
// module never captures a microphone, opens an output device or starts audio.
const presets = {
  bypass: {threshold:0, ratio:1, ceiling:0},
  news: {threshold:-18, ratio:2.5, ceiling:-2},
  interview: {threshold:-20, ratio:3, ceiling:-2},
  program: {threshold:-14, ratio:1.6, ceiling:-1},
};
const groups = ['reports','music','hosts','guests'];
const controls = {
  db:[-60,6], trim:[-18,18], pan:[-1,1], delay:[0,500], hp:[0,220],
  bass:[-12,12], treble:[-12,12], threshold:[-60,0], ratio:[1,10], deess:[0,1],
};
const validNumber = (n,[low,high]) => Number.isFinite(n) && n>=low && n<=high;
const validId = id => typeof id==='string' && /^(main|bed|mic|live-[a-zA-Z0-9_-]{1,90})$/.test(id);
const deviceId = id => typeof id==='string' && (id==='' || /^[a-zA-Z0-9_-]{1,128}$/.test(id));
const cleanParam = (key,value,bounds) =>
  typeof key==='string' && Object.hasOwn(bounds,key) && validNumber(value,bounds[key]);

export function cleanAudioCommand(cmd) {
  if (!cmd || cmd.type !== 'audioDesk') return null;
  const {type,op,id,key,value,enabled} = cmd;
  switch (op) {
    case 'mic':
      return typeof enabled==='boolean' && deviceId(id??'') ? {type,op,enabled,id:id??''} : null;
    case 'init': case 'refresh': return {type,op};
    case 'pfl': return id==='' || validId(id) ? {type,op,id} : null;
    case 'channel':
      if (!validId(id)) return null;
      if (cleanParam(key,value,controls) ||
          (key==='mode' && ['afv','on','off'].includes(value)) ||
          (key==='group' && groups.includes(value)) ||
          (['mute','aux'].includes(key) && typeof value==='boolean'))
        return {type,op,id,key,value};
      return null;
    case 'group':
      return groups.includes(id) && validNumber(value,[-60,6]) ? {type,op,id,value} : null;
    case 'master':
      if ((key==='preset' && typeof value==='string' && Object.hasOwn(presets,value)) ||
          (['monitorMute','duck','autoLevel'].includes(key) && typeof value==='boolean') ||
          cleanParam(key,value,{monitor:[0,1],target:[-30,-12],db:[-24,6],ceiling:[-12,0]}))
        return {type,op,key,value};
      return null;
    case 'sink':
      return (id==='aux' || validId(id)) && deviceId(value) && !['default','communications'].includes(value)
        ? {type,op,id,value} : null;
    default: return null;
  }
}

// Grant audio input only while handling the operator's explicit, validated mic
// action in the hidden engine window. No session-wide media permission.
export function createAudioPermissionGate({engine,origin,now=()=>performance.now()}) {
  let expires=0, grant, deviceList;
  const match = (contents,details) => {
    const win=engine();
    return details?.isMainFrame===true && win && !win.isDestroyed() && !!contents &&
      contents===win.webContents && !contents.isDestroyed() &&
      details.requestingUrl===origin+'output.html' && contents.getURL()===details.requestingUrl;
  };
  return {
    notify(cmd) {
      if(cmd.type==='stop') {expires=0;grant=deviceList=undefined;}
      if(cmd.type!=='audioDesk') return;
      // Only an explicit device refresh exposes output choices. Keep
      // watching for unplug until STOP, never inherit on renderer restart.
      if(cmd.op==='refresh') deviceList=engine()?.webContents;
      if(cmd.op==='mic') {
        grant=cmd.enabled===true ? engine()?.webContents : undefined;
        expires=grant ? now()+5000 : 0;
      }
    },
    check(contents,name,requester,details) {
      if(!match(contents,details) || (requester!==origin && requester!==origin.slice(0,-1))) return false;
      if(name==='speaker-selection') return contents===deviceList;
      // Chromium checks this flag to reveal audio device IDs. Actual
      // getUserMedia still needs the one-shot request below.
      return name==='media' && details.mediaType==='audio' &&
        (contents===deviceList || (contents===grant && expires>now()));
    },
    request(contents,name,allow,details) {
      const allowed=!!match(contents,details) && name==='media' && contents===grant && expires>now() &&
        Array.isArray(details.mediaTypes) &&
        details.mediaTypes.length===1 && details.mediaTypes[0]==='audio';
      if(allowed) expires=0;
      allow(allowed);
    },
  };
}

const amp = db => db<=-60 ? 0 : 10**(db/20);
const clamp = (v,lo,hi) => Math.min(hi, Math.max(lo,v));
const decibels = v => 20*Math.log10(Math.max(1e-5,v));

// ITU-R BS.1770 K-weighting at 48 kHz. Three-second rolling programme
// loudness, not integrated certification or a true-peak meter.
class KFilter {
  a=0; b=0; c=0; d=0;
  power(input) {
    const x=input*1.53512485958697+this.a;
    this.a=input*-2.69169618940638+x*1.69065929318241+this.b;
    this.b=input*1.19839281085285-x*0.73248077421585;
    const y=x+this.c;
    this.c=-2*x+y*1.99004745483398+this.d;
    this.d=x-y*0.99007225036621;
    return y*y;
  }
}
class ShortTerm {
  left=new KFilter(); right=new KFilter();
  bins=new Float64Array(30); index=0; count=0; samples=0; energy=0; total=0;
  value=null;
  push(l,r) {
    this.energy+=this.left.power(l)+this.right.power(r);
    if (++this.samples===4800) {
      this.total+=this.energy-this.bins[this.index];
      this.bins[this.index]=this.energy;
      this.index=(this.index+1)%30;
      this.count=Math.min(30,this.count+1);
      this.energy=this.samples=0;
      this.value=this.count===30 && this.total>1e-6
        ? -0.691+10*Math.log10(this.total/(4800*this.count)) : null;
      return true;
    }
    return false;
  }
}

// Stereo-linked, zero-lookahead DSP. No PCM queues or renderer callbacks
// on the audio path. The limiter caps sample peaks, not inter-sample peaks.
export class MixDynamics {
  gain=1; trim=1; limit=1; lowL=0; lowR=0;
  constructor(settings={}) {
    if(settings.program) {
      this.inputLevel=new ShortTerm();
      this.outputLevel=new ShortTerm();
    }
    this.configure(settings);
  }
  configure({threshold=0,ratio=1,deess=0,ceiling=0,autoLevel=false,target=-23}={}) {
    this.threshold=10**(threshold/20);
    this.slope=1-1/ratio;
    this.deess=deess;
    this.ceiling=ceiling<0 ? amp(ceiling) : Infinity;
    this.target=target;
    this.autoLevel=autoLevel;
    if(!autoLevel) this.trim=1;
  }
  render(l,r,outL,outR) {
    let peak=0;
    for(let i=0;i<outL.length;i++) {
      let x=l?.[i]||0, y=r?.[i]??x;
      if(this.deess>0) {
        this.lowL+=0.55*(x-this.lowL);
        this.lowR+=0.55*(y-this.lowR);
        const hL=x-this.lowL,hR=y-this.lowR;
        const ess=this.deess*clamp(4*Math.max(Math.abs(hL),Math.abs(hR))-0.15,0,0.85);
        x-=ess*hL; y-=ess*hR;
      }
      peak=Math.max(peak,Math.abs(x),Math.abs(y));
      outL[i]=x; outR[i]=y;
    }
    const requested = peak>this.threshold && this.slope>0 ? (this.threshold/peak)**this.slope : 1;
    const attack=requested<this.gain ? .004 : .00015;
    for(let i=0;i<outL.length;i++) {
      this.gain+=(requested-this.gain)*attack;
      const x=outL[i]*this.gain, y=outR[i]*this.gain;
      if(this.inputLevel?.push(x,y) && this.autoLevel) {
        const level=this.inputLevel.value;
        // Never boost a silent or disconnected input.
        if(level!=null && level>-50)
          this.trim+=.06*(amp(clamp(this.target-level,-9,6))-this.trim);
      }
      const maximum=Math.max(Math.abs(x),Math.abs(y))*this.trim;
      const limit=maximum>this.ceiling ? this.ceiling/maximum : 1;
      this.limit=limit<this.limit ? limit : this.limit+.00025*(limit-this.limit);
      outL[i]=x*this.trim*this.limit;
      outR[i]=y*this.trim*this.limit;
      this.outputLevel?.push(outL[i],outR[i]);
    }
  }
}

if(typeof AudioWorkletProcessor!=='undefined') {
  registerProcessor('madar-audio',class extends AudioWorkletProcessor {
    constructor(options) {
      super();
      this.dsp=new MixDynamics(options.processorOptions);
      this.meter=0;
      this.port.onmessage=({data})=>this.dsp.configure(data);
    }
    process([input],[output]) {
      this.dsp.render(input[0],input[1],output[0],output[1]);
      if(this.dsp.outputLevel && (this.meter+=output[0].length)>=9600) {
        this.meter=0;
        this.port.postMessage({
          lufs:this.dsp.outputLevel.value,
          gain:decibels(this.dsp.trim*this.dsp.gain*this.dsp.limit),
        });
      }
      // A transform can stop after disconnection. An output-only source
      // that returned true would run forever even after its channel closed.
      return false;
    }
  });
}

const defaults = id => ({
  mode:id==='bed'?'on':id==='mic'?'off':'afv', mute:false, aux:false,
  db:0, trim:0, hp:0, bass:0, treble:0, pan:0, delay:0, ratio:1, threshold:-18, deess:0,
  group:id==='main'?'reports':id==='bed'?'music':id==='mic'?'hosts':'guests',
});
const masterDefaults = () => ({
  preset:'bypass', ceiling:0, db:0, target:-23, autoLevel:false, duck:false,
  monitor:1, monitorMute:false,
});

function routeGain(param,value,now,seconds=.008) {
  if(typeof param.cancelAndHoldAtTime==='function') param.cancelAndHoldAtTime(now);
  else { param.cancelScheduledValues(now); param.setValueAtTime(param.value,now); }
  if(seconds>0) param.linearRampToValueAtTime(value,now+seconds);
  else param.setValueAtTime(value,now);
}

function levelMeter(context,input) {
  const meter=context.createAnalyser();
  meter.fftSize=1024;
  input.connect(meter);
  const samples=new Float32Array(meter.fftSize);
  return () => {
    meter.getFloatTimeDomainData(samples);
    let maximum=0;
    for(let i=0;i<samples.length;i++) maximum=Math.max(maximum,Math.abs(samples[i]));
    return Math.round(decibels(maximum)*10)/10;
  };
}

export function createAudioDesk(context,{main,bed,master}) {
  const channels=new Map(), outputs=new Map(), speakers=new Map(), pending=new Map();
  const settings=masterDefaults(), buses=Object.fromEntries(groups.map(id=>[id,0]));
  let alert='', pfl='', micTicket=0, openingMic=false, micStream, ducking=false;
  let devices=[], microphones=[], activeMic='', refreshTicket=0;
  let weights={main:1}, generation=0, processorPromise, stats={lufs:null,gain:0};
  const gain=(level=1)=>{const node=context.createGain(); node.gain.value=level; return node;};
  const sum=gain(), monitor=gain(), monitorPgm=gain(), program=gain();
  const media=globalThis.navigator?.mediaDevices;

  // The recorder is fed by master, *not* by the monitor and never by a PFL tap.
  master.connect(monitorPgm).connect(monitor).connect(context.destination);
  program.connect(master);
  const masterMeter=levelMeter(context,master),monitorMeter=levelMeter(context,monitor);

  // Plain CUT and existing lists need no worklet. Insert a processor once on
  // demand; failed loading always leaves the original connection in place.
  function insert(input,output,isProgram=false) {
    let node,revision=0;
    input.connect(output);
    function bypass() {
      revision++;
      if(node) {
        input.disconnect(node);
        node.disconnect(); node.port.close(); node=null;
        input.connect(output);
      }
      if(isProgram) stats={lufs:null,gain:0};
    }
    async function configure(config) {
      if(!config) { bypass(); return; }
      const ticket=++revision;
      if(node) {node.port.postMessage(config);return;}
      try {
        if(context.sampleRate!==48000 || !context.audioWorklet) throw new Error();
        processorPromise??=context.audioWorklet.addModule(import.meta.url);
        await processorPromise;
        if(ticket!==revision) return;
        const processing=new AudioWorkletNode(context,'madar-audio',{
          numberOfInputs:1,numberOfOutputs:1,channelCount:2,channelCountMode:'explicit',
          outputChannelCount:[2],processorOptions:{...config,program:isProgram},
        });
        processing.onprocessorerror=()=>{
          if(node===processing) {bypass();alert='processor';}
        };
        if(isProgram) processing.port.onmessage=event=>{if(node===processing) stats=event.data;};
        input.connect(processing).connect(output);
        input.disconnect(output);
        node=processing;
      } catch {
        if(ticket===revision) {processorPromise=null;alert='processor';}
      }
    }
    return {configure,bypass,active:()=>!!node};
  }
  const mastering=insert(sum,program,true);

  function monitorState() {
    routeGain(monitor.gain,settings.monitorMute ? 0 : settings.monitor,context.currentTime);
    routeGain(monitorPgm.gain,pfl?0:1,context.currentTime);
    for(const c of channels.values()) routeGain(c.solo.gain,c.id===pfl?1:0,context.currentTime);
  }
  function modeGain(c) {
    if(c.id==='bed') return 1;
    if(c.id==='mic') return validNumber(weights.main,[0,1]) ? weights.main : 0;
    return validNumber(weights[c.id],[0,1]) ? weights[c.id] : 0;
  }
  function scene(next={main:1},durationMs=0) {
    weights={...next};
    const now=context.currentTime;
    const duration=Number.isFinite(durationMs) ? clamp(durationMs,0,60000)/1000 : 0;
    for(const c of channels.values()) {
      if(c.state.mode==='afv') routeGain(c.gate.gain,modeGain(c),now,duration);
    }
  }
  function channelDb(c) {
    const {db,group,mute}=c.state;
    return mute ? 0 : amp(db)*amp(buses[group])*(ducking && group==='music'?amp(-12):1);
  }
  function channelControl(c,key) {
    const s=c.state, now=context.currentTime;
    switch(key) {
      case 'mode':
        return routeGain(c.gate.gain,s.mode==='afv'?modeGain(c):s.mode==='on'?1:0,now);
      case 'trim': return routeGain(c.input.gain,amp(s.trim),now);
      case 'pan': return routeGain(c.pan.pan,s.pan,now);
      case 'hp':
        if(c.hp) {
          if(!s.hp) {c.input.disconnect(c.hp);c.hp.disconnect();c.hp=null;c.input.connect(c.bass);}
          else routeGain(c.hp.frequency,s.hp,now);
        } else if(s.hp) {
          const hp=c.hp=context.createBiquadFilter();
          hp.type='highpass';hp.frequency.value=s.hp;hp.Q.value=-3;
          c.input.disconnect(c.bass);
          c.input.connect(hp).connect(c.bass);
        }
        return;
      case 'delay':
        if(c.delay) {
          if(!s.delay) {c.pan.disconnect(c.delay);c.delay.disconnect();c.delay=null;c.pan.connect(c.gate);}
          else routeGain(c.delay.delayTime,s.delay/1000,now,.05);
        } else if(s.delay) {
          c.delay=context.createDelay(.5);
          c.delay.delayTime.value=s.delay/1000;
          c.pan.disconnect(c.gate);
          c.pan.connect(c.delay).connect(c.gate);
        }
        return;
      case 'bass': case 'treble': return routeGain(c[key].gain,s[key],now);
      case 'threshold': case 'deess': case 'ratio':
        return c.dynamics.configure(s.deess>0 || s.ratio>1 ?
          {threshold:s.threshold,ratio:s.ratio,deess:s.deess} : null);
      case 'aux': return updateRouting(c);
      case 'group': case 'db': case 'mute': return routeGain(c.fader.gain,channelDb(c),now);
    }
  }
  function updateRouting(c) {
    for(const [id,output] of outputs) {
      const requested=id==='aux' ? c.state.aux : id!==c.id;
      if(requested && !output.channels.has(c.id)) {
        c.fader.connect(output.bus);
        output.channels.add(c.id);
      } else if(!requested && output.channels.delete(c.id)) c.fader.disconnect(output.bus);
    }
  }
  function attach(id,node,label='') {
    if(!validId(id) || !node || (!channels.has(id)&&channels.size>=24)) return false;
    if(channels.get(id)?.node===node) return true;
    const source=typeof node.getAudioTracks==='function'?context.createMediaStreamSource(node):node;
    if(source.context!==context || typeof source.connect!=='function') return false;
    detach(id);
    const state=defaults(id);
    const c={
      id,source,node,label:typeof label==='string'?label.slice(0,72):'',state,
      input:gain(),solo:gain(0),bass:context.createBiquadFilter(),treble:context.createBiquadFilter(),
      pan:context.createStereoPanner(),gate:gain(0),fader:gain(),hp:null,delay:null,
    };
    // Keep old mono beds at unity; StereoPanner otherwise applies -3 dB
    // to mono centre even when the operator hasn't touched the controls.
    c.input.channelCountMode='explicit';
    c.input.channelCount=2;
    c.gate.gain.value=state.mode==='on'?1:state.mode==='off'?0:modeGain(c);
    c.fader.gain.value=channelDb(c);
    c.bass.type='lowshelf'; c.bass.frequency.value=150;
    c.treble.type='highshelf'; c.treble.frequency.value=5000;
    c.input.connect(c.solo).connect(monitor);
    c.input.connect(c.bass).connect(c.treble);
    c.dynamics=insert(c.treble,c.pan);
    c.pan.connect(c.gate).connect(c.fader).connect(sum);
    c.before=levelMeter(context,c.input);
    c.after=levelMeter(context,c.fader);
    channels.set(id,c);
    updateRouting(c);
    source.connect(c.input);
    generation++;
    return true;
  }

  function detach(id) {
    const c=channels.get(id);
    if(!c) return;
    closeReturn(id);
    if(pfl===id) {pfl='';monitorState();}
    for(const output of outputs.values()) output.channels.delete(id);
    try {c.source.disconnect(c.input);} catch { /* A source may have been torn down first. */ }
    c.dynamics.bypass();
    for(const key of ['input','hp','bass','treble','solo','pan','delay','gate','fader']) c[key]?.disconnect();
    channels.delete(id);
    generation++;
  }
  // Each return is a separate stereo bus; never send a guest their own
  // post-fader channel. An AUX bus contains only explicitly enabled sends.
  function returnBus(id) {
    if(id!=='aux' && !channels.has(id)) return;
    if(!outputs.has(id)) {
      const bus=gain();
      outputs.set(id,{bus,channels:new Set()});
      for(const c of channels.values()) updateRouting(c);
    }
    return outputs.get(id).bus;
  }
  function closeSpeaker(s) {
    if(!s) return;
    s.player.pause();s.player.srcObject=null;
    s.dest.stream.getTracks().forEach(track=>track.stop());
    try {s.bus.disconnect(s.dest);} catch { /* A failed device may never have connected. */ }
  }
  function closeReturn(id) {
    pending.delete(id);
    closeSpeaker(speakers.get(id));speakers.delete(id);
    const output=outputs.get(id);
    if(!output) return;
    for(const key of output.channels) channels.get(key)?.fader.disconnect(output.bus);
    output.bus.disconnect();outputs.delete(id);
  }
  async function route(id,value) {
    if(!value) {closeReturn(id);return;}
    if((id!=='aux' && !channels.has(id)) || !devices.some(d=>d.id===value) ||
        [...speakers].some(([key,s])=>key!==id && s.device===value) ||
        [...pending].some(([key,p])=>key!==id && p.device===value)) {
      alert='device';return;
    }
    const bus=returnBus(id), ticket={device:value};pending.set(id,ticket);
    const dest=context.createMediaStreamDestination(), player=new Audio();
    const s={dest,player,bus,device:value};
    try {
      await player.setSinkId(value);
      if(pending.get(id)!==ticket || player.sinkId!==value) return;
      player.srcObject=dest.stream;
      await player.play();
      if(pending.get(id)!==ticket) return;
      closeSpeaker(speakers.get(id));
      speakers.set(id,s);
      bus.connect(dest);
      player.onerror=()=>{
        if(speakers.get(id)===s) {closeReturn(id);alert='device';}
      };
    } catch {if(pending.get(id)===ticket) alert='device';}
    finally {
      if(pending.get(id)===ticket) pending.delete(id);
      if(speakers.get(id)!==s) closeSpeaker(s);
      if(!speakers.has(id) && !pending.has(id)) closeReturn(id);
    }
  }
  async function refresh() {
    const ticket=++refreshTicket;
    try {
      const all=await media.enumerateDevices();
      if(ticket!==refreshTicket) return;
      const choices=kind=>all.filter(d=>d.kind===kind && d.deviceId && deviceId(d.deviceId) &&
        !['default','communications'].includes(d.deviceId)).slice(0,32)
        .map(d=>({id:d.deviceId,label:d.label.slice(0,90)}));
      devices=choices('audiooutput');microphones=choices('audioinput');
      for(const [id,s] of [...speakers,...pending]) {
        if(!devices.some(d=>d.id===s.device)) {closeReturn(id);alert='device';}
      }
    } catch {if(ticket===refreshTicket) alert='device';}
  }
  function stopMic() {
    ++micTicket;
    openingMic=false; activeMic='';
    if(micStream) {
      detach('mic');
      micStream.getTracks().forEach(track=>track.stop());
      micStream=null;
    }
  }
  async function microphone(enabled,id) {
    if(!enabled) {stopMic();return;}
    if(openingMic || micStream || (id && !microphones.some(d=>d.id===id))) return;
    openingMic=true;
    const ticket=++micTicket;
    try {
      const stream=await media.getUserMedia({video:false,audio:{
        ...(id?{deviceId:{exact:id}}:{}),echoCancellation:false,noiseSuppression:false,autoGainControl:false,
      }});
      if(ticket!==micTicket) {stream.getTracks().forEach(track=>track.stop());return;}
      micStream=stream;
      const track=stream.getAudioTracks()[0];
      if(!track || track.readyState==='ended' || !attach('mic',stream)) throw new Error();
      track.onended=()=>{if(ticket===micTicket) {stopMic();alert='mic';}};
      activeMic=track.getSettings().deviceId??'';
      void refresh();
    } catch {
      if(ticket===micTicket) {stopMic();alert='mic';}
    } finally {if(ticket===micTicket) openingMic=false;}
  }
  function applyMaster(key) {
    if(key==='monitor' || key==='monitorMute') return monitorState();
    if(key==='db') return routeGain(sum.gain,amp(settings.db),context.currentTime);
    if(key==='duck') return followVoice();
    const preset=presets[settings.preset];
    if(key==='preset') {
      settings.ceiling=preset.ceiling;
      if(settings.preset==='bypass') settings.autoLevel=false;
    }
    const bypass=settings.preset==='bypass' && !settings.autoLevel && !settings.ceiling;
    return mastering.configure(bypass?null:{...preset,ceiling:settings.ceiling,target:settings.target,autoLevel:settings.autoLevel});
  }
  let hold=0;
  function followVoice() {
    if(settings.duck) {
      for(const c of channels.values()) {
        if((c.state.group==='hosts' || c.state.group==='guests') && c.after()>-36) {
          hold=context.currentTime+.3;break;
        }
      }
    }
    const next=settings.duck && context.currentTime<hold;
    if(next===ducking) return;
    ducking=next;
    for(const c of channels.values()) if(c.state.group==='music')
      routeGain(c.fader.gain,channelDb(c),context.currentTime,next ? .04 : .35);
  }
  let duckTimer;
  async function command(input) {
    const cmd=cleanAudioCommand(input);
    if(!cmd) return false;
    alert='';
    const {id,key,value}=cmd;
    switch(cmd.op) {
      case 'channel': {
        const c=channels.get(id);
        if(!c) return false;
        c.state[key]=value;
        await channelControl(c,key);
        break;
      }
      case 'group':
        buses[id]=value;
        for(const c of channels.values()) if(c.state.group===id) channelControl(c,'group');
        break;
      case 'pfl':
        if(id && !channels.has(id)) return false;
        pfl=id;monitorState();break;
      case 'master':
        settings[key]=value;
        if(key==='duck') {
          clearInterval(duckTimer);
          if(value) duckTimer=setInterval(followVoice,40);
        }
        await applyMaster(key);break;
      case 'mic': await microphone(cmd.enabled,id);break;
      case 'sink': await route(id,value);break;
      case 'init': break;
      case 'refresh': await refresh();break;
    }
    return !alert;
  }
  function report() {
    return {
      generation,settings:{...settings},buses:{...buses},pfl,ducking,alert,
      mic:!!micStream,openingMic,activeMic,devices,microphones,
      speakers:Object.fromEntries([...speakers].map(([id,s])=>[id,s.device])),
      routed:[...pending.keys()],dsp:mastering.active(),lufs:stats.lufs,
      gain:stats.gain,level:masterMeter(),monitorLevel:monitorMeter(),latencyMs:0,
      // Hardware presentation latency is independent of the zero-lookahead
      // mixer. Ignore the first reading while a new context is still idle.
      outputLatencyMs: context.state==='running' && context.currentTime>0 && Number.isFinite(context.outputLatency)
        ? context.outputLatency * 1000 : undefined,
      channels:[...channels.values()].map(c=>({
        id:c.id,label:c.label,...c.state,before:c.before(),after:c.after(),
        dsp:c.dynamics.active(),active:c.gate.gain.value>0 && !c.state.mute,
      })),
    };
  }
  function stop() {
    stopMic();
    refreshTicket++;devices=[];microphones=[];
    for(const key of [...outputs.keys()]) closeReturn(key);
    pfl='';monitorState();hold=0;
    if(ducking) {
      ducking=false;
      for(const c of channels.values()) if(c.state.group==='music') channelControl(c,'db');
    }
    for(const c of channels.values()) if(c.id.startsWith('live-') && c.state.mode==='on') {
      c.state.mode='off';channelControl(c,'mode');
    }
    scene();
  }
  function dispose() {
    stop();clearInterval(duckTimer);
    media?.removeEventListener?.('devicechange',refresh);
    for(const id of [...channels.keys()]) detach(id);
    mastering.bypass();
    master.disconnect(monitorPgm);
    for(const n of [sum,monitor,monitorPgm,program]) n.disconnect();
  }
  attach('main',main);attach('bed',bed);
  media?.addEventListener?.('devicechange',refresh);
  function liveOn(){
    return [...channels.values()].filter(c=>c.id.startsWith('live-') && c.state.mode==='on').map(c=>c.id);
  }
  return {attach,detach,report,command,stop,scene,returnBus,closeReturn,dispose,liveOn};
}
