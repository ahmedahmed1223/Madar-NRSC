import { instrumental, type BedSettings } from './instrumental';

globalThis.onmessage = ({data}:MessageEvent<BedSettings>) => {
  const audio = instrumental(data);
  globalThis.postMessage(audio,{transfer:[audio]});
};
