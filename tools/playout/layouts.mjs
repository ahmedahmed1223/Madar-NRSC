export const factory = Object.freeze({height:39, position:'right', density:'normal', home:'list'});
export const initialLayouts = () => ({preferred:'factory',custom:[]});
export function validateLayouts(data) {
  if (!data || !Array.isArray(data.custom) || data.custom.length > 24) return null;
  const names = new Set();
  const custom=[];
  for (const item of data.custom) {
    if (typeof item?.name!=='string') return null;
    const name = item.name.trim();
    const key = name.toLowerCase();
    if(!name || key==='factory' || name.length>48 || names.has(key) || /[\p{Cc}\p{Bidi_Control}<>]/u.test(name))return null;
    names.add(key);
    const {height,position,density,home} = item;
    if(!Number.isInteger(height)||height<30||height>55||!['right','left'].includes(position)||
       !['normal','compact','large'].includes(density)||!['list','mix','plan'].includes(home))return null;
    custom.push({name,height,position,density,home});
  }
  const preferred = data.preferred;
  if(preferred!=='factory'&&!custom.some(x=>x.name===preferred))return null;
  return {preferred,custom};
}

export function resolveLayout(data, name=data.preferred) {
  return data.custom.find(x=>x.name===name) || factory;
}
