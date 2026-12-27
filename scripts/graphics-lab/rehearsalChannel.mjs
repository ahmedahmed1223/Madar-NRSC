import { openBus, heartbeat, stale, recent } from './rehearsalStage.mjs';

export function openChannel(cues, designs, restore) {
  const bus = openBus();
  const controller = crypto.randomUUID();
  document.querySelector('.mode').textContent = 'المعاينة مستقلة عن الخرج';
  const panel = document.getElementById('program');
  panel.hidden = false;
  const status = document.getElementById('program-state');
  const review = document.getElementById('review');
  const button = action => panel.querySelector('[data-action="' + action + '"]');
  let target, lease, lastSeen, pending, current, preview, reviewed, problem, reconciling, stageBusy;
  let sequence = 0;
  const ping = () => bus.postMessage({ controller, action: 'ping', time: Date.now() });
  function refresh() {
    const cue = current && cues[current.index];
    const waiting = !target || !!pending || stageBusy;
    button('play').disabled = waiting || !!cue || !preview || !!reviewed;
    button('update').disabled = waiting || !cue || preview?.index !== current.index || !designs[cue.file].fields.length;
    button('next').disabled = waiting || !cue || current.step + 1 >= designs[cue.file].stepCount;
    button('stop').disabled = waiting || !cue;
    button('cut').disabled = !target || (!cue && !pending && !stageBusy && !problem);
    review.hidden = !reviewed;
    const summary = cue ? 'الظهور ' + (current.index + 1) + ' · ' + designs[cue.file].name +
      ' · الخطوة ' + (current.step + 1) + ' من ' + designs[cue.file].stepCount : null;
    status.textContent = problem || (!target ? 'بانتظار نافذة الخرج' : pending || stageBusy ? 'بانتظار تأكيد نافذة الخرج…' :
      summary || 'نافذة الخرج فارغة. عاين الظهور أولًا ثم أكّد إرساله.');
  }
  function disconnected() {
    target = lease = current = pending = reviewed = undefined;
    problem = 'انقطع الاتصال بنافذة الخرج. تحقّق منها قبل إعادة الإرسال.';
    refresh();
  }
  bus.onmessage = ({ data }) => {
    if (!data.stageId || !data.lease || !recent(data.time) || data.owner !== controller) return;
    if (target && data.stageId !== target) return;
    if (lease !== data.lease) {
      pending = reviewed = undefined;
      reconciling = true;
      lease = data.lease;
    }
    target = data.stageId;
    lastSeen = performance.now();
    if (data.ack && data.ack !== pending?.id) return;
    if (pending && !data.ack) return;
    pending = undefined;
    current = data.current;
    stageBusy = data.state === 'busy';
    if (reconciling && !stageBusy) {
      reconciling = false;
      problem = '';
      if (current) restore?.(current);
    }
    if (data.ok === false || data.state === 'error') {
      problem = 'تعذّر تأكيد الأمر في نافذة الخرج. راجع النافذة قبل المتابعة.';
    } else if (data.ok || !current) problem = '';
    refresh();
  };
  function send(action) {
    if (!target || ((pending || stageBusy) && action !== 'cut' && action !== 'release')) return;
    if (performance.now() - lastSeen > stale) return disconnected();
    const id = crypto.randomUUID();
    problem = '';
    pending = { id, time: performance.now() };
    bus.postMessage({ controller, target, lease, sequence: ++sequence, time: Date.now(), id, action, index: current?.index ?? preview?.index,
      values: action === 'play' || action === 'update' ? preview.values : undefined });
    reviewed = null;
    refresh();
  }
  button('play').onclick = () => {
    reviewed = preview;
    document.getElementById('review-message').textContent = 'إرسال الظهور ' + (preview.index + 1) +
      ' من الخطوة الأولى إلى نافذة الخرج؟ قد يصل إلى مخرج متصل.';
    refresh();
  };
  button('confirm').onclick = () => {
    if (reviewed && reviewed === preview && !current) send('play');
  };
  button('cancel').onclick = () => { reviewed = null; refresh(); };
  for (const action of ['update', 'next', 'stop', 'cut']) button(action).onclick = () => send(action);
  const timer = setInterval(() => {
    if (target && (performance.now() - lastSeen > stale || (pending && performance.now() - pending.time > 17000))) {
      disconnected();
    }
    ping();
  }, heartbeat);
  window.addEventListener('pagehide', () => {
    clearInterval(timer);
    if (target) send('release');
    bus.close();
  });
  ping();
  refresh();
  return { preview(next) { if (reviewed !== next) reviewed = null; preview = next; refresh(); } };
}
