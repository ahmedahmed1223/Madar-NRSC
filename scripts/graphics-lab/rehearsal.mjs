const element = id => document.getElementById(id);
const picker = element('cue');
const fields = element('fields');
const status = element('status');
const screen = element('screen');
let cues, designs, output, pending, preview, shown;
let inputs = [];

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
    if (data.ok !== true) return cut();
    clearTimeout(command.timer);
    command.resolve();
    command = undefined;
    if (data.action === 'stop') cut();
  }
  function run(action, frameUrl, values, firstStep = false) {
    if (command || (!!port === (action === 'play'))) throw Error('Stage unavailable');
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      command = { id, resolve, reject, timer: setTimeout(cut, 15000) };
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
  element('play').disabled = !valid || !!pending || !!shown;
  element('update').disabled = !valid || !!pending || !shown || !inputs.length;
  element('stop').disabled = !!pending || !shown;
  output?.preview(!pending && valid && shown && JSON.stringify(shown.values) === JSON.stringify(values) ? shown : null, pending);
  return values;
}

function select() {
  const cue = cues[picker.selectedIndex];
  const design = designs[cue.file];
  element('name').textContent = design.name;
  element('details').textContent = 'القصة ' + cue.storyId + ' · الطبقة ' + cue.layer + ' · الإصدار ' + cue.revision +
    (cue.startMs != null ? ' · البداية ' + cue.startMs / 1000 + ' ث' : '') +
    (cue.durationMs != null ? ' · المدة ' + cue.durationMs / 1000 + ' ث' : '');
  fields.replaceChildren();
  inputs = design.fields.map(field => {
    const label = document.createElement('label');
    label.textContent = field.label + (field.required ? ' *' : '');
    const input = document.createElement('input');
    input.dir = 'auto';
    input.autocomplete = 'off';
    input.required = field.required;
    input.placeholder = 'حتى ' + field.maxLength + ' حرفًا';
    input.value = cue.values.find(item => item.key === field.key)?.text ?? '';
    input.addEventListener('input', refresh);
    const error = document.createElement('small');
    label.append(input, error);
    fields.append(label);
    return { field, input, error };
  });
  refresh();
  report('ready', 'جاهز للدخول');
}

async function send(action) {
  const values = refresh();
  if (element(action).disabled) return;
  const index = picker.selectedIndex;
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
      report('playing', action === 'play' ? 'يظهر في البروفة' : 'تحدّث النص في البروفة');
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
    if (inspect) reset();
    picker.selectedIndex = index;
    select();
    for (const { input, field } of inputs) input.value = values[field.key] ?? '';
    refresh();
    report('ready', historical ? 'استُعيدت الحقول من السجل. المعاينة متوقفة والخرج لم يتغيّر.' :
      'استُعيدت بيانات الخرج. المعاينة متوقفة.');
  }
  if (data.output) output = (await import('./rehearsalChannel.mjs')).openChannel(cues, designs, restore);
  cues.forEach((cue, index) => {
    const caption = cue.values.find(value => ['headline', 'title'].includes(value.key))?.text ??
      cue.values[0]?.text ?? designs[cue.file].name;
    picker.add(new Option((index + 1) + ' · ' + cue.storyId + ' · الطبقة ' + cue.layer + ' · ' + caption, String(index)));
  });
  picker.addEventListener('change', select);
  for (const action of ['play', 'update', 'stop']) element(action).addEventListener('click', () => send(action));
  window.addEventListener('pagehide', reset);
  window.addEventListener('pageshow', event => { if (event.persisted) select(); });
  select();
}
if (picker) void openControls().catch(() => report('error', 'تعذّر فتح الحزمة. أعد تشغيل البروفة من الملف المحلي.'));
