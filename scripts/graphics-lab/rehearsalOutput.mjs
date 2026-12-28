import { createStage } from './rehearsal.mjs';
import { openBus, heartbeat, stale, recent, layerRevision, cueIdentity } from './rehearsalStage.mjs';
import { byState, stateData, validControl, liveState, initialValues, matchesTake } from './operatorStates.mjs';

const stageId = crypto.randomUUID();
const bus = openBus();
const stages = new Map();
let owner, lease, lastContact, pending, selectedLayer, sequence;
let route, sceneRoute;
const setState = state => { document.body.dataset.state = state; };
const snapshot = () => [...stages.values()].map(item => item.current).filter(Boolean).sort((a, b) => a.layer - b.layer);
function mount(layer) {
  const node = document.createElement('div');
  node.className = 'output-layer';
  node.dataset.layer = String(layer);
  node.style.zIndex = String(layer);
  // Inserting a lower layer must never detach and reload a running frame.
  const above = [...document.querySelectorAll('.output-layer')].find(other => Number(other.dataset.layer) > layer);
  document.body.insertBefore(node, above ?? null);
  const item = { node, stage: createStage(node) };
  stages.set(layer, item);
  return item;
}
function remove(layer) {
  if (pending?.layer === layer) pending = undefined;
  const item = stages.get(layer);
  item.stage.cut();
  item.node.remove();
  stages.delete(layer);
  if (!stages.size) {
    sceneRoute = undefined;
    window.madarHistory?.bindScene?.(null);
  }
  if (selectedLayer === layer) selectedLayer = snapshot().at(-1)?.layer;
}
function clear(state) {
  for (const layer of stages.keys()) remove(layer);
  setState(state);
}
function reply(ack, ok) {
  bus.postMessage({ stageId, owner, lease, ack, ok, state: document.body.dataset.state,
    layers: snapshot(), selectedLayer, pending, route: route(), time: Date.now() });
}

async function start() {
  const response = await fetch('rundown.json', { credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw Error();
  const { output, independentOutput, requireDeviceStatus, cues, designs } = await response.json();
  if (!output) throw Error();
  // Browser rehearsals have no hardware. The desktop must positively
  // identify the same route at review and execution, including re-arms.
  route = () => {
    const value = requireDeviceStatus ? window.madarHistory?.route?.() ?? null : 'local';
    // An old composition can be cleared after disconnect but must never
    // join a new device session via a subsequent update or another layer.
    if (sceneRoute && sceneRoute !== value && !(sceneRoute.startsWith('local:') && value?.startsWith('local:'))) return null;
    return value;
  };
  // Only the trusted output window records acknowledged actions. Never journal a preview or a failed command.
  function record(action, index, current, control) {
    if (!window.madarHistory) return;
    try {
      const cue = cues[index];
      window.madarHistory.record(cue ? { action, index, layer: cue.layer, identity: cueIdentity(cue),
        step: current?.step, values: current?.values, slotId: control?.payload?.slotId,
        stateId: control?.payload?.stateId, groupId: control?.payload?.groupId } : { action });
    } catch { /* Local history cannot interrupt output. */ }
  }
  function release() {
    // Only the dedicated host keeps its verified stage alive without a controller.
    // Do not dispose, remount or reissue a command when replacing that window.
    if (!independentOutput) clear('stopped');
    owner = lease = undefined;
  }
  function expire() {
    if (owner && performance.now() - lastContact > stale) release();
  }
  setState('ready');
  bus.onmessage = async ({ data }) => {
    expire();
    if (!data.controller || !recent(data.time) || (owner && owner !== data.controller)) return;
    if (data.action === 'ping') {
      if (!owner) {
        owner = data.controller;
        lease = crypto.randomUUID();
        sequence = 0;
      }
      lastContact = performance.now();
      reply();
      return;
    }
    const { action, id, index, values, layer, revision, start } = data;
    if (!owner || data.target !== stageId || data.lease !== lease || !id ||
        !Number.isSafeInteger(data.sequence) || data.sequence <= sequence) return;
    sequence = data.sequence;
    if (action === 'release') return release();
    if (action === 'cut-all') {
      if (pending || !stages.size || data.route !== route() || revision !== layerRevision(snapshot())) return reply(id, false);
      clear('stopped');
      record(action);
      return reply(id, true);
    }
    const cue = Number.isSafeInteger(index) && cues[index];
    if (!cue || layer !== cue.layer) return reply(id, false);
    const existing = stages.get(layer);
    const current = existing?.current;
    if (action === 'cut') {
      // A cut supersedes a transition on that layer, even before its first frame.
      const subject = pending ?? current;
      if (!existing || subject?.index !== index || revision !== subject.revision) return reply(id, false);
      remove(layer);
      setState(stages.size ? 'playing' : 'stopped');
      record(action, index, current);
      return reply(id, true);
    }
    const design = designs[cue.file];
    const entering = action === 'play' || action === 'control' && values?.id === 'transition.take';
    const fromPreview = start?.mode === 'preview';
    if (entering && (!start || (!fromPreview && start.mode !== 'restart') ||
        !Number.isSafeInteger(start.step) || start.step < 0 || start.step >= design.stepCount ||
        ((!fromPreview || design.catalog) && start.step !== 0) ||
        (fromPreview && design.kind === 'madar' && (!Number.isFinite(start.startedAt) || start.startedAt <= 0 ||
          start.startedAt > performance.timeOrigin + performance.now())))) return reply(id, false);
    if (pending || !['play', 'update', 'next', 'goto', 'stop', 'control'].includes(action) ||
        (action !== 'stop' && (!data.route || data.route !== route())) ||
        (action === 'play' ? !!existing : current?.index !== index || current.revision !== revision) ||
        (current?.uncertain && action!=='stop') ||
        (action==='goto' && (design.catalog || !Number.isSafeInteger(values?.step) || values.step<0 || values.step>=design.stepCount)) ||
        (action === 'next' && current.step + 1 >= design.stepCount) ||
        (design.catalog && (action === 'next' || action === 'update')) ||
        (design.catalog && action === 'play' && !stateData(byState(design.catalog,values?.slotId,values?.stateId),values?.data)) ||
        (action === 'control' && !validControl(design,current,values))) return reply(id, false);
    pending = { index, layer, revision: id };
    setState('busy');
    if (!stages.size) {
      sceneRoute = data.route;
      window.madarHistory?.bindScene?.(sceneRoute);
    }
    const item = existing ?? mount(layer);
    // Suppress intermediate frames until a newly mounted TAKE confirms
    // the preview step. Never hide an existing layer or a sibling slot.
    if (!existing && fromPreview) item.node.style.visibility = 'hidden';
    try {
      const input = design.catalog && action === 'play' ? initialValues(values) : values;
      const slotId=action==='control' && design.catalog ? values.payload.slotId : null;
      const expectedSlot=slotId ? {slotId,stateId:current.slots[slotId]?.stateId ?? null} : undefined;
      const result = await item.stage.run(action, cue.frame, input, true, expectedSlot, entering ? start : undefined);
      if (pending?.revision !== id) return;
      if (action === 'play' && data.route !== route()) throw Error('Device status changed during entry');
      const reported=result.currentStep;
      // Studio templates may hold or skip steps. The runtime's zero-based
      // acknowledgement wins when present. Legacy templates can omit it.
      if (reported !== undefined && (!Number.isSafeInteger(reported) || reported < 0 ||
          reported >= designs[cue.file].stepCount)) throw Error('Invalid OGraf step');
      if (action === 'play' && fromPreview && !design.catalog && design.stepCount > 1 &&
          reported !== start.step) throw Error('Preview step was not acknowledged');
      let ok=true;
      if (action === 'stop') {
        remove(layer);
      } else {
        selectedLayer = layer;
        const step = action === 'update' || action === 'control' ? current.step :
          reported ?? (action === 'play' ? 0 : action==='goto' ? values.step : current.step + 1);
        item.current = { index, layer, revision: id, step, ...liveState(design,current,action,values,result.feedback) };
        const rowId=typeof data.rowId==='string' && data.rowId.length<=64 ? data.rowId : undefined;
        if (!design.catalog) item.current.rowId=action==='play'||action==='update' ? rowId : current.rowId;
        if (design.catalog) {
          const requested=action==='play' ? values : values.id.startsWith('transition.') ? values.payload : null;
          ok=!requested || matchesTake(item.current,requested);
          if (!existing && !ok) throw Error('Initial state was not acknowledged');
          if (ok && requested?.stateId) item.current.slots[requested.slotId].rowId=rowId;
          if (!item.current.feedback.slots.some(slot=>slot.stateId)) remove(layer);
        }
      }
      if (!existing && fromPreview) item.node.style.visibility = '';
      pending = undefined;
      setState(stages.size ? 'playing' : 'stopped');
      if (ok) record(action==='control' ? values.id : action, index, item.current,
        action==='control' ? values : design.catalog && action==='play' ? {payload:values} : null);
      reply(lease === data.lease ? id : undefined, ok);
    } catch (error) {
      if (pending?.revision !== id) return;
      // A rejected state change must not tear down sibling slots. Acknowledge
      // the failure and invalidate every pending review for this revision.
      if (['control','goto'].includes(action) && current && existing) {
        pending=undefined;
        item.current={...current, revision:id, uncertain:true};
        if (error.feedback) {
          try {
            item.current={...current, revision:id, ...liveState(design,current,'control',{id:'failed'},error.feedback)};
          } catch { /* keep unverified until the operator clears the layer */ }
        }
        setState('playing');
        return reply(lease===data.lease ? id : undefined,false);
      }
      remove(layer);
      setState(stages.size ? 'playing' : 'error');
      reply(lease === data.lease ? id : undefined, false);
    }
  };
  setInterval(expire, heartbeat);
}
window.addEventListener('pagehide', () => {
  clear('stopped');
  if (owner && lease) bus.postMessage({ stageId, owner, lease, closing:true, time:Date.now() });
  bus.close();
});
void start().catch(() => clear('error'));
