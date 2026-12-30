// Pass to desktopHarness.test.mjs followed by synthetic movie.webm, picture.png
// and bed.wav from output.test.mjs. Never uses an output driver or speakers.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

export default async function testLocalMedia({desk,engine}) {
  const run = js=>desk.webContents.executeJavaScript(js);
  const [clip,still,bed] = await run('desk.openFiles()');
  assert.deepEqual([clip.kind,still.kind,bed.kind],['video','image','audio']);
  const pixel = () => engine.webContents.executeJavaScript(
    '[...document.querySelector("canvas").getContext("2d").getImageData(960,540,1,1).data]');
  await run('desk.onReport(s=>window.observed=s);void 0');
  async function check(test) {
    let snapshot;
    for(let i=0;i<65;i++){
      await wait(80);
      snapshot=await run('window.observed');
      if(snapshot && test(snapshot)) return snapshot;
    }
    delete snapshot?.thumbnail;
    throw Error('Output condition failed '+String(test)+' '+JSON.stringify(snapshot));
  }
  const command = async cmd=>assert.equal(await run('desk.command('+JSON.stringify(cmd)+')'),true);
  const monitorPixel = () => run(`(async()=>{
    const i=document.querySelector('#confidence');
    if (!i || i.hidden || !i.complete || !i.naturalWidth) return [0,0,0];
    const c=document.createElement('canvas'), x=c.getContext('2d');
    x.drawImage(i,0,0,1,1);
    return [...x.getImageData(0,0,1,1).data];
  })()`);
  await check(s=>s.state==='idle');
  await command({type:'cue',row:{...clip,id:'color',inSec:1.2,outSec:2,end:'hold'},following:[]});
  const prepared=await check(s=>s.cueState==='ready');
  // Chromium can defer idle JPEG callbacks for a second in the hidden output window.
  await engine.webContents.executeJavaScript(`{
    const proto=HTMLCanvasElement.prototype, original=proto.toBlob;
    proto.toBlob=function(callback,...args){
      if (this.width!==320 || this.height!==180) return original.call(this,callback,...args);
      return original.call(this,b=>setTimeout(()=>callback(b),1100),...args);
    };
    window.restoreEncoder=()=>{proto.toBlob=original};
  } void 0`);
  await command({type:'take',id:'color',cueToken:prepared.cueToken});
  await check(s=>s.state==='playing' && s.currentId==='color');
  await wait(320);
  assert.ok((await monitorPixel())[1]>190,'PGM must show the cued green frame during the first clip');
  await engine.webContents.executeJavaScript('restoreEncoder()');
  await check(s=>s.state==='held' && s.currentId==='color');
  assert.ok((await pixel())[1]>190,'Frame should be green after range seek');
  await command({type:'switch',row:{...still,id:'red',inSec:0,outSec:.5,end:'hold'},following:[]});
  const photo=await check(s=>s.currentId==='red' && s.state==='held');
  assert.match(photo.thumbnail,/^data:image\/jpeg;base64,/);
  assert.ok((await pixel())[0]>190,'Still should appear on the same-origin canvas');
  const thumbnail = await run('(async()=>{const i=new Image();i.src=observed.thumbnail;await i.decode();'+
    'const c=document.createElement("canvas");c.width=i.width;c.height=i.height;const x=c.getContext("2d");'+
    'x.drawImage(i,0,0);return [...x.getImageData(160,90,1,1).data];})()');
  assert.ok(thumbnail[0]>190,'Desk thumbnail should show the red frame');
  await command({type:'mix',mainGain:.8,bedGain:.1});
  await command({type:'bed',src:bed.src});
  await command({type:'overlay',title:'أسماء الاختبار',subtitle:'عينة',logo:still.src,visible:true});
  await check(s=>s.mix.bedSrc===bed.src && s.mix.bedGain===.1 && s.mix.overlay.logo===still.src && s.mix.overlay.visible);
  assert.equal(await run('desk.command({type:"bed",src:"file:///private.wav"})'),false);
  await command({type:'stop'});
  await check(s=>s.state==='idle');
  await wait(300);
  assert.ok((await monitorPixel()).slice(0,3).every(c=>c<10),'STOP must leave the monitor black');
}
