import { dataFromSchemaDefaults, mountOGrafGraphic } from './ograf-player.js';

// The frame has no cookies or shared origin. Only its creating controller receives this channel.
const { host, manifest } = document.body.dataset;
const manifestUrl = new URL(manifest, document.URL).href;
let player, defaults, catalog, actions, stepCount;
const loopActions = ['loop.pause', 'loop.resume', 'loop.next'];
const loopState = new Map();
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const only = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const hasSlot = id => catalog?.slots.some(slot => slot.id === id);
const hasGroup = (action, groupId) => {
  const ids = action?.schema?.properties?.groupId?.enum;
  return Array.isArray(ids) && ids.includes(groupId);
};

function selection(slotId, stateId, data) {
  const state = catalog.states.find(item => item.slotId === slotId && item.id === stateId);
  if (!state || !object(data) || Object.entries(data).some(([key, value]) =>
    !Object.hasOwn(state.schema.properties, key) || !validScalar(state.schema.properties[key], value))) throw Error();
  return { stateId, data };
}

function startup(values = {}) {
  // Studio examples ship with several lanes already selected. Never take
  // those defaults to output when the operator only previewed one lane.
  const requested = values.slots ?? {};
  if (!only(values, ['slots']) || !object(requested) || !Object.keys(requested).every(hasSlot)) throw Error();
  let chosen = false;
  return { slots: Object.fromEntries(catalog.slots.map(({ id }) => {
    if (!Object.hasOwn(requested, id)) return [id, { stateId: '', data: {} }];
    const entry = requested[id];
    if (!only(entry, ['stateId', 'data'])) throw Error();
    if (entry.stateId === '') return [id, { stateId: '', data: {} }];
    if (chosen) throw Error();
    chosen = true;
    return [id, selection(id, entry.stateId, entry.data)];
  })) };
}

// Only status and public identifiers cross the frame boundary. In particular,
// never post the Studio snapshot itself (it includes scripts' errors and copy).
function feedback() {
  if (!player) return;
  if (!catalog) return { slots: [], loops: Array.from(loopState, ([groupId, paused]) => ({ slotId: null, groupId, paused })) };
  const snapshot = player.element.getPlayoutSnapshot();
  const slots = catalog.slots.map(({ id: slotId, stateIds }) => {
    const item = snapshot.slots[slotId];
    const stateId = item?.current?.stateId ?? null;
    const invalid = stateId !== null && !stateIds.includes(stateId);
    const status = !snapshot.loaded || snapshot.error || !item || item.error || invalid ? 'error' :
      item.pending || item.transition ? 'pending' : stateId ? 'on' : 'off';
    return { slotId, stateId: invalid ? null : stateId, status };
  });
  const loops = snapshot.loops.filter(item => hasSlot(item.slotId) && typeof item.groupId === 'string' &&
    item.groupId.length <= 128 && typeof item.paused === 'boolean' &&
    actions.some(action => loopActions.includes(action?.id) && hasGroup(action, item.groupId)))
    .map(({ slotId, groupId, paused }) => ({ slotId, groupId, paused }));
  return { slots, loops };
}

function resetLoops() {
  // Single graphics expose commands but no playout snapshot. A declared group
  // has unknown pause state until the player acknowledges a pause or resume.
  loopState.clear();
  if (catalog) return;
  for (const action of actions) {
    if (!loopActions.includes(action?.id)) continue;
    const ids = action.schema?.properties?.groupId?.enum;
    if (Array.isArray(ids)) for (const id of ids) {
      if (typeof id === 'string' && id.trim() && id.length <= 128) loopState.set(id, null);
    }
  }
}

const reserved = new Set(['__proto__', 'prototype', 'constructor']);
const timerId = /^clock:([A-Za-z0-9_!~*'().%-]+):(start|pause|reset|restart)$/;
function validScalar(field, value) {
  if (field.enum !== undefined && (!Array.isArray(field.enum) || field.enum.length > 64 || !field.enum.includes(value))) return false;
  if (field.type === 'boolean') return typeof value === 'boolean';
  if (field.type === 'string') {
    if (typeof value !== 'string' || value.length > 500 || /[\u0000-\u001f\u007f]/u.test(value)) return false;
    const length = [...value].length;
    return length <= 250 && length >= (field.minLength ?? 0) && length <= (field.maxLength ?? 250);
  }
  return (field.type === 'number' || field.type === 'integer' && Number.isInteger(value)) &&
    Number.isFinite(value) && Math.abs(value) <= 1e9 && value >= (field.minimum ?? -1e9) && value <= (field.maximum ?? 1e9);
}

function checkAction(definitions, actionId, data) {
  const matching = definitions.filter(item => item?.id === actionId);
  if (matching.length !== 1 || typeof actionId !== 'string' || !object(data) || reserved.has(actionId)) throw Error();
  const schema = matching[0].schema;
  const properties = schema?.properties ?? {};
  if ((schema && schema.type !== 'object') || !object(properties) || Object.keys(properties).length > 16 ||
      schema?.required?.some(key => !Object.hasOwn(data, key))) throw Error();
  const timer = actionId.length <= 512 && timerId.exec(actionId);
  if (timer) {
    const layer = decodeURIComponent(timer[1]);
    if (encodeURIComponent(layer) !== timer[1] || /[\u0000-\u001f\u007f]/u.test(layer) ||
      Object.keys(properties).length || Object.keys(data).length) throw Error();
    return;
  }
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._:-]{0,127}$/.test(actionId) ||
    /^(?:transition|template|graphic|loop|play|stop|next|update|load|unload|clear|out|cut|take|clock)(?:[.:]|$)/i.test(actionId)) throw Error();
  for (const [key, value] of Object.entries(data)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(key) || reserved.has(key) || !Object.hasOwn(properties, key) ||
        !validScalar(properties[key], value)) throw Error();
  }
}

async function control({ id, payload }, expectedSlot, start) {
  if (!object(payload)) throw Error();
  const { slotId, stateId, data, groupId } = payload;
  // Studio rules and timers can change a lane while the operator is looking
  // at the last reply. Compare the settled runtime state on this exact frame
  // before dispatch, including for CLEAR and TAKE on an expected empty lane.
  const snapshot = feedback();
  if (catalog) {
    if (!only(expectedSlot, ['slotId', 'stateId']) || expectedSlot.slotId !== slotId) throw Error();
    const current = snapshot.slots.find(slot => slot.slotId === slotId);
    if (!current || current.stateId !== expectedSlot.stateId ||
      current.status !== (expectedSlot.stateId === null ? 'off' : 'on')) throw Error();
  }
  if (id === 'graphic.action') {
    if (catalog || !only(payload, ['actionId', 'data'])) throw Error();
    const params = data === undefined ? {} : data;
    checkAction(actions, payload.actionId, params);
    await player.action(payload.actionId, params);
    return;
  }
  const commands = actions.filter(item => item?.id === id);
  if (commands.length !== 1) throw Error();
  const action = commands[0];
  if (loopActions.includes(id)) {
    if (!only(payload, catalog ? ['slotId', 'groupId'] : ['groupId']) || !hasGroup(action, groupId) ||
      !snapshot.loops.some(item => item.slotId === (catalog ? slotId : null) && item.groupId === groupId)) throw Error();
    await player.action(id, payload);
    if (!catalog && id !== 'loop.next') loopState.set(groupId, id === 'loop.pause');
    return;
  }
  // An omitted slotId makes Studio's transition.clear clear *every* lane.
  if (!hasSlot(slotId)) throw Error();
  if (id === 'template.action') {
    const { actionId } = payload;
    if (!only(payload, ['slotId', 'stateId', 'actionId', 'data']) || !stateId || expectedSlot.stateId !== stateId) throw Error();
    const lane = action.schema.allOf.filter(branch => branch.if?.properties?.slotId?.const === slotId);
    if (lane.length !== 1 || !action.schema.properties.slotId.enum.includes(slotId) ||
      !action.schema.properties.actionId.enum.includes(actionId) ||
      !lane[0].then.properties.actionId.enum.includes(actionId)) throw Error();
    const state = catalog.states.find(item => item.slotId === slotId && item.id === stateId);
    const params = data === undefined ? {} : data;
    checkAction(state.actions, actionId, params);
    // stateId is a local guard. It is not a valid Studio template.action key.
    await player.action(id, { slotId, actionId, ...(Object.keys(params).length ? { data: params } : {}) });
    return;
  }
  if (id === 'transition.take' || id === 'transition.patch') {
    if (!only(payload, ['slotId', 'stateId', 'data'])) throw Error();
    selection(slotId, stateId, data);
    if (id === 'transition.patch' && (!Object.keys(data).length || expectedSlot.stateId !== stateId)) throw Error();
  } else if (!['transition.out', 'transition.clear'].includes(id) || !only(payload, ['slotId'])) throw Error();
  await player.action(id, payload, id === 'transition.take' && start?.mode === 'preview' ? { skipAnimation:true } : {});
}

window.addEventListener('pagehide', () => { void player?.dispose().catch(() => {}); });
function connect(event) {
  if (event.source !== parent || event.origin !== host || event.data !== 'madar.rehearsal' || !event.ports[0]) return;
  window.removeEventListener('message', connect);
  const port = event.ports[0];
  port.onmessage = async ({ data: { action, values, id, firstStep, expectedSlot, start } }) => {
    try {
      let currentStep;
      if (action === 'play' && !player) {
        const response = await fetch(manifestUrl, { credentials: 'omit', redirect: 'error' });
        if (!response.ok) throw Error();
        const graphic = await response.json();
        stepCount = graphic.stepCount ?? 1;
        actions = Array.isArray(graphic.customActions) ? graphic.customActions : [];
        catalog = graphic.v_ografDiscovery?.kind === 'package' ? graphic.v_ografDiscovery.catalog : undefined;
        defaults = catalog ? {} : dataFromSchemaDefaults(graphic.schema) ?? {};
        const data = catalog ? startup(values) : { ...defaults, ...values };
        const container = document.querySelector('#stage');
        player = await mountOGrafGraphic({ container, manifestUrl,
          renderCharacteristics: { accessToPublicInternet: false }, data });
        const { width, height } = player.renderCharacteristics.resolution;
        container.style.maxWidth = (100 * width / height) + 'vh';
        const skipAnimation = start?.mode === 'preview';
        const goto = skipAnimation ? start.step : firstStep || catalog ? 0 : stepCount - 1;
        if (!Number.isSafeInteger(goto) || goto < 0 || goto >= stepCount || (catalog && goto !== 0)) throw Error();
        currentStep = (await player.play({ goto, skipAnimation }))?.currentStep;
        resetLoops();
        if (catalog && feedback().slots.some(slot => slot.status !== (data.slots[slot.slotId].stateId ? 'on' : 'off') ||
          (slot.stateId ?? '') !== data.slots[slot.slotId].stateId)) throw Error();
      } else if (action === 'inspect' && player) {
        port.postMessage({ id, action, ok: true, feedback: feedback() });
        return;
      } else if (action === 'control' && player) {
        await control(values, expectedSlot, start);
      } else if (action === 'next' && player && !catalog) {
        currentStep = (await player.next())?.currentStep;
        resetLoops();
      } else if (action === 'goto' && player && !catalog && only(values, ['step']) &&
        Number.isSafeInteger(values.step) && values.step >= 0 && values.step < stepCount) {
        currentStep = (await player.play({ goto: values.step, skipAnimation: false }))?.currentStep;
        resetLoops();
      } else if (action === 'update' && player && !catalog) {
        await player.update({ ...defaults, ...values });
        resetLoops();
      } else if (action === 'stop' && player) {
        await player.stop({ skipAnimation: false });
        await player.dispose();
        player = null;
      } else throw Error();
      port.postMessage({ id, action, ok: true, currentStep, feedback: feedback() });
    } catch {
      let state;
      try { state = feedback(); } catch { /* Runtime feedback unavailable. */ }
      port.postMessage({ id, action, ok: false, feedback: state });
    }
  };
}
window.addEventListener('message', connect);
