const choose = document.getElementById('choose');
const fromMadar = document.getElementById('remote-tab');
const local = document.getElementById('local-form');
const remote = document.getElementById('remote');
const login = document.getElementById('login');
const staffAccount = document.getElementById('staff-account');
const deviceAccount = document.getElementById('device-account');
const logout = document.getElementById('logout');
let deviceMode = false;
const server = document.getElementById('server');
const email = document.getElementById('email');
const password = document.getElementById('password');
const totp = document.getElementById('totp');
const catalog = document.getElementById('catalog');
const kind = document.getElementById('kind');
const date = document.getElementById('date');
const items = document.getElementById('items');
const results = document.getElementById('result-label');
const remoteOpen = document.getElementById('remote-open');
const remoteLayers = document.getElementById('remote-layers');
const add = document.getElementById('add');
const list = document.getElementById('bundles');
const openButton = document.getElementById('open');
const layersButton = document.getElementById('layers');
const statusLine = document.getElementById('status');
const inputs = () => Array.from(list.querySelectorAll('input'));
function refresh() {
  const hashes = inputs();
  layersButton.disabled = openButton.disabled = !hashes.length || !hashes.every(input => /^[a-f0-9]{64}$/i.test(input.value.trim()));
}
function setBusy(busy) {
  remote.inert = busy;
  fromMadar.disabled = choose.disabled = add.disabled = layersButton.disabled = openButton.disabled = busy;
  for (const input of inputs()) input.disabled = busy;
  if (!busy) refresh();
}
function showRemote(active) {
  remote.hidden = !active;
  local.hidden = active;
  fromMadar.setAttribute('aria-pressed', String(active));
  choose.setAttribute('aria-pressed', String(!active));
  statusLine.textContent = '';
}
function clearResults() {
  items.replaceChildren();
  remoteOpen.disabled = remoteLayers.disabled = true;
  results.textContent = 'القوائم المتاحة';
}
function signedIn(active) {
  login.hidden = active;
  catalog.hidden = !active;
  password.value = totp.value = '';
  document.getElementById('account-name').textContent = deviceMode ? deviceAccount.textContent : staffAccount.textContent;
  document.getElementById('account-server').textContent = server.value.trim();
  logout.textContent = deviceMode ? 'تبديل الحساب' : 'تسجيل الخروج';
  if (!active) clearResults();
}
function chooseAccount(device) {
  deviceMode = device;
  email.value = password.value = totp.value = '';
  email.disabled = password.disabled = totp.disabled = device;
  staffAccount.setAttribute('aria-pressed', String(!device));
  deviceAccount.setAttribute('aria-pressed', String(device));
  document.getElementById('staff-help').hidden = device;
  document.getElementById('staff-fields').hidden = device;
  document.getElementById('totp-field').hidden = device;
  document.getElementById('device-help').hidden = !device;
  document.getElementById('sign-in').textContent = device ? 'عرض قوائم الجهاز' : 'دخول وعرض القوائم';
  statusLine.textContent = '';
}
staffAccount.onclick = () => chooseAccount(false);
deviceAccount.onclick = () => chooseAccount(true);
function defaultDate() {
  const now = new Date();
  date.value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
defaultDate();
let editedServer = false;
server.oninput = () => {
  editedServer = true;
  document.getElementById('origin').textContent = server.value.trim();
  password.value = totp.value = '';
};
window.madar.origin().then(origin => {
  function reset() { server.value = origin; server.oninput(); }
  document.getElementById('default-server').onclick = reset;
  if (!editedServer) reset();
});
async function request(message, callback) {
  if (remote.inert) return;
  setBusy(true);
  statusLine.textContent = message;
  try {
    const result = await callback();
    signedIn(result.signedIn);
    if (result.refresh) clearResults();
    statusLine.textContent = result.error || '';
    if (result.data) {
      const { timeZone, items: entries } = result.data;
      results.textContent = 'القوائم المتاحة · ' + entries.length + ' · ' + timeZone;
      for (const { key, title, time } of entries) {
        const option = new Option((time ? '\u2066' + time + '\u2069 · ' : '') + title, key);
        option.title = title;
        items.add(option);
      }
      if (!entries.length) statusLine.textContent = 'لا توجد قوائم متاحة لهذا التاريخ. اختر يومًا آخر أو غيّر النوع.';
      if (entries.length === 1) items.selectedIndex = 0;
      items.onchange();
    }
  } catch { statusLine.textContent = 'تعذّر إكمال الطلب. أعد المحاولة.'; }
  finally { dialog.close(); setBusy(false); }
}
function loadCatalog() {
  clearResults();
  statusLine.textContent = 'جارٍ جلب القوائم…';
  return window.madar.catalog(date.value, kind.value);
}
login.onsubmit = event => {
  event.preventDefault();
  if (!date.value) defaultDate();
  if (deviceMode) {
    clearResults();
    void request('جارٍ التحقق من ربط الجهاز وجلب القوائم…',
      () => window.madar.device(server.value.trim(), date.value, kind.value));
    return;
  }
  void request('جارٍ تسجيل الدخول…', async () => {
    const response = window.madar.login(server.value.trim(), {
      email: email.value.trim(), password: password.value, totp: totp.value.trim(),
    });
    password.value = totp.value = '';
    const result = await response;
    if (!result.signedIn || result.error) return result;
    email.value = '';
    document.getElementById('settings').open = false;
    return loadCatalog();
  });
};
catalog.onsubmit = event => { event.preventDefault(); void request('جارٍ جلب القوائم…', loadCatalog); };
kind.onchange = date.oninput = () => { clearResults(); statusLine.textContent = 'اضغط على «تحديث» لعرض النتائج.'; };
items.onchange = () => { remoteOpen.disabled = remoteLayers.disabled = !items.value; };
remoteOpen.onclick = remoteLayers.onclick = event => {
  const review = event.currentTarget === remoteLayers;
  void request('جارٍ جلب القائمة والتحقق من القوالب…', () => window.madar.openMadar(items.value, review));
};
logout.onclick = () => request('جارٍ إنهاء الجلسة…', () => window.madar.logout());
function appendRow(name, index) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  const file = document.createElement('bdi');
  file.textContent = name;
  label.append('بصمة ' + (index + 1) + ' · ', file);
  input.id = index === 0 ? 'fingerprint' : 'fingerprint-' + index;
  label.htmlFor = input.id;
  input.dir = 'ltr';
  input.placeholder = 'ألصق البصمة المكوّنة من 64 خانة';
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.maxLength = 68;
  input.required = true;
  input.oninput = () => {
    const code = input.value.trim();
    const invalid = !!code && !/^[a-f0-9]{64}$/i.test(code);
    input.setAttribute('aria-invalid', String(invalid));
    statusLine.textContent = invalid ? 'تتكوّن بصمة SHA-256 من 64 خانة بأرقام من 0 إلى 9 وأحرف من A إلى F.' : '';
    refresh();
  };
  list.append(label, input);
}
async function pick(append) {
  setBusy(true);
  try {
    const result = await window.madar.choose(append);
    if (!result) return;
    if (result.error) { statusLine.textContent = result.error; return; }
    signedIn(false);
    showRemote(false);
    if (!append) list.replaceChildren();
    const firstAdded = inputs().length;
    for (let i = firstAdded; i < result.names.length; i++) appendRow(result.names[i], i);
    choose.replaceChildren(choose.querySelector('svg'), 'اختيار ملفات أخرى');
    add.hidden = result.names.length >= result.maximum;
    statusLine.textContent = '';
    inputs()[firstAdded].focus();
  } catch { statusLine.textContent = 'تعذّر اختيار الملفات. أعد المحاولة.'; }
  finally { setBusy(false); }
}
choose.onclick = () => pick(false);
fromMadar.onclick = () => showRemote(true);
add.onclick = () => pick(true);
const dialog = document.getElementById('layer-dialog');
const layerLists = document.getElementById('layer-lists');
const layerStatus = document.getElementById('layer-status');
const save = document.getElementById('save-layers');
window.madar.onLayers((token, lists, canSave) => {
  const fields = [];
  layerLists.replaceChildren(...lists.map((item, number) => {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    const file = document.createElement('bdi');
    file.textContent = item.name;
    heading.append('القائمة ' + (number + 1) + ' · ', file);
    section.append(heading);
    for (const design of item.designs) {
      const label = document.createElement('label');
      const name = document.createElement('bdi');
      name.textContent = design.name;
      const detail = document.createElement('small');
      detail.textContent = 'الظهور ' + design.count + ' · طبقات الحزمة ' + design.original.join('، ');
      const input = document.createElement('input');
      input.dir = 'ltr';
      input.inputMode = 'numeric';
      input.placeholder = 'الحزمة';
      input.autocomplete = 'off';
      input.value = design.preferred ?? '';
      input.oninput = () => input.removeAttribute('aria-invalid');
      label.append(name, detail, input);
      fields.push(input);
      section.append(label);
    }
    return section;
  }));
  const hint = canSave ? 'يُحفظ الاختيار محليًا لهذه الملفات فقط.' : 'تعذّر فتح الحفظ المشفّر. يمكنك الفتح لهذه الجلسة فقط.';
  const reset = document.getElementById('reset-layers');
  reset.onclick = () => {
    for (const field of fields) {
      field.value = '';
      field.removeAttribute('aria-invalid');
    }
    layerStatus.textContent = hint;
  };
  layerStatus.textContent = hint;
  save.disabled = !canSave;
  function readLayers() {
    const values = [];
    for (const input of fields) {
      const text = input.value.trim().replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632));
      if (text && !/^[0-9]{1,2}$/.test(text)) {
        input.setAttribute('aria-invalid', 'true');
        layerStatus.textContent = 'أدخل رقمًا صحيحًا من 0 إلى 99 أو اترك الحقل فارغًا.';
        input.focus();
        return;
      }
      values.push(text === '' ? null : Number(text));
    }
    return values;
  }
  document.getElementById('split-layers').onclick = () => {
    const values = readLayers();
    if (!values) return;
    const rows = lists.flatMap(list => list.designs);
    const reserved = new Set(), duplicates = [];
    // An untouched design can have multiple intended layers. Reserve them
    // before allocating a free layer to any single-layer duplicate.
    rows.forEach((row, i) => {
      if (values[i] === null && row.original.length > 1) row.original.forEach(layer => reserved.add(layer));
    });
    for (const explicit of [true, false]) rows.forEach((row, i) => {
      if ((values[i] !== null) !== explicit || (!explicit && row.original.length > 1)) return;
      const layer = values[i] ?? row.original[0];
      if (reserved.has(layer)) duplicates.push(i);
      else reserved.add(layer);
    });
    const free = Array.from({ length: 100 }, (_, i) => i).filter(i => !reserved.has(i));
    if (duplicates.length > free.length) {
      layerStatus.textContent = 'لا تكفي الطبقات المتاحة للفصل. لم تتغيّر الاختيارات.';
      return;
    }
    duplicates.forEach((index, i) => { fields[index].value = String(free[i]); });
    layerStatus.textContent = duplicates.length ?
      'عدد التصاميم المنقولة مؤقتًا ' + duplicates.length + '. راجع الأرقام قبل الفتح.' :
      'لا توجد تصاميم أحادية الطبقة تحتاج إلى فصل.';
  };
  let pending = false;
  async function assign(remember, cancel = false) {
    if (pending) return;
    const values = cancel ? null : readLayers();
    if (values === undefined) return;
    pending = dialog.inert = true;
    try {
      const error = await window.madar.assign(token, values, remember);
      if (error) layerStatus.textContent = error;
      else dialog.close();
    } catch { layerStatus.textContent = 'تعذّر اعتماد الطبقات. أعد المحاولة.'; }
    finally { pending = dialog.inert = false; }
  }
  save.onclick = () => assign(true);
  document.getElementById('apply-layers').onclick = () => assign(false);
  document.getElementById('cancel-layers').onclick = () => assign(false, true);
  dialog.oncancel = event => { event.preventDefault(); void assign(false, true); };
  dialog.showModal();
  layerLists.scrollTop = 0;
});
local.onsubmit = async event => {
  event.preventDefault();
  if (openButton.disabled) return;
  setBusy(true);
  statusLine.textContent = 'جارٍ التحقق من قوائم التشغيل والقوالب…';
  try {
    statusLine.textContent = await window.madar.open(inputs().map(input => input.value.trim().toLowerCase()),
      event.submitter === layersButton);
  }
  catch { statusLine.textContent = 'تعذّر فتح القوائم على هذا الجهاز.'; }
  finally { dialog.close(); setBusy(false); }
};
