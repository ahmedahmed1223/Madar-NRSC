import { defaultColumns, validateColumns } from './columns.mjs';
export const rowHeights = Object.freeze({studio:24, compact:30, normal:40, large:48});
export const factory = Object.freeze({height:35, position:'left', density:'studio', home:'list', times:'auto', columns:defaultColumns});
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
    const {height,position,density,home,times=factory.times} = item;
    if(!Number.isInteger(height)||height<30||height>55||!['right','left'].includes(position)||
       !Object.keys(rowHeights).includes(density)||!['list','mix','plan'].includes(home)||
       !['auto','split','compact','hidden'].includes(times))return null;
    const columns=validateColumns(item.columns===undefined ? defaultColumns : item.columns);
    if (!columns) return null;
    custom.push({name,height,position,density,home,times,columns});
  }
  const preferred = data.preferred;
  if(preferred!=='factory'&&!custom.some(x=>x.name===preferred))return null;
  return {preferred,custom};
}

export function resolveLayout(data, name=data.preferred) {
  return data.custom.find(x=>x.name===name) || factory;
}

export function sameLayout(first,second) {
  return Object.keys(factory).every(key=>key==='columns' ?
    JSON.stringify(first.columns)===JSON.stringify(second.columns) : first[key]===second[key]);
}
