import { bySlot, byState, initialValues, liveState, matchesTake, transitionTarget } from './operatorStates.mjs';
import { canPrepareRow, markActiveRows, multiRow, openTable, prepareRow, restoreTables, syncTable, tableRow } from './operatorTable.mjs';
const element = id => document.getElementById(id);
const picker = element('cue');
const playlist = element('playlist');
const selectedIndex = () => Number(picker.value);
const status = element('status');
const screen = element('screen');
let cues, designs, output, pending, preview, shown;
let inputs = [];
const drafts = new Map();
const stateDrafts = new Map(), selectedStates = new Map();
const slotPicker = element('slot-select'), statePicker = element('state-select');
const selectedState = () => byState(designs[cues[selectedIndex()].file].catalog,slotPicker.value,statePicker.value);
const draftKey = state => JSON.stringify([selectedIndex(),state.slotId,state.id]);
const activeDesign = () => designs[cues[selectedIndex()].file];
function choice() {
  const state=selectedState();
  return state && { index:selectedIndex(), slotId:state.slotId, stateId:state.id };
}
let nowShowing = new Set(), playlists = [], currentList, entries = [], matches = [], limit = 60;

function searchKey(text) {
  return text.toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
}
function fieldValue(cue, field) {
  return cue.values.find(item => item.key === field.key)?.text ?? '';
}
function markQueue() {
  for (const row of element('queue').querySelectorAll('[data-index]')) {
    const index = Number(row.dataset.index);
    const active = nowShowing.has(index), selected = index === selectedIndex();
    row.setAttribute('aria-pressed', String(selected));
    row.classList.toggle('current', active);
    row.disabled = !!pending;
    const label = active ? element('program-label').textContent : selected ? 'محدد' : drafts.has(index) || stateDrafts.get(index)?.size ? 'مسودة' : '';
    if (row.lastChild.textContent !== label) row.lastChild.textContent = label;
  }
}
function drawQueue() {
  const list = element('queue');
  const subset = matches.slice(0, limit);
  const nodes = subset.map(({ index, caption, detail }) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.dataset.index = index;
    row.title = caption + ' · ' + detail;
    const order = document.createElement('bdi');
    order.textContent = String(index - currentList.first + 1).padStart(2, '0');
    const copy = document.createElement('span');
    const headline = document.createElement('strong');
    headline.textContent = caption;
    const subtitle = document.createElement('small');
    subtitle.textContent = detail;
    copy.append(headline, subtitle);
    row.append(order, copy, document.createElement('small'));
    row.onclick = () => {
      if (pending || selectedIndex() === index) return;
      // Selection replaces the local preview only. It never targets a live layer.
      reset();
      picker.value = String(index);
      select();
    };
    return row;
  });
  if (matches.length > limit) {
    const more = document.createElement('button');
    more.textContent = 'عرض المزيد';
    more.onclick = () => {
      limit += 60;
      drawQueue();
      list.querySelectorAll('button')[limit - 60]?.focus();
    };
    nodes.push(more);
  }
  list.replaceChildren(...nodes);
  if (!nodes.length) list.textContent = 'لا نتائج. جرّب نصًا آخر.';
  element('count').textContent = matches.length + ' من ' + currentList.count;
  markQueue();
  refreshNavigation();
}

function refreshNavigation() {
  const at = matches.findIndex(item => item.index === selectedIndex());
  element('cue-prev').disabled = !!pending || at <= 0;
  element('cue-next').disabled = !!pending || at < 0 || at + 1 >= matches.length;
  element('page-number').disabled = !!pending;
}

function prepare(index) {
  if (pending || !currentList.entries.some(entry => entry.index===index)) return;
  output?.cancelReview();
  reset();
  picker.value=String(index);
  select();
  if (!matches.some(entry=>entry.index===index)) {
    element('find-cue').value='';
    search();
  }
  const at=matches.findIndex(item=>item.index===index);
  if (at>=limit) { limit=at+60; drawQueue(); }
  element('queue').querySelector('[data-index="'+index+'"]')?.scrollIntoView({block:'nearest'});
  if (!element('play').disabled) void send('play');
}
function prepareRelative(direction) {
  const at=matches.findIndex(item=>item.index===selectedIndex());
  if (at>=0 && matches[at+direction]) prepare(matches[at+direction].index);
}
function preparationTarget(layer) {
  const cue=cues[layer?.index];
  if (pending || !cue || layer.uncertain || layer.layer!==cue.layer) return;
  const design=designs[cue.file];
  if (!design.catalog) return canPrepareRow(layer.index,design,layer) ? {} : undefined;
  const slots=Object.entries(layer.slots??{}).filter(([id])=>!layer.slotId || id===layer.slotId);
  if (slots.length!==1) return;
  const [slotId,{stateId}]=slots[0];
  const state=byState(design.catalog,slotId,stateId);
  const key=JSON.stringify([layer.index,slotId,stateId]);
  if (state && canPrepareRow(key,state,layer)) return {slotId,stateId};
}
// Deliberately separate from cue navigation: staging a guest never starts
// playback, even when the operator has enabled automatic cue advancement.
function prepareNext(layer) {
  const target=preparationTarget(layer);
  if (!target) return false;
  output?.cancelReview();
  reset();
  switchList(cues[layer.index].list);
  picker.value=String(layer.index);
  select(target);
  if (!prepareRow()) return false;
  report('ready','عَدّل الصف الجديد ثم عاينه. العرض الحالي لم يتغيّر.');
  return true;
}
prepareNext.available=layer=>!!preparationTarget(layer);
function search() {
  const term = searchKey(element('find-cue').value.trim());
  matches = term ? entries.filter(item => item.key.includes(term)) : entries;
  limit = 60;
  drawQueue();
  element('queue').scrollTop = 0;
}

function switchList(list) {
  if (pending || list === currentList) return;
  const field = element('find-cue');
  if (currentList) {
    currentList.query = field.value;
    currentList.selection = selectedIndex();
    currentList.scrollTop = element('queue').scrollTop;
    currentList.limit = limit;
    // Cancel any unconfirmed review. Never submit, cut or remount the output.
    output?.cancelReview();
    reset();
  }
  currentList = list;
  const single=list.count===1 && !!designs[cues[list.first].file].catalog;
  element('field-pane').classList.toggle('single-scene',single);
  const editor=element('fields').closest('.editor');
  if (single) {
    element('history').before(element('state-picker'));
    document.querySelector('.workspace').after(editor);
  } else {
    document.querySelector('.desk').append(editor);
    element('fields').before(element('state-picker'));
  }
  playlist.value = String(list.first);
  entries = list.entries;
  const options = document.createDocumentFragment();
  for (const { index, caption, detail } of entries) {
    options.append(new Option((index - list.first + 1) + ' · ' + caption + ' · ' + detail, String(index)));
  }
  picker.replaceChildren(options);
  picker.value = String(list.selection ?? list.first);
  field.value = list.query ?? '';
  search();
  if (list.limit > limit) { limit = list.limit; drawQueue(); }
  element('queue').scrollTop = list.scrollTop ?? 0;
}

function monitorEngine() {
  const desktop = window.madarLayout;
  if (!desktop?.monitor) return;
  element('confidence').hidden = false;
  const ctx = element('monitor').getContext('2d');
  const signal = element('signal');
  let version = -1, startup = performance.now();
  function clear() {
    ctx.clearRect(0, 0, 384, 216);
    signal.textContent = performance.now() - startup < 1200 ? 'بانتظار الصورة' : 'الصورة غير متاحة';
    version = -1;
  }
  // Only one read in flight. A hidden/frozen controller cannot queue frames or
  // stall the native playout pump. Clear stale confidence images on resume.
  let epoch = 0;
  document.addEventListener('visibilitychange', () => { epoch++; startup = performance.now(); clear(); });
  async function sample() {
    if (!document.hidden) {
      const generation = epoch;
      try {
        const frame = await desktop.monitor(version);
        if (!frame || epoch !== generation) clear();
        else if (version !== frame.version) {
          ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.pixels), 384, 216), 0, 0);
          version = frame.version;
          signal.textContent = 'صورة المحرّك';
        }
      } catch { clear(); }
    }
    setTimeout(sample, document.hidden ? 500 : 180);
  }
  void sample();
}

// Shared with the optional second window. Each creates its own frame and player.
export function createStage(container) {
  let port, command;
  function cut() {
    clearTimeout(command?.timer);
    command?.reject(Error('Stage closed'));
    command = undefined;
    port?.close();
    port = undefined;
    container.replaceChildren();
  }
  function complete({ data }) {
    if (!command || data?.id !== command.id) return;
    if (['control','goto','inspect'].includes(command.action) && data.ok!==true) {
      clearTimeout(command.timer);
      command.reject(Object.assign(Error('State refused'),{feedback:data.feedback}));
      command=undefined;
      return;
    }
    if (data.ok !== true || data.action !== command.action) return cut();
    clearTimeout(command.timer);
    command.resolve({currentStep:data.currentStep, feedback:data.feedback, startedAt:data.startedAt});
    command = undefined;
    if (data.action === 'stop') cut();
  }
  function run(action, frameUrl, values, firstStep = false, expectedSlot, start) {
    if (command || (!!port === (action === 'play'))) throw Error('Stage unavailable');
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      command = { id, action, resolve, reject, timer: setTimeout(() => {
        if (!['control','goto','inspect'].includes(action)) return cut();
        command=undefined;
        reject(Error('State timed out'));
      }, 15000) };
      if (action === 'play') {
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.referrerPolicy = 'no-referrer';
        frame.title = 'عرض القالب المعزول';
        frame.tabIndex = -1;
        frame.src = frameUrl;
        const channel = new MessageChannel();
        port = channel.port1;
        port.onmessage = complete;
        frame.addEventListener('load', () => {
          // Opaque sandbox. Transfer a private port to this exact window once.
          if (frame.isConnected && command?.id === id) {
            frame.contentWindow.postMessage('madar.rehearsal', '*', [channel.port2]);
          }
        }, { once: true });
        container.replaceChildren(frame);
      }
      port.postMessage({ id, action, values, firstStep, expectedSlot, start });
    });
  }
  return { run, cut };
}

function report(state, message) {
  status.dataset.state = state;
  status.textContent = message;
}

function reset() {
  pending = shown = undefined;
  preview.cut();
}

function refresh() {
  const values = {};
  let valid = true;
  for (const { field, input, error } of inputs) {
    const value = input.value.trim();
    const length = [...value].length;
    const invalid = !value ? field.required || (!!activeDesign().catalog && field.minLength>0 && !!fieldValue(selectedState(),field)) : length < field.minLength || length > field.maxLength ||
      value.length > 250 || /[\u0000-\u001f\u007f]/.test(value);
    error.textContent = invalid ? (value ? 'راجع طول النص ومحتواه.' : 'هذا الحقل مطلوب.') : '';
    input.setAttribute('aria-invalid', String(invalid));
    input.disabled = !!pending;
    if (invalid) valid = false;
    if (value || activeDesign().catalog && field.minLength===0) values[field.key] = value;
  }
  picker.disabled = !!pending || !!shown;
  playlist.disabled = !!pending;
  const state = selectedState();
  const source = state ?? cues[selectedIndex()];
  syncTable(inputs,pending);
  const changed = multiRow() || inputs.some(({ field, input }) => input.value !== fieldValue(source, field));
  const saved = state ? stateDrafts.get(selectedIndex()) : drafts;
  const key = state ? draftKey(state) : selectedIndex();
  if (changed) saved.set(key, inputs.map(({ input }) => input.value));
  else saved.delete(key);
  slotPicker.disabled=statePicker.disabled=element('preview-start').disabled=!!pending;
  refreshNavigation();
  element('reset-fields').disabled = !!pending || !changed;
  element('draft').textContent = changed && !window.madarLayout?.readRows ? 'تعديل محلي' : '';
  // While typing, only the selected row can change and it already shows
  // either the selection or its output state. Avoid touching the entire list.
  if (picker.dataset.index !== picker.value || picker.dataset.busy !== String(!!pending)) {
    picker.dataset.index = picker.value;
    picker.dataset.busy = String(!!pending);
    markQueue();
  }
  const same = !!shown && (!state || shown.slotId===state.slotId && shown.stateId===state.id);
  element('play').disabled = !valid || !!pending || same;
  element('update').disabled = !valid || !!pending || !same || !inputs.length;
  element('stop').disabled = !!pending || !shown;
  const canStep = activeDesign().stepCount>1 && !state;
  element('preview-next').hidden=element('preview-start').hidden=!canStep;
  element('preview-next').disabled = !canStep || !!pending || !shown || shown.step+1>=activeDesign().stepCount;
  output?.preview(!pending && valid && same && shown.rowId===tableRow() && JSON.stringify(shown.values) === JSON.stringify(values) ? shown : null, pending, choice());
  return values;
}

function select(target) {
  const cue = cues[selectedIndex()];
  const design = designs[cue.file];
  const catalog = design.catalog;
  element('state-picker').hidden=!catalog;
  if (catalog) {
    const recent=selectedStates.get(selectedIndex());
    const editable=catalog.slots.filter(slot=>slot.stateIds.length);
    slotPicker.replaceChildren(...editable.map(slot=>new Option(slot.name,slot.id)));
    const slot=editable.find(item=>item.id===(target?.slotId ?? recent?.slotId)) ?? editable[0];
    slotPicker.value=slot.id;
    const states=slot.stateIds.map(id=>byState(catalog,slot.id,id));
    statePicker.replaceChildren(...states.map(state=>new Option(state.name,state.id)));
    statePicker.value=(states.find(state=>state.id===(target?.stateId ?? recent?.lanes.get(slot.id))) ?? states[0]).id;
    const memory=recent ?? {lanes:new Map()};
    memory.slotId=slot.id;
    memory.lanes.set(slot.id,statePicker.value);
    selectedStates.set(selectedIndex(),memory);
    if (!stateDrafts.has(selectedIndex())) stateDrafts.set(selectedIndex(),new Map());
    const required=catalog.slots.filter(item=>slot.requireOn?.includes(item.id));
    element('state-hint').textContent=required.length ? 'يتطلب تشغيل '+required.map(item=>item.name).join('، ') : '';
    const options=element('state-options');
    options.replaceChildren(...states.map(item=>{
      const row=document.createElement('button');
      row.type='button';
      row.textContent=item.name;
      row.setAttribute('aria-pressed',String(statePicker.value===item.id));
      row.onclick=()=>{ if (!pending) select({slotId:slot.id,stateId:item.id}); };
      return row;
    }));
  }
  const state=selectedState();
  const saved=state ? stateDrafts.get(selectedIndex()).get(draftKey(state)) : drafts.get(selectedIndex());
  element('name').textContent = design.name;
  element('details').textContent = 'القصة ' + cue.storyId + ' · الطبقة ' + cue.layer + ' · الإصدار ' + cue.revision +
    (cue.startMs != null ? ' · البداية ' + cue.startMs / 1000 + ' ث' : '') +
    (cue.durationMs != null ? ' · المدة ' + cue.durationMs / 1000 + ' ث' : '');
  inputs=openTable(state ? draftKey(state) : selectedIndex(),state??design,
    saved??(state??design).fields.map(field=>fieldValue(state??cue,field)),cells=>{
      inputs=cells;
      refresh();
    },prepareNext);
  refresh();
  report('ready', state && shown ? 'عاين الحالة المختارة قبل الإرسال' : 'جاهز للدخول');
}

async function send(action) {
  const values = refresh();
  if (element(action).disabled) return;
  const index = selectedIndex();
  pending = true;
  report('busy', 'جارٍ تنفيذ الأمر…');
  refresh();
  try {
    const target=choice(), design=activeDesign();
    const first=element('preview-start').value==='first';
    const command=target && action!=='stop' ? transitionTarget(design.catalog,shown,target.slotId,target.stateId,values) : null;
    const kind=command && shown ? 'control' : action==='preview-next' ? 'next' : action;
    const input=command ? (shown ? command : initialValues(command.payload)) : values;
    const expectedSlot=kind==='control' ? {slotId:target.slotId,stateId:bySlot(shown,target.slotId)?.stateId ?? null} : undefined;
    const result=await preview.run(kind,cues[index].frame,input,first,expectedSlot);
    pending = false;
    if (action === 'stop') {
      reset();
      report('stopped', 'انتهى الظهور');
    } else {
      const step=result.currentStep ?? (kind==='next' ? shown.step+1 : kind==='update' ? shown.step : first ? 0 : design.stepCount-1);
      if (!Number.isSafeInteger(step) || step<0 || step>=design.stepCount) throw Error('Invalid preview step');
      const info=liveState(design,shown,kind,command ? (shown ? command : command.payload) : values,result.feedback);
      if (command && !matchesTake(info,command.payload)) throw Error('Transition not confirmed');
      const confirmedStep = design.stepCount === 1 || !!target || result.currentStep !== undefined ||
        (kind === 'update' && shown.confirmedStep);
      shown={index,step,...info,...target,confirmedStep,startedAt:result.startedAt,
        rowId:kind==='next'?shown.rowId:tableRow(),values:kind==='next' ? shown.values : values};
      report('playing', target ? 'معاينة · '+selectedState().name : design.stepCount>1 ?
        'معاينة · الخطوة '+(step+1)+' من '+design.stepCount : action === 'play' ? 'يظهر في المعاينة' : 'تحدّث النص في المعاينة');
    }
  } catch {
    reset();
    report('error', 'تعذّر تأكيد الأمر. أُغلقت المعاينة. راجع القالب وأعد الدخول.');
  }
  refresh();
}

async function openControls() {
  preview = createStage(screen);
  const response = await fetch('rundown.json', { redirect: 'error', credentials: 'omit' });
  if (!response.ok) throw Error();
  const data = await response.json();
  ({ cues, designs } = data);
  function restore({ index, values, slots, slotId, stateId }, inspect = false, historical = false) {
    if (pending || (!inspect && shown) || !cues[index]) return;
    // A delayed handshake must not overwrite typing started after reconnection.
    if (!inspect && (drafts.has(selectedIndex()) || stateDrafts.get(selectedIndex())?.size || drafts.has(index) || stateDrafts.get(index)?.size)) return;
    if (slots) {
      const id=slotId && slots[slotId] ? slotId : Object.keys(slots)[0];
      if (!id || !slots[id].data) return;
      slotId=id;
      stateId=slots[id].stateId;
      values=slots[id].data;
    }
    if (inspect) reset();
    switchList(cues[index].list);
    picker.value = String(index);
    select({slotId,stateId});
    const preserved=!historical && (slotId ? stateDrafts.get(index)?.has(draftKey(selectedState())) : drafts.has(index));
    if (!preserved) for (const { input, field } of inputs) input.value = values[field.key] ?? '';
    refresh();
    report('ready',preserved ? 'احتفظنا بالمسودة المحلية.' : historical ? 'استُعيدت الحقول من السجل. المعاينة متوقفة والعرض لم يتغيّر.' :
      'استُعيدت بيانات الطبقة. المعاينة متوقفة.');
  }
  playlists = data.playlists;
  playlist.hidden = playlists.length === 1;
  for (const [number, list] of playlists.entries()) {
    list.label = (number + 1) + ' · ' + list.name;
    playlist.add(new Option(list.label, String(list.first)));
    list.entries = cues.slice(list.first, list.first + list.count).map((cue, offset) => {
      cue.list = list;
      cue.order = String(offset + 1) + (playlist.hidden ? '' : ' · القائمة ' + (number + 1));
      const caption = cue.values.find(value => ['headline', 'title'].includes(value.key))?.text ??
        cue.values[0]?.text ?? designs[cue.file].name;
      const detail = designs[cue.file].name + ' · الطبقة ' + cue.layer + ' · ' + cue.storyId;
      return { index: list.first + offset, detail, caption, key: searchKey([offset + 1, detail, ...cue.values.map(v => v.text)].join(' ')) };
    });
  }
  await restoreTables(playlists,(index,key,{rows,selected,slotId,stateId})=>{
    const values=rows[selected].values;
    if (slotId==null) drafts.set(index,values);
    else {
      if (!stateDrafts.has(index)) stateDrafts.set(index,new Map());
      stateDrafts.get(index).set(key,values);
      const memory=selectedStates.get(index) ?? {lanes:new Map()};
      memory.slotId=slotId;
      memory.lanes.set(slotId,stateId);
      selectedStates.set(index,memory);
    }
  });
  element('find-cue').oninput = search;
  slotPicker.onchange=()=>select({slotId:slotPicker.value});
  statePicker.onchange=()=>select({slotId:slotPicker.value,stateId:statePicker.value});
  element('preview-start').onchange=()=>{ reset(); refresh(); report('ready','جاهز للمعاينة'); };
  element('page-number').onkeydown=event=>{
    if (event.key!=='Enter' || event.repeat || event.isComposing) return;
    event.preventDefault();
    const number=event.target.value.trim().replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632));
    const row=/^\d+$/.test(number) && entries[Number(number)-1];
    if (!row) return report('error','اختر رقمًا من 1 إلى '+entries.length);
    event.target.value='';
    prepare(row.index);
  };
  element('cue-prev').onclick=()=>prepareRelative(-1);
  element('cue-next').onclick=()=>prepareRelative(1);
  playlist.onchange = () => {
    switchList(playlists[playlist.selectedIndex]);
    select();
  };
  switchList(playlists[0]);
  if (data.output) {
    output = (await import('./rehearsalChannel.mjs')).openChannel(cues, designs, restore, (layers,waiting) => {
      nowShowing = new Set(layers.map(item => item.index));
      markActiveRows(layers,waiting);
      markQueue();
    }, index=>{
      if (pending || !element('autoCue').checked || selectedIndex()!==index || shown?.index!==index || activeDesign().catalog ||
          inputs.some(({input,field})=>input.value.trim()!==(shown.values[field.key]??''))) return;
      prepareRelative(1);
    },prepareNext);
    monitorEngine();
  }
  element('reset-fields').onclick = () => {
    for (const { input, field } of inputs) input.value = fieldValue(selectedState() ?? cues[selectedIndex()], field);
    refresh();
  };
  picker.addEventListener('change', select);
  for (const action of ['play', 'update', 'stop','preview-next']) element(action).addEventListener('click', () => send(action));
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || event.metaKey) return;
    if (document.body.dataset.shortcuts !== 'true' || event.target.closest('input, textarea, select, [contenteditable]')) {
      if (event.key === 'F5' && (window.madarLayout || document.body.dataset.shortcuts === 'true')) event.preventDefault();
      return;
    }
    if (event.ctrlKey) {
      if (event.key.toLowerCase() === 'f') { event.preventDefault(); element('find-cue').focus(); }
      if (event.key.toLowerCase() === 'g') { event.preventDefault(); element('page-number').focus(); }
      return;
    }
    const target = new Map([['F2', element('play')], ['F3',element('preview-next')], ['F4', element('update')],
      ['F5', data.output && element('program').querySelector('[data-action=play]')]]).get(event.key);
    if (!target) return;
    event.preventDefault();
    if (!event.repeat && !target.disabled && element('review').hidden) target.click();
  });
  window.addEventListener('pagehide', reset);
  window.addEventListener('pageshow', event => { if (event.persisted) select(); });
  select();
}
if (picker) void openControls().catch(() => report('error', 'تعذّر فتح الحزمة. أعد فتح قائمة التشغيل من الملف المحلي.'));
