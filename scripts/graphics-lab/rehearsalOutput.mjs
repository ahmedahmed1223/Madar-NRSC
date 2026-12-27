import { createStage } from './rehearsal.mjs';
import { openBus, heartbeat, stale, recent } from './rehearsalStage.mjs';

const stage = createStage(document.body);
const stageId = crypto.randomUUID();
const bus = openBus();
let owner, lease, lastContact, pending, current, sequence;
const setState = state => { document.body.dataset.state = state; };
function clear(state) {
  pending = current = undefined;
  stage.cut();
  setState(state);
}
function reply(ack, ok) {
  bus.postMessage({ stageId, owner, lease, ack, ok, state: document.body.dataset.state, current, time: Date.now() });
}

async function start() {
  const response = await fetch('rundown.json', { credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw Error();
  const { output, independentOutput, cues, designs } = await response.json();
  if (!output) throw Error();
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
    const { action, id, index, values } = data;
    if (!owner || data.target !== stageId || data.lease !== lease || !id ||
        !Number.isSafeInteger(data.sequence) || data.sequence <= sequence) return;
    sequence = data.sequence;
    if (action === 'release') return release();
    if (action === 'cut') {
      clear('stopped');
      reply(id, true);
      return;
    }
    if (pending || !['play', 'update', 'next', 'stop'].includes(action)) return;
    const cue = cues[index];
    if (!cue || (action === 'play' ? !!current : current?.index !== index) ||
        (action === 'next' && current.step + 1 >= designs[cue.file].stepCount)) return reply(id, false);
    pending = id;
    setState('busy');
    try {
      await stage.run(action, cue.frame, values, true);
      if (pending !== id) return; // A cut takes priority over an earlier command.
      if (action === 'play') current = { index, step: 0, values };
      if (action === 'next') current.step++;
      if (action === 'update') current.values = values;
      if (action === 'stop') current = undefined;
      pending = undefined;
      setState(current ? 'playing' : 'stopped');
      reply(lease === data.lease ? id : undefined, true);
    } catch {
      if (pending !== id) return;
      clear('error');
      reply(lease === data.lease ? id : undefined, false);
    }
  };
  setInterval(expire, heartbeat);
}
window.addEventListener('pagehide', () => { clear('stopped'); bus.close(); });
void start().catch(() => clear('error'));
