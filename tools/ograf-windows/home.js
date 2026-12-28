const choose = document.getElementById('choose');
const add = document.getElementById('add');
const list = document.getElementById('bundles');
const openButton = document.getElementById('open');
const statusLine = document.getElementById('status');
const inputs = () => Array.from(list.querySelectorAll('input'));
function refresh() {
  const hashes = inputs();
  openButton.disabled = !hashes.length || !hashes.every(input => /^[a-f0-9]{64}$/i.test(input.value.trim()));
}
function setBusy(busy) {
  choose.disabled = add.disabled = openButton.disabled = busy;
  for (const input of inputs()) input.disabled = busy;
  if (!busy) refresh();
}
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
add.onclick = () => pick(true);
document.querySelector('form').onsubmit = async event => {
  event.preventDefault();
  if (openButton.disabled) return;
  setBusy(true);
  statusLine.textContent = 'جارٍ التحقق من قوائم التشغيل والقوالب…';
  try { statusLine.textContent = await window.madar.open(inputs().map(input => input.value.trim().toLowerCase())); }
  catch { statusLine.textContent = 'تعذّر فتح القوائم على هذا الجهاز.'; }
  finally { setBusy(false); }
};
