// No preload, file paths, media decoder or program controls in this window.
const channel=new BroadcastChannel('pvw-'+location.hash.slice(1));
const canvas=document.querySelector('canvas');
const context=canvas.getContext('bitmaprenderer');
function size(request) {
  const width=Math.min(innerWidth,innerHeight*16/9)*devicePixelRatio;
  channel.postMessage({request,width:width<=960 ? 960 : width<=1280 ? 1280 : 1920});
}
channel.onmessage=({data})=>{
  if (!(data instanceof ImageBitmap)) return;
  context.transferFromImageBitmap(data);
  size(true);
};
window.addEventListener('resize',()=>size(false));
size(true);
