import { describe, expect, it } from 'vitest';
import { copyPreviewPosition } from '../../src/components/media/MediaExplorer';

function video(position:number) {
  return Object.assign(new EventTarget(),{
    src:'clip.mp4',currentTime:position,duration:4,paused:true,seeking:false,
    readyState:1,isConnected:true,error:null,
  }) as unknown as HTMLMediaElement;
}

describe('paused preview continuity',()=>{
  it('recovers a native metadata seek dropped on the first frame only',()=>{
    const detail=video(0);
    Object.assign(detail,{readyState:4});
    copyPreviewPosition(video(1.25),detail);
    expect(detail.currentTime).toBe(1.25);
    detail.dispatchEvent(new Event('loadeddata'));
    detail.currentTime=0.003;
    detail.dispatchEvent(new Event('seeked'));
    expect(detail.currentTime).toBe(1.25);
    detail.currentTime=0;
    detail.dispatchEvent(new Event('seeked'));
    expect(detail.currentTime).toBe(0);
  });
  it('does not reposition another source, a running player, or a manual seek',()=>{
    for (const change of [{src:'next.mp4'}, {paused:false}, {seeking:true}, {isConnected:false}, {currentTime:2}]) {
      const detail=video(0);
      copyPreviewPosition(video(1.25),detail);
      Object.assign(detail,{currentTime:0},change);
      detail.dispatchEvent(new Event('seeked'));
      expect(detail.currentTime).toBe(change.currentTime??0);
    }
    const other=video(0);
    other.src='other.mp4';
    copyPreviewPosition(video(2),other);
    expect(other.currentTime).toBe(0);
  });
  it('respects an explicit return to zero and never seeks again after playback or unloading',()=>{
    for (const event of ['pointerdown','keydown','play','emptied','error']) {
      const detail=video(0);
      copyPreviewPosition(video(1.25),detail);
      detail.dispatchEvent(new Event(event));
      detail.currentTime=0;
      detail.dispatchEvent(new Event('seeked'));
      expect(detail.currentTime).toBe(0);
    }
  });
});
