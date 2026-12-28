// Shared contract for the operator and output windows. A package can describe a
// state, never a command name, a destination or a privileged action.
export const byState = (catalog, slot, id) =>
  catalog?.states.find(state => state.slotId === slot && state.id === id);
export const bySlot = (item, id) => item?.feedback?.slots?.find(slot => slot.slotId === id && slot.stateId);
export const byLoop = (item, group) => item?.feedback?.loops?.find(loop =>
  loop.slotId === group.slotId && loop.groupId === group.groupId);
export const groupLabels = { 'loop.pause': 'إيقاف مؤقت', 'loop.resume': 'استئناف', 'loop.next': 'الدورة التالية' };
export const actionLabels = { ...groupLabels, 'transition.take': 'تبديل الحالة', 'transition.patch': 'تحديث الحالة',
  'template.action':'أمر الحالة', 'graphic.action':'أمر القالب',
  'transition.out': 'إخراج المسار', 'transition.clear': 'قطع المسار' };
const ownObject = value => value && typeof value === 'object' && !Array.isArray(value);
const validId = s => typeof s === 'string' && s.length > 0 && s.length <= 256 && !/[\x00-\x1f\x7f]/.test(s);

export function stateData(state, data) {
  if (!state || !ownObject(data)) return false;
  return Object.keys(data).every(key => state.fields.some(field => field.key === key)) &&
    state.fields.every(field => {
      const text = data[field.key];
      if (!Object.hasOwn(data, field.key)) return !field.required;
      return typeof text === 'string' && text.length <= 250 && text.trim() === text &&
        !/[\x00-\x1f\x7f]/.test(text) && [...text].length >= field.minLength && [...text].length <= field.maxLength;
    });
}

export function transitionTarget(catalog, current, slotId, stateId, data) {
  if (!stateData(byState(catalog, slotId, stateId), data)) throw Error('Invalid state');
  const id = bySlot(current, slotId)?.stateId === stateId ? 'transition.patch' : 'transition.take';
  return { id, payload: { slotId, stateId, data } };
}

// Validate the exact reviewed target a second time in the independent renderer.
export function validControl(design, current, command) {
  if (!current || current.uncertain || !ownObject(command?.payload) || typeof command.id!=='string' || !Object.hasOwn(actionLabels,command.id)) return false;
  const { id, payload } = command;
  const { slotId, stateId, data } = payload;
  if (id==='template.action' || id==='graphic.action') {
    if (!!design.catalog!==(id==='template.action') || !ownObject(data) ||
        Object.keys(payload).length!==(design.catalog ? 4 : 2)) return false;
    if (design.catalog && (!bySlot(current,slotId) || bySlot(current,slotId).stateId!==stateId)) return false;
    const source=design.catalog ? byState(design.catalog,slotId,stateId) : design;
    const tool=source?.tools?.find(item=>item.id===payload.actionId);
    return !!tool && validArguments(tool,data);
  }
  if (Object.hasOwn(groupLabels,id)) {
    const group = byLoop(current, { ...payload, slotId:slotId ?? null });
    return !!group && Object.keys(payload).every(key => ['slotId','groupId'].includes(key)) &&
      !(id === 'loop.pause' && group.paused === true || id === 'loop.resume' && group.paused === false);
  }
  if (!design.catalog) return false;
  const active = bySlot(current, slotId);
  if (id === 'transition.clear' || id === 'transition.out') {
    return !!active && validId(slotId) && Object.keys(payload).length === 1;
  }
  return Object.keys(payload).length === 3 && stateData(byState(design.catalog,slotId,stateId),data) &&
    (id === 'transition.patch') === (active?.stateId === stateId);
}

function validArguments(tool,data) {
  if (!Object.keys(data).every(key=>tool.fields.some(field=>field.key===key))) return false;
  return tool.fields.every(field=>{
    if (!Object.hasOwn(data,field.key)) return !field.required;
    const value=data[field.key];
    if (field.enum && !field.enum.includes(value)) return false;
    if (field.type==='boolean') return typeof value==='boolean';
    if (field.type==='string') return typeof value==='string' && value.length<=250 &&
      [...value].length>=field.minLength && [...value].length<=field.maxLength && !/[\x00-\x1f\x7f]/.test(value);
    return Number.isFinite(value) && (field.type==='number'||Number.isSafeInteger(value)) &&
      value>=field.minimum && value<=field.maximum;
  });
}

// Ignore any undeclared state or unexpected field from an isolated template.
// Only state identities and loop identifiers cross back to the controller.
export function normalizeFeedback(design, raw) {
  const catalog = design.catalog;
  const slots = [], loops = [];
  if (catalog) {
    if (!Array.isArray(raw?.slots) || raw.slots.length !== catalog.slots.length) throw Error('Missing state feedback');
    for (const entry of raw.slots) {
      const {slotId, stateId, status} = entry;
      if (status!==(stateId ? 'on' : 'off') || (!stateId && stateId!==null)) throw Error('Unconfirmed slot');
      if (slots.some(item=>item.slotId===slotId) || !catalog.slots.some(slot=>slot.id===slotId) ||
          (stateId && !byState(catalog,slotId,stateId))) throw Error('Unknown state');
      slots.push({ slotId, stateId:stateId || null });
    }
  }
  if (Array.isArray(raw?.loops)) for (const loop of raw.loops.slice(0,128)) {
    if (!validId(loop?.groupId) || catalog && !slots.some(s=>s.slotId===loop.slotId && s.stateId)) continue;
    loops.push({slotId:catalog ? loop.slotId : null, groupId:loop.groupId, paused:typeof loop.paused==='boolean' ? loop.paused : null});
  }
  return { slots, loops };
}

export function liveState(design, previous, action, values, raw) {
  const feedback=normalizeFeedback(design,raw);
  if (!design.catalog) return {feedback, values:['next','goto','control'].includes(action) ? previous.values : values};
  const selected=action==='play' ? values : action==='control' && values.id.startsWith('transition.') ? values.payload : null;
  const slots={};
  for (const {slotId,stateId} of feedback.slots) {
    if (!stateId) continue;
    const update=selected?.slotId===slotId && selected.stateId===stateId;
    const earlier=previous?.slots?.[slotId];
    const data=update ? selected.data : earlier?.stateId===stateId ? earlier.data : undefined;
    const rowId=earlier?.stateId===stateId ? earlier.rowId : undefined;
    Object.defineProperty(slots,slotId,{value:{stateId,data,...(rowId?{rowId}:{})},enumerable:true});
  }
  return {feedback,slots,values:{}};
}

export function matchesTake(item, request) {
  const {slotId,stateId}=request;
  return stateId ? bySlot(item,slotId)?.stateId===stateId : !bySlot(item,slotId);
}
export const initialValues = target => ({
  slots:{ [target.slotId]: {stateId:target.stateId,data:target.data} }
});
