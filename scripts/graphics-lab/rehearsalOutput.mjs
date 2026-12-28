import { createStage } from './rehearsal.mjs';
import { openBus, heartbeat, stale, recent, layerRevision, cueIdentity } from './rehearsalStage.mjs';

const stageId = crypto.randomUUID();
const bus = openBus();
const stages = new Map();
let owner, lease, lastContact, pending, selectedLayer, sequence;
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
  if (selectedLayer === layer) selectedLayer = snapshot().at(-1)?.layer;
}
function clear(state) {
  for (const layer of stages.keys()) remove(layer);
  setState(state);
}
function reply(ack, ok) {
  bus.postMessage({ stageId, owner, lease, ack, ok, state: document.body.dataset.state,
    layers: snapshot(), selectedLayer, pending, time: Date.now() });
}

async function start() {
  const response = await fetch('rundown.json', { credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw Error();
  const { output, independentOutput, cues, designs } = await response.json();
  if (!output) throw Error();
  // Only the trusted output window records acknowledged actions. Never journal a preview or a failed command.
  function record(action, index, current) {
    if (!window.madarHistory) return;
    try {
      const cue = cues[index];
      window.madarHistory.record(cue ? { action, index, layer: cue.layer, identity: cueIdentity(cue),
        step: current?.step, values: current?.values } : { action });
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
    const { action, id, index, values, layer, revision } = data;
    if (!owner || data.target !== stageId || data.lease !== lease || !id ||
        !Number.isSafeInteger(data.sequence) || data.sequence <= sequence) return;
    sequence = data.sequence;
    if (action === 'release') return release();
    if (action === 'cut-all') {
      if (pending || !stages.size || revision !== layerRevision(snapshot())) return reply(id, false);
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
    if (pending || !['play', 'update', 'next', 'stop'].includes(action) ||
        (action === 'play' ? !!existing : current?.index !== index || current.revision !== revision) ||
        (action === 'next' && current.step + 1 >= designs[cue.file].stepCount)) return reply(id, false);
    pending = { index, layer, revision: id };
    setState('busy');
    const item = existing ?? mount(layer);
    try {
      const reported = await item.stage.run(action, cue.frame, values, true);
      if (pending?.revision !== id) return;
      // Studio templates may hold or skip steps. The runtime's zero-based
      // acknowledgement wins when present. Legacy templates can omit it.
      if (reported !== undefined && (!Number.isSafeInteger(reported) || reported < 0 ||
          reported >= designs[cue.file].stepCount)) throw Error('Invalid OGraf step');
      pending = undefined;
      if (action === 'stop') {
        remove(layer);
      } else {
        selectedLayer = layer;
        const step = action === 'update' ? current.step : reported ?? (action === 'play' ? 0 : current.step + 1);
        item.current = { index, layer, revision: id, step,
          values: action === 'next' ? current.values : values };
      }
      setState(stages.size ? 'playing' : 'stopped');
      record(action, index, item.current);
      reply(lease === data.lease ? id : undefined, true);
    } catch {
      if (pending?.revision !== id) return;
      remove(layer);
      setState(stages.size ? 'playing' : 'error');
      reply(lease === data.lease ? id : undefined, false);
    }
  };
  setInterval(expire, heartbeat);
}
window.addEventListener('pagehide', () => { clear('stopped'); bus.close(); });
void start().catch(() => clear('error'));
