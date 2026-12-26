export const textures = { report:'إخباري',soft:'هادئ',feature:'وثائقي' };
export type BedSettings = { texture:keyof typeof textures; bpm:number; variation:number };
export const bedName = (s:BedSettings) => 'madar-local-'+s.texture+'-'+s.bpm+'-'+s.variation+'.wav';

// Four bars, rendered as a circular buffer. Tails wrap to the next downbeat
// so the existing music loop can repeat the file at any video duration.
export function instrumental({texture,bpm,variation}:BedSettings):ArrayBuffer {
  if (!Object.hasOwn(textures,texture) || !Number.isInteger(bpm) || bpm < 72 || bpm > 138 ||
      !Number.isInteger(variation) || variation < 1 || variation > 9999) throw Error('راجع إعدادات المقطع.');
  const rate = 32000;
  const count = Math.round(rate*60*16/bpm);
  const beat = count/16;
  const left = new Float32Array(count), right = new Float32Array(count);
  let seed = variation;
  const random = () => {
    seed = Math.imul(seed,1664525)+1013904223 >>> 0;
    return seed/4294967296;
  };
  const root = [48,50,51,53,55,57][Math.floor(random()*6)];
  const soft = texture === 'soft', feature = texture === 'feature';
  const tone = (at:number,duration:number,key:number,volume:number,pan:number,pad=false) => {
    const start = Math.round(beat*at), frames = Math.round(beat*duration);
    const step = 2*Math.PI*440*2**((key-69)/12)/rate;
    const l = Math.sqrt(1-pan)*volume, r = Math.sqrt(pan)*volume;
    for (let i=0;i<frames;i++) {
      const pos = (start+i)%count;
      const t = i/frames, phase = step*i;
      const envelope = pad ? Math.sin(t*Math.PI)**2 :
        Math.min(1,i/(rate*.009))*Math.exp(-4*t)*Math.min(1,(frames-i)/(rate*.03));
      const sample = envelope*(Math.sin(phase)+.21*Math.sin(phase*(pad ? 1.003 : 2))+.075*Math.sin(3*phase));
      left[pos] += sample*l;
      right[pos] += sample*r;
    }
  };
  const drum = (at:number,volume:number,kick:boolean) => {
    const frames = Math.round(rate*(kick ? .31 : .079));
    const start = Math.round(beat*at);
    let prev = 0;
    for (let i=0;i<frames;i++) {
      const pos = (start+i)%count;
      const t = i/rate;
      const v = kick ? Math.sin(2*Math.PI*(52*t + 2.1*(1-Math.exp(-46*t)))) : random()*2-1;
      const sample = volume*(kick ? v : v-prev)*Math.min(1,i/36)*Math.exp(-7*i/frames);
      prev = v;
      left[pos] += sample; right[pos] += sample*(kick ? 1 : .7);
    }
  };
  const colours = feature ? [0,3,7,14] : soft ? [0,7,11,16] : [0,7,14,19];
  for (let bar=0;bar<4;bar++) {
    const at = bar*4;
    const base = root + (bar%2 ? (random() > .5 ? 5 : -5) : 0);
    colours.forEach((interval,i) => tone(at-.48+16,5.16,base+interval,soft ? .107 : .078,
      i%2 ? .7+random()*.17 : .13+random()*.17,true));
    tone(at,3.7,base-12,.21,.5);
    if (!soft) tone(at+2.5,1.32,base-12,.13,.5);
    for (let pulse=0;pulse<8;pulse++) {
      const offset = at+pulse/2;
      if (!soft && (pulse === 0 || pulse === 4 || (!feature && pulse === 7 && random()>.38))) {
        drum(offset,pulse === 0 ? .32 : .21,true);
      }
      if (!soft && (!feature || pulse%2)) drum(offset,pulse%2 ? .035 : .016,false);
      if ((soft && pulse === 2) || (!soft && pulse%2 && random()>.31)) {
        const pan = .25+random()*.5;
        const note = base + (soft ? 19 : 12);
        tone(offset,1.34,note,.073,pan);
        tone(offset+.75,1.22,note,.023,1-pan);
      }
    }
  }
  let peak = 0;
  for (let i=0;i<count;i++) peak = Math.max(peak,Math.abs(left[i]),Math.abs(right[i]));
  const scale = 25000/Math.max(peak,.001);
  const out = new ArrayBuffer(44+count*4);
  const view = new DataView(out);
  const label = (offset:number,value:string) => new Uint8Array(out,offset,value.length).set(new TextEncoder().encode(value));
  label(0,'RIFF'); view.setUint32(4,out.byteLength-8,true); label(8,'WAVEfmt ');
  view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,2,true);
  view.setUint32(24,rate,true); view.setUint32(28,rate*4,true); view.setUint16(32,4,true);
  view.setUint16(34,16,true); label(36,'data'); view.setUint32(40,count*4,true);
  for (let i=0;i<count;i++) {
    view.setInt16(44+4*i,Math.round(left[i]*scale),true);
    view.setInt16(46+4*i,Math.round(right[i]*scale),true);
  }
  return out;
}
