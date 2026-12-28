import { openBus, heartbeat, stale, recent, layerRevision, cueIdentity } from './rehearsalStage.mjs';
import { actionLabels, bySlot, byState, transitionTarget, validControl } from './operatorStates.mjs';

function setupHistory(cues, designs, restore) {
  const host = window.madarLayout;
  if (!host?.readHistory) return;
  document.querySelector('.workspace-heading p').textContent = 'تعديلات المعاينة لا تغيّر ملف الحزمة.';
  const details = document.getElementById('history');
  const status = document.getElementById('history-state');
  const events = document.getElementById('history-events');
  const button = document.getElementById('history-restore');
  const labels = { ...actionLabels, play: 'دخول', next: 'انتقال', goto: 'انتقال لخطوة', update: 'تحديث', stop: 'خروج', cut: 'قطع', 'cut-all': 'قطع الجميع' };
  let rows = [], blocked = false;
  function valid(row) {
    if (row.action === 'cut-all') return true;
    const cue = cues[row.index];
    if (!cue || cue.layer !== row.layer || cueIdentity(cue) !== row.identity) return false;
    if (row.step == null) return !row.values;
    const design = designs[cue.file];
    return row.step < design.stepCount && row.values && typeof row.values === 'object' &&
      Object.entries(row.values).every(([key, value]) => typeof value === 'string' && value.length <= 250 &&
        design.fields.some(field => field.key === key));
  }
  const selected = () => rows[events.selectedIndex];
  const update = () => { button.disabled = blocked || !selected()?.values || !!designs[cues[selected().index].file].catalog; };
  async function read() {
    const result = await host.readHistory().catch(() => undefined);
    rows = result?.ok ? result.events.filter(valid) : [];
    details.hidden = false;
    events.hidden = button.hidden = !rows.length;
    status.textContent = !result?.ok ? 'تعذّر فتح السجل المشفّر. التشغيل متاح دون حفظ السجل.' :
      !rows.length ? 'لا توجد أوامر محفوظة لهذه الحزمة.' :
      'سجل سابق لهذه الحزمة فقط. لا يصف الخرج الحالي، ولا تُعاد الأوامر.';
    events.replaceChildren(...rows.map(row => new Option(
      (row.previous ? 'جلسة سابقة' : 'هذه الجلسة') + ' · ' + new Date(row.time).toLocaleString('ar') +
      ' · ' + labels[row.action] + (row.index == null ? '' : ' · الطبقة ' + row.layer + ' · الظهور ' + cues[row.index].order) +
      (row.slotId ? ' · '+row.slotId+(row.stateId ? ' / '+row.stateId : '') : row.step == null ? '' : ' · الخطوة ' + (row.step + 1)))));
    update();
  }
  button.onclick = () => { if (!button.disabled) restore(selected(), true, true); };
  events.onchange = update;
  host.onHistory(read);
  void read();
  return busy => { blocked = busy; update(); };
}

export function openChannel(cues, designs, restore, markLayers, afterTake) {
  const bus = openBus();
  const controller = crypto.randomUUID();
  document.querySelector('.mode').textContent = 'المعاينة مستقلة عن الخرج';
  const panel = document.getElementById('program');
  panel.hidden = false;
  const status = document.getElementById('program-state');
  const review = document.getElementById('review');
  const picker = document.getElementById('active-layer');
  const history = setupHistory(cues, designs, restore);
  const button = action => panel.querySelector('[data-action="' + action + '"]');
  const el = id=>document.getElementById(id);
  const groups = el('loop-group');
  const tools = el('tool-select');
  const preference=el('confirmTakes');
  let selected, loopRevision, renderedSlots;
  let toolKey, toolList=[], toolInputs=[];
  let target, lease, lastSeen, pending, current, preview, reviewed, problem, reconciling, transition, previewBusy;
  let layers = [], sequence = 0, displayed, stepRevision;
  const ping = () => bus.postMessage({ controller, action: 'ping', time: Date.now() });
  const occupied = () => preview && layers.find(item => item.layer === cues[preview.index].layer);
  const selectedSlot=()=> current && current.index===selected?.index && bySlot(current,selected.slotId);
  const targetState=()=> preview?.slotId && {slotId:preview.slotId,stateId:preview.stateId,data:preview.values};
  function renderTool() {
    const tool=toolList[tools.selectedIndex];
    el('tool-fields').replaceChildren();
    toolInputs=(tool?.fields??[]).map(field=>{
      const label=document.createElement('label');
      label.textContent=field.label+(field.required?' *':'');
      const choices=field.enum ?? (field.type==='boolean'?[true,false]:null);
      const input=document.createElement(choices?'select':'input');
      input.required=field.required;
      input.dir='auto';
      if (choices) {
        input.add(new Option('اختر',''));
        for (const value of choices) input.add(new Option(
          typeof value==='boolean' ? value?'نعم':'لا' : String(value),String(value)));
      } else if (field.type==='string') {
        input.maxLength=field.maxLength;
        input.minLength=field.minLength;
      } else {
        input.type='number';
        input.min=field.minimum;
        input.max=field.maximum;
        input.step=field.type==='integer'?'1':'any';
      }
      if (field.default!==undefined) input.value=String(field.default);
      input.oninput=()=>{ reviewed=null; refresh(); };
      label.append(input);
      el('tool-fields').append(label);
      return {field,input};
    });
  }
  function toolCommand() {
    const tool=toolList[tools.selectedIndex];
    if (!tool || !current) return;
    const data=Object.create(null);
    for (const {field,input} of toolInputs) {
      if (!input.validity.valid) return;
      if (input.value!=='') data[field.key]=field.type==='string'?input.value:
        field.type==='boolean'?input.value==='true':Number(input.value);
    }
    const design=designs[cues[current.index].file];
    const lane=selectedSlot();
    if (design.catalog && !lane) return;
    const command=design.catalog ? {id:'template.action',payload:{slotId:lane.slotId,stateId:lane.stateId,actionId:tool.id,data}}
      : {id:'graphic.action',payload:{actionId:tool.id,data}};
    return validControl(design,current,command) ? command : null;
  }
  function showTools(design,waiting) {
    const lane=selectedSlot();
    const source=design?.catalog ? lane && byState(design.catalog,lane.slotId,lane.stateId) : design;
    const key=JSON.stringify([current?.index,lane?.slotId,lane?.stateId]);
    if (key!==toolKey) {
      toolKey=key;
      toolList=source?.tools??[];
      tools.replaceChildren(...toolList.map(action=>new Option(action.name,action.id)));
      el('tool-caption').textContent=design?.catalog && source?'أوامر '+source.name:'أوامر القالب';
      renderTool();
    }
    el('tool-panel').hidden=!toolList.length;
    tools.disabled=waiting || !!reviewed;
    for (const {input} of toolInputs) input.disabled=tools.disabled;
    el('tool-run').disabled=tools.disabled || !toolCommand();
  }
  function phaseControls(design,waiting) {
    const catalog=design?.catalog;
    const active=current?.feedback?.slots.filter(slot=>slot.stateId) ?? [];
    const key=JSON.stringify([current?.revision,selected?.slotId,selected?.index]);
    el('slot-panel').hidden=!catalog;
    if (renderedSlots!==key) {
      renderedSlots=key;
      el('slot-status').replaceChildren(...active.map(({slotId,stateId})=>{
        const lane=catalog.slots.find(s=>s.id===slotId);
        const state=byState(catalog,slotId,stateId);
        const node=document.createElement('button');
        node.type='button';
        node.dataset.slot=slotId;
        node.dataset.state=stateId;
        node.setAttribute('aria-pressed',String(selected?.index===current.index && selected.slotId===slotId));
        node.textContent=lane.name+' · '+state.name;
        node.title='استدعاء المسار إلى المحرّر';
        node.onclick=()=>{ if (!pending && !transition && !previewBusy && !reviewed) restore({...current,slotId},true); };
        return node;
      }));
    }
    const activeTarget=selectedSlot();
    const name=catalog?.slots.find(s=>s.id===activeTarget?.slotId)?.name;
    for (const [id,text] of [['slot-out','خروج'],['slot-clear','قطع']]) {
      el(id).disabled=waiting || !!reviewed || !activeTarget || !!current?.uncertain;
      el(id).textContent=text+' '+(name || 'المسار');
    }
    const all=current?.feedback?.loops ?? [];
    el('loop-panel').hidden=!all.length;
    if (loopRevision!==current?.revision) {
      loopRevision=current?.revision;
      const old=groups.value;
      groups.replaceChildren(...all.map(group=>new Option(
        [catalog?.slots.find(slot=>slot.id===group.slotId)?.name,group.groupId,
          group.paused===true?'متوقف مؤقتًا':group.paused===false?'يتكرر':''].filter(Boolean).join(' · '),
        JSON.stringify([group.slotId,group.groupId]))));
      if ([...groups.options].some(option=>option.value===old)) groups.value=old;
    }
    groups.disabled=waiting || !!reviewed;
    const group=all[groups.selectedIndex];
    for (const action of ['pause','resume','next']) {
      el('loop-'+action).disabled=groups.disabled || !group || current?.uncertain ||
        action==='pause' && group.paused===true || action==='resume' && group.paused===false;
    }
  }
  function summary(item) {
    const design = designs[cues[item.index].file];
    return 'الطبقة ' + item.layer + ' · الظهور ' + cues[item.index].order + ' · ' + design.name +
      (design.catalog ? ' · مسارات نشطة '+item.feedback.slots.filter(slot=>slot.stateId).length :
        ' · الخطوة ' + (item.step + 1) + ' من ' + design.stepCount);
  }
  function refresh() {
    const cue = current && cues[current.index];
    const waiting = !target || !!pending || !!transition;
    const design=cue && designs[cue.file];
    history?.(waiting || !!previewBusy || !!reviewed);
    const conflict = occupied();
    const focus = transition ?? current;
    const revision = layerRevision(layers) + '/' + (transition?.revision ?? '');
    // Preserve focus and the open native menu during the stage heartbeat.
    if (displayed !== revision) {
      displayed = revision;
      markLayers(layers);
      picker.replaceChildren(...layers.map(item => new Option(summary(item), String(item.layer))));
      if (transition && !layers.some(item => item.layer === transition.layer)) {
        picker.add(new Option('الطبقة ' + transition.layer + ' · قيد التنفيذ', String(transition.layer)));
      }
    }
    document.getElementById('output-layers').hidden = !focus || (!!design?.catalog && layers.length===1 && !transition);
    if (focus) picker.value = String(focus.layer);
    picker.disabled = waiting;
    document.getElementById('layer-details').textContent = transition ?
      'القطع الفوري يلغي الأمر ويزيل الطبقة ' + transition.layer + ' وحدها.' :
      cue ? 'القصة ' + cue.storyId + ' · ' + Object.values(current.values).join(' · ') : '';
    button('inspect').disabled = waiting || !cue || !!previewBusy;
    const replacing=conflict && conflict===current && current.index===preview.index && !!design.catalog;
    const state=targetState();
    const lane=state && designs[cues[preview.index].file].catalog.slots.find(slot=>slot.id===state.slotId);
    const dependency=lane && (lane.requireOn.some(id=>!replacing || !bySlot(current,id)) ||
      lane.blockWhileActive.some(id=>replacing && bySlot(current,id)));
    phaseControls(design,waiting);
    showTools(design,waiting);
    button('play').disabled = waiting || (!!conflict && !replacing) || !preview || !!reviewed || !!dependency ||
      (replacing && !!current.uncertain);
    button('play').textContent=lane ? (replacing && bySlot(current,state.slotId)?.stateId===state.stateId ? 'تحديث ' :
      replacing && bySlot(current,state.slotId) ? 'تبديل ' : 'دخول ') + lane.name :
      'إرسال إلى نافذة الخرج';
    button('play').title=preview ? 'الطبقة '+cues[preview.index].layer+' · F5' : 'عاين العنصر أولًا';
    button('update').hidden=!!design?.catalog;
    button('next').hidden=!!design?.catalog;
    button('update').disabled = waiting || !cue || preview?.index !== current.index || !design.fields.length;
    button('next').disabled = waiting || !cue || current.step + 1 >= designs[cue.file].stepCount;
    const steps=el('program-step');
    el('step-nav').hidden=!cue || !!design.catalog || design.stepCount<2;
    if (!el('step-nav').hidden && stepRevision!==current.revision) {
      stepRevision=current.revision;
      if (steps.options.length!==design.stepCount) {
        steps.replaceChildren(...Array.from({length:design.stepCount},(_,i)=>new Option('الخطوة '+(i+1),String(i))));
      }
      steps.value=String(current.step);
    }
    steps.disabled=waiting || el('step-nav').hidden || !!current?.uncertain || !!reviewed;
    el('go-step').disabled=steps.disabled || steps.value===String(current?.step);
    button('stop').disabled = waiting || !cue;
    button('stop').textContent=design?.catalog ? 'خروج الطبقة '+cue.layer : 'خروج تدريجي';
    button('cut').textContent=design?.catalog ? 'قطع الطبقة '+cue.layer : 'قطع فوري';
    button('cut').disabled = !target || !!pending?.cutting || (!cue && !transition);
    button('cut').title = focus ? 'قطع الطبقة ' + focus.layer + ' وحدها' : '';
    button('cut-all').disabled = waiting || !layers.length || !!reviewed;
    const openingReview = review.hidden && !!reviewed;
    review.hidden = !reviewed;
    button('confirm').textContent = reviewed?.action === 'cut-all' ? 'تأكيد قطع جميع الطبقات' : 'تأكيد الإرسال';
    if (openingReview) {
      // Bring the review into view even on a short display. Accidental Enter
      // cancels it and cannot put a graphic on a connected output.
      button('cancel').focus({ preventScroll: true });
      review.scrollIntoView({ block: 'nearest' });
    }
    const collision = conflict && !replacing ?
      'الطبقة ' + conflict.layer + ' مشغولة. أوقف ظهورها قبل إرسال البديل. ' : '';
    status.textContent = problem || (!target ? 'بانتظار نافذة الخرج' : transition ?
      'بانتظار تأكيد الطبقة ' + transition.layer + '…' : pending ? 'بانتظار تأكيد نافذة الخرج…' :
      dependency ? 'راجع المسارات المطلوبة والمتعارضة قبل دخول هذه الحالة.' :
      current?.uncertain ? 'حالة الطبقة غير مؤكدة. تحقّق من الخرج قبل المتابعة.' :
      cue ? collision + summary(current) : 'نافذة الخرج فارغة. عاين الظهور أولًا ثم أرسله.');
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
    if (data.closing) {
      if (lease===data.lease) disconnected();
      return;
    }
    if (lease !== data.lease) {
      pending = reviewed = undefined;
      reconciling = true;
      lease = data.lease;
    }
    target = data.stageId;
    lastSeen = performance.now();
    if (data.ack && data.ack !== pending?.id) return;
    if (pending && !data.ack) return;
    const took = data.ok && pending?.action==='play' && pending.preview===preview ? pending.index : null;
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
    if (took!=null) afterTake(took);
  };
  function send(action,command) {
    if (!target || ((pending || transition) && action !== 'cut' && action !== 'release')) return;
    if (performance.now() - lastSeen > stale) return disconnected();
    const id = crypto.randomUUID();
    const subject = action === 'play' ? preview : transition ?? current;
    const index = subject?.index;
    const layer = cues[index]?.layer;
    if (action==='control' && !validControl(designs[cues[index].file],current,command)) return;
    const revision = action === 'cut-all' ? reviewed.revision : subject?.revision;
    problem = '';
    const cutting = action === 'cut' || action === 'cut-all';
    pending = { id, action, index, preview, cutting, time: performance.now() };
    transition = cutting || action === 'release' ? undefined : { index, layer, revision: id };
    bus.postMessage({ controller, target, lease, sequence: ++sequence, time: Date.now(), id, action, index, layer, revision,
      rowId:preview?.rowId,
      values: action==='control' || action==='goto' ? command : action === 'play' || action === 'update' ? targetState() || preview.values : undefined });
    reviewed = null;
    refresh();
  }
  picker.onchange = () => {
    current = layers.find(item => String(item.layer) === picker.value);
    reviewed = null;
    refresh();
  };
  el('program-step').onchange=refresh;
  el('go-step').onclick=()=>{
    if (!el('go-step').disabled) send('goto',{step:Number(el('program-step').value)});
  };
  button('inspect').onclick = () => {
    reviewed = null;
    restore({...current,slotId:selected?.slotId}, true);
  };
  function execute(action,command,message) {
    if (preference.checked) {
      reviewed={action,command,preview,revision:layerRevision(layers)};
      el('review-message').textContent=message;
      refresh();
    } else send(action,command);
  }
  button('play').onclick = () => {
    if (!preview || button('play').disabled) return;
    const state=targetState();
    if (occupied()) {
      if (!state || current!==occupied() || current.index!==preview.index) return;
      const catalog=designs[cues[current.index].file].catalog;
      const command=transitionTarget(catalog,current,state.slotId,state.stateId,state.data);
      execute('control',command,button('play').textContent+' · '+byState(catalog,state.slotId,state.stateId).name+'؟');
    } else execute('play',null,'إرسال الظهور ' + cues[preview.index].order +
      ' على الطبقة ' + cues[preview.index].layer + ' من الخطوة الأولى إلى نافذة الخرج؟ قد يصل إلى مخرج متصل.');
  };
  for (const operation of ['out','clear']) el('slot-'+operation).onclick=()=>{
    const slot=selectedSlot();
    if (!slot || el('slot-'+operation).disabled) return;
    execute('control',{id:'transition.'+operation,payload:{slotId:slot.slotId}},el('slot-'+operation).textContent+' فقط؟');
  };
  groups.onchange=refresh;
  tools.onchange=()=>{ reviewed=null; renderTool(); refresh(); };
  el('tool-run').onclick=()=>{
    const command=toolCommand();
    if (command && !el('tool-run').disabled) execute('control',command,'تشغيل '+toolList[tools.selectedIndex].name+' على الطبقة '+current.layer+'؟');
  };
  for (const operation of ['pause','resume','next']) el('loop-'+operation).onclick=()=>{
    const group=current?.feedback?.loops[groups.selectedIndex];
    if (!group || el('loop-'+operation).disabled) return;
    const payload={groupId:group.groupId};
    if (group.slotId) payload.slotId=group.slotId;
    execute('control',{id:'loop.'+operation,payload},el('loop-'+operation).textContent+' · '+group.groupId+'؟');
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
    else if (reviewed.action==='control' && reviewed.preview===preview) send('control',reviewed.command);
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
  return { cancelReview() { reviewed = null; refresh(); }, preview(next, busy, nextSlot) {
    if (reviewed && reviewed.action!=='cut-all' && (reviewed.preview!==next ||
        selected?.slotId!==nextSlot?.slotId || selected?.stateId!==nextSlot?.stateId)) reviewed = null;
    selected=nextSlot;
    preview = next;
    previewBusy = busy;
    refresh();
  } };
}
