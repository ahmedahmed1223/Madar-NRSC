import { openBus, heartbeat, stale, recent, layerRevision } from './rehearsalStage.mjs';

export function openChannel(cues, designs, restore) {
  const bus = openBus();
  const controller = crypto.randomUUID();
  document.querySelector('.mode').textContent = 'المعاينة مستقلة عن الخرج';
  const panel = document.getElementById('program');
  panel.hidden = false;
  const status = document.getElementById('program-state');
  const review = document.getElementById('review');
  const picker = document.getElementById('active-layer');
  const button = action => panel.querySelector('[data-action="' + action + '"]');
  let target, lease, lastSeen, pending, current, preview, reviewed, problem, reconciling, transition, previewBusy;
  let layers = [], sequence = 0, displayed;
  const ping = () => bus.postMessage({ controller, action: 'ping', time: Date.now() });
  const occupied = () => preview && layers.find(item => item.layer === cues[preview.index].layer);
  function summary(item) {
    const design = designs[cues[item.index].file];
    return 'الطبقة ' + item.layer + ' · الظهور ' + (item.index + 1) + ' · ' + design.name +
      ' · الخطوة ' + (item.step + 1) + ' من ' + design.stepCount;
  }
  function refresh() {
    const cue = current && cues[current.index];
    const waiting = !target || !!pending || !!transition;
    const conflict = occupied();
    const focus = transition ?? current;
    const revision = layerRevision(layers) + '/' + (transition?.revision ?? '');
    // Preserve focus and the open native menu during the stage heartbeat.
    if (displayed !== revision) {
      displayed = revision;
      picker.replaceChildren(...layers.map(item => new Option(summary(item), String(item.layer))));
      if (transition && !layers.some(item => item.layer === transition.layer)) {
        picker.add(new Option('الطبقة ' + transition.layer + ' · قيد التنفيذ', String(transition.layer)));
      }
    }
    document.getElementById('output-layers').hidden = !focus;
    if (focus) picker.value = String(focus.layer);
    picker.disabled = waiting;
    document.getElementById('layer-details').textContent = transition ?
      'القطع الفوري يلغي الأمر ويزيل الطبقة ' + transition.layer + ' وحدها.' :
      cue ? 'القصة ' + cue.storyId + ' · ' + Object.values(current.values).join(' · ') : '';
    button('inspect').disabled = waiting || !cue || !!previewBusy;
    button('play').disabled = waiting || !!conflict || !preview || !!reviewed;
    button('update').disabled = waiting || !cue || preview?.index !== current.index || !designs[cue.file].fields.length;
    button('next').disabled = waiting || !cue || current.step + 1 >= designs[cue.file].stepCount;
    button('stop').disabled = waiting || !cue;
    button('cut').disabled = !target || !!pending?.cutting || (!cue && !transition);
    button('cut').title = focus ? 'قطع الطبقة ' + focus.layer + ' وحدها' : '';
    button('cut-all').disabled = waiting || !layers.length || !!reviewed;
    review.hidden = !reviewed;
    button('confirm').textContent = reviewed?.action === 'cut-all' ? 'تأكيد قطع جميع الطبقات' : 'تأكيد الإرسال';
    const collision = conflict && conflict.index !== preview.index ?
      'الطبقة ' + conflict.layer + ' مشغولة. أوقف ظهورها قبل إرسال البديل. ' : '';
    status.textContent = problem || (!target ? 'بانتظار نافذة الخرج' : transition ?
      'بانتظار تأكيد الطبقة ' + transition.layer + '…' : pending ? 'بانتظار تأكيد نافذة الخرج…' :
      cue ? collision + summary(current) : 'نافذة الخرج فارغة. عاين الظهور أولًا ثم أكّد إرساله.');
  }
  function disconnected() {
    target = lease = current = pending = reviewed = transition = undefined;
    layers = [];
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
    const selection = reconciling || pending?.action === 'play' ? data.selectedLayer : current?.layer;
    pending = undefined;
    layers = data.layers;
    transition = data.pending;
    current = layers.find(item => item.layer === selection) ?? layers.at(-1);
    if (reviewed && reviewed.revision !== layerRevision(layers)) reviewed = undefined;
    if (reconciling && !transition) {
      reconciling = false;
      problem = '';
      if (current) restore(current);
    }
    if (data.ok === false || data.state === 'error') {
      problem = 'تعذّر تأكيد الأمر في نافذة الخرج. راجع النافذة قبل المتابعة.';
    } else if (data.ok || !current) problem = '';
    refresh();
  };
  function send(action) {
    if (!target || ((pending || transition) && action !== 'cut' && action !== 'release')) return;
    if (performance.now() - lastSeen > stale) return disconnected();
    const id = crypto.randomUUID();
    const subject = action === 'play' ? preview : transition ?? current;
    const index = subject?.index;
    const layer = cues[index]?.layer;
    const revision = action === 'cut-all' ? reviewed.revision : subject?.revision;
    problem = '';
    const cutting = action === 'cut' || action === 'cut-all';
    pending = { id, action, cutting, time: performance.now() };
    transition = cutting || action === 'release' ? undefined : { index, layer, revision: id };
    bus.postMessage({ controller, target, lease, sequence: ++sequence, time: Date.now(), id, action, index, layer, revision,
      values: action === 'play' || action === 'update' ? preview.values : undefined });
    reviewed = null;
    refresh();
  }
  picker.onchange = () => {
    current = layers.find(item => String(item.layer) === picker.value);
    reviewed = null;
    refresh();
  };
  button('inspect').onclick = () => {
    reviewed = null;
    restore(current, true);
  };
  button('play').onclick = () => {
    reviewed = { action: 'play', preview, revision: layerRevision(layers) };
    document.getElementById('review-message').textContent = 'إرسال الظهور ' + (preview.index + 1) +
      ' على الطبقة ' + cues[preview.index].layer + ' من الخطوة الأولى إلى نافذة الخرج؟ قد يصل إلى مخرج متصل.';
    refresh();
  };
  button('cut-all').onclick = () => {
    reviewed = { action: 'cut-all', revision: layerRevision(layers) };
    document.getElementById('review-message').textContent = 'قطع جميع طبقات الخرج فورًا؟ الطبقات النشطة هي ' +
      layers.map(item => item.layer).join('، ') + '.';
    refresh();
  };
  button('confirm').onclick = () => {
    if (!reviewed || reviewed.revision !== layerRevision(layers)) return;
    if (reviewed.action === 'cut-all') send('cut-all');
    else if (reviewed.preview === preview && !occupied()) send('play');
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
  return { preview(next, busy) {
    if (reviewed?.action === 'play' && reviewed.preview !== next) reviewed = null;
    preview = next;
    previewBusy = busy;
    refresh();
  } };
}
