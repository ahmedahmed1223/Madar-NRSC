import {expect,it} from 'vitest';
import {clipLength} from '../../src/components/media/graphicsVideo';
import {canTexture,cropBox,palette,pixelHex,textureSource,withTexture,withoutTexture} from '../../src/components/media/graphicsMaterialTools';
import {parseOgrafTemplateDocument,type OgrafTemplateLayer as Layer} from '../../src/shared/ografTemplateDocument';

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/VscvDQAAAABJRU5ErkJggg==';
const sheet='iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAEElEQVR4nGP4y8AARwzEcQCrMw/RBpGVewAAAABJRU5ErkJggg==';
const title:Layer={kind:'text',value:'عنوان',id:'caption',alignment:'right',direction:'rtl',color:'#102030',fontSize:40,
  group:'grp',x:50,y:120,width:600,height:80,rotation:-15,scale:87,opacity:65,startMs:450,endMs:4400,
  entrance:'fade',entranceMs:600,exit:'slideUp',exitMs:320,easing:'smooth',frames:[{x:100,y:42,at:47,opacity:76,scale:77,rotation:15}]};
const shape:Layer={kind:'shape',id:'area',width:450,height:68,x:10,y:10,color:'#004c99',startMs:0,endMs:3410};
const doc=parseOgrafTemplateDocument({name:'عناصر محلية',aspectRatio:'16:9',schemaVersion:1,layers:[shape,title]});

it('bounds muted textures and restores their typed masks after a save',()=>{
  expect(clipLength(6,0)).toBe(4000);
  expect(clipLength(6,3.5)).toBe(2500);
  expect(clipLength(.64,0)).toBe(640);
  for (const start of [NaN,-1,5.5,6,Infinity]) expect(()=>clipLength(6,start)).toThrow();
  for (const duration of [0,639,2000.2,4001]) expect(()=>withTexture(doc,title.id,sheet,duration)).toThrow();
  expect(()=>withTexture(doc,title.id,png,4000)).toThrow();
  for (const layer of [shape,title]) {
    const result=withTexture(doc,layer.id,sheet,2500);
    const saved=parseOgrafTemplateDocument(JSON.parse(JSON.stringify(result.doc)));
    expect(saved.layers.find(item=>item.id===result.selected)).toMatchObject({kind:'logo',clipMs:2500,png:sheet});
    expect(withoutTexture(saved,result.selected).doc).toEqual(doc);
  }
});

it('samples dominant colours without transparent pixels and keeps crop anchored to the selected point',()=>{
  const a = new Uint8ClampedArray([12,230,32,0, 240,50,0,255, 100,50,200,255, 244,54,2,255]);
  expect(palette(a)).toEqual(['#f23401','#6432c8']);
  expect(pixelHex(a)).toBeUndefined();
  expect(pixelHex(a.slice(4))).toBe('#f03200');
  const src={width:800,height:400},target={width:100,height:100};
  expect(cropBox(src,target,.5,.5,1)).toEqual([200,0,400,400]);
  expect(cropBox(src,target,1,0,2)).toEqual([600,0,200,200]);
});

it.each([shape,title])('retains the $kind source and its timing, transform, order and motion on a reversible texture',original=>{
  const before=JSON.stringify(doc);
  const draft=withTexture(doc,original.id,png);
  expect(JSON.stringify(doc)).toBe(before);
  const reopened=parseOgrafTemplateDocument(JSON.parse(JSON.stringify(draft.doc)));
  const raster=reopened.layers.find(l=>l.id===draft.selected)!;
  expect(raster).toMatchObject({kind:'logo',png,width:original.width,height:original.height,startMs:original.startMs,endMs:original.endMs});
  const source=textureSource(reopened,raster)!;
  expect(source).toMatchObject({id:original.id,kind:original.kind,color:original.color,opacity:0});
  if(original.kind==='text') {
    expect(source).toMatchObject({value:original.value,frames:[{opacity:0}]});
    expect(raster).toMatchObject({opacity:65,rotation:-15,scale:87,frames:original.frames,entranceMs:600,exitMs:320});
  }
  expect(withoutTexture(reopened,draft.selected).doc).toEqual(doc);
  expect(()=>withTexture(reopened,original.id,png)).toThrow();
});

it('refuses locked, dynamic or linked targets as well as malformed images and template overflow',()=>{
  for(const patch of [{locked:true},{field:'headline'},{textMode:'ticker'},{textMode:'clockUtc'}]){
    const layer={...title,...patch} as Layer;
    expect(canTexture(layer)).toBe(false);
    expect(()=>withTexture({...doc,layers:[layer]},layer.id,png)).toThrow();
  }
  expect(()=>withTexture(doc,title.id,'data:image/png;base64,'+png)).toThrow();
  expect(()=>withTexture({...doc,layers:[title,...Array(47).fill(shape)]},title.id,png)).toThrow();
  expect(()=>withoutTexture(doc,title.id)).toThrow();
});
