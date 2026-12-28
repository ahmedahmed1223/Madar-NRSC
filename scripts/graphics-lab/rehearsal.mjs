const element = id => document.getElementById(id);
const picker = element('cue');
const playlist = element('playlist');
const selectedIndex = () => Number(picker.value);
const fields = element('fields');
const status = element('status');
const screen = element('screen');
let cues, designs, output, pending, preview, shown;
let inputs = [];
const drafts = new Map();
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
    const label = active ? 'في الخرج' : selected ? 'محدد' : drafts.has(index) ? 'مسودة' : '';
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
}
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
    if (data.ok !== true || data.action !== command.action) return cut();
    clearTimeout(command.timer);
    command.resolve(data.currentStep);
    command = undefined;
    if (data.action === 'stop') cut();
  }
  function run(action, frameUrl, values, firstStep = false) {
    if (command || (!!port === (action === 'play'))) throw Error('Stage unavailable');
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      command = { id, action, resolve, reject, timer: setTimeout(cut, 15000) };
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
      port.postMessage({ id, action, values, firstStep });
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
    const invalid = !value ? field.required : length < field.minLength || length > field.maxLength ||
      value.length > 250 || /[\u0000-\u001f\u007f]/.test(value);
    error.textContent = invalid ? (value ? 'راجع طول النص ومحتواه.' : 'هذا الحقل مطلوب.') : '';
    input.setAttribute('aria-invalid', String(invalid));
    input.disabled = !!pending;
    if (invalid) valid = false;
    if (value) values[field.key] = value;
  }
  picker.disabled = !!pending || !!shown;
  playlist.disabled = !!pending;
  const cue = cues[selectedIndex()];
  const changed = inputs.some(({ field, input }) => input.value !== fieldValue(cue, field));
  if (changed) drafts.set(selectedIndex(), inputs.map(({ input }) => input.value));
  else drafts.delete(selectedIndex());
  element('reset-fields').disabled = !!pending || !changed;
  element('draft').textContent = changed ? 'تعديل محلي' : '';
  // While typing, only the selected row can change and it already shows
  // either the selection or its output state. Avoid touching the entire list.
  if (picker.dataset.index !== picker.value || picker.dataset.busy !== String(!!pending)) {
    picker.dataset.index = picker.value;
    picker.dataset.busy = String(!!pending);
    markQueue();
  }
  element('play').disabled = !valid || !!pending || !!shown;
  element('update').disabled = !valid || !!pending || !shown || !inputs.length;
  element('stop').disabled = !!pending || !shown;
  output?.preview(!pending && valid && shown && JSON.stringify(shown.values) === JSON.stringify(values) ? shown : null, pending);
  return values;
}

function select() {
  const cue = cues[selectedIndex()];
  const design = designs[cue.file];
  element('name').textContent = design.name;
  element('details').textContent = 'القصة ' + cue.storyId + ' · الطبقة ' + cue.layer + ' · الإصدار ' + cue.revision +
    (cue.startMs != null ? ' · البداية ' + cue.startMs / 1000 + ' ث' : '') +
    (cue.durationMs != null ? ' · المدة ' + cue.durationMs / 1000 + ' ث' : '');
  fields.replaceChildren();
  inputs = design.fields.map((field, i) => {
    const label = document.createElement('label');
    label.textContent = field.label + (field.required ? ' *' : '');
    const input = document.createElement('input');
    input.dir = 'auto';
    input.autocomplete = 'off';
    input.required = field.required;
    input.placeholder = 'حتى ' + field.maxLength + ' حرفًا';
    input.value = drafts.get(selectedIndex())?.[i] ?? fieldValue(cue, field);
    input.addEventListener('input', refresh);
    const error = document.createElement('small');
    label.append(input, error);
    fields.append(label);
    return { field, input, error };
  });
  if (!inputs.length) fields.textContent = 'لا توجد حقول قابلة للتعديل في هذا القالب.';
  refresh();
  report('ready', 'جاهز للدخول');
}

async function send(action) {
  const values = refresh();
  if (element(action).disabled) return;
  const index = selectedIndex();
  pending = true;
  report('busy', 'جارٍ تنفيذ الأمر…');
  refresh();
  try {
    await preview.run(action, cues[index].frame, values);
    pending = false;
    if (action === 'stop') {
      reset();
      report('stopped', 'انتهى الظهور');
    } else {
      shown = { index, values };
      report('playing', action === 'play' ? 'يظهر في المعاينة' : 'تحدّث النص في المعاينة');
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
  function restore({ index, values }, inspect = false, historical = false) {
    if (pending || (!inspect && shown) || !cues[index]) return;
    // A delayed handshake must not overwrite typing started after reconnection.
    if (!inspect && drafts.has(selectedIndex())) return;
    if (inspect) reset();
    switchList(cues[index].list);
    picker.value = String(index);
    select();
    for (const { input, field } of inputs) input.value = values[field.key] ?? '';
    refresh();
    report('ready', historical ? 'استُعيدت الحقول من السجل. المعاينة متوقفة والخرج لم يتغيّر.' :
      'استُعيدت بيانات الخرج. المعاينة متوقفة.');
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
  element('find-cue').oninput = search;
  playlist.onchange = () => {
    switchList(playlists[playlist.selectedIndex]);
    select();
  };
  switchList(playlists[0]);
  if (data.output) {
    output = (await import('./rehearsalChannel.mjs')).openChannel(cues, designs, restore, layers => {
      nowShowing = new Set(layers.map(item => item.index));
      markQueue();
    });
    monitorEngine();
  }
  element('reset-fields').onclick = () => {
    for (const { input, field } of inputs) input.value = fieldValue(cues[selectedIndex()], field);
    refresh();
  };
  picker.addEventListener('change', select);
  for (const action of ['play', 'update', 'stop']) element(action).addEventListener('click', () => send(action));
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || event.metaKey) return;
    if (document.body.dataset.shortcuts !== 'true' || event.target.closest('input, textarea, select, [contenteditable]')) {
      if (event.key === 'F5' && (window.madarLayout || document.body.dataset.shortcuts === 'true')) event.preventDefault();
      return;
    }
    if (event.ctrlKey) {
      if (event.key.toLowerCase() === 'f') { event.preventDefault(); element('find-cue').focus(); }
      return;
    }
    const target = new Map([['F2', element('play')], ['F4', element('update')],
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
