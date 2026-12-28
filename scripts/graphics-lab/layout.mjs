// Only operator preferences are stored. No text, file, code or device selection.
const el = id => document.getElementById(id);
const pane = document.querySelector('.workspace');
const divider = el('split');
const preset = el('preset');
const settings = el('layout-options');
const widths = { balanced: 32, preview: 23, editing: 46, compact: 36 };
const clamp = n => Math.min(55, Math.max(23, Math.round(n)));
const osTheme = matchMedia('(prefers-color-scheme: dark)');
const key = 'madar-control-layout-v1';
const desktop = window.madarLayout;
let current, before;
function normalize(value) {
  return {
    width: Number.isFinite(value?.width) ? clamp(value.width) : widths.balanced,
    dense: value?.dense === true, flip: value?.flip === true,
    theme: ['light', 'dark', 'auto'].includes(value?.theme) ? value.theme : 'dark',
    background: ['black', 'gray'].includes(value?.background) ? value.background : 'grid',
    locked: value?.locked === true, tray: value?.tray !== false, shortcuts: value?.shortcuts !== false,
    confirmTakes: value?.confirmTakes === true, autoCue: value?.autoCue === true,
  };
}
function redraw() {
  const { width, flip, dense, theme } = current;
  document.documentElement.dataset.theme = theme === 'auto' ? (osTheme.matches ? 'dark' : 'light') : theme;
  document.body.classList.toggle('compact', dense);
  pane.classList.toggle('flipped', flip);
  pane.style.setProperty('--field-share', width + '%');
  divider.setAttribute('aria-valuenow', String(width));
  divider.setAttribute('aria-valuetext', width + '٪ من مساحة العمل');
  el('dense').checked = dense;
  el('flip').checked = flip;
  el('appearance').value = theme;
  el('background').value = current.background;
  document.body.dataset.grid = current.background;
  document.body.dataset.shortcuts = String(current.shortcuts);
  for (const id of ['tray', 'shortcuts', 'locked','confirmTakes','autoCue']) el(id).checked = current[id];
  for (const id of ['preset', 'dense', 'flip', 'reset-layout']) el(id).disabled = current.locked;
  divider.setAttribute('aria-disabled', String(current.locked));
  divider.tabIndex = current.locked ? -1 : 0;
  preset.value = Object.keys(widths).find(name => widths[name] === width && (name === 'compact') === dense) || 'custom';
}
function persist() {
  const note = el('layout-save');
  const failed = () => { note.textContent = 'تعذّر حفظ التخطيط. سيبقى حتى إغلاق النافذة.'; };
  try {
    if (desktop) desktop.save(current).then(ok => {
      if (ok) note.textContent = 'حُفظ على هذا الجهاز.';
      else failed();
    }).catch(failed);
    else {
      localStorage.setItem(key, JSON.stringify(current));
      note.textContent = 'لهذه الجلسة المحلية.';
    }
  } catch { failed(); }
}
function apply(change) {
  current = normalize({ ...current, ...change });
  redraw();
  persist();
}
try {
  current = normalize(desktop ? await desktop.read() : JSON.parse(localStorage.getItem(key)));
} catch { current = normalize(); }
redraw();
osTheme.addEventListener('change', redraw);
preset.onchange = () => apply({ width: widths[preset.value], dense: preset.value === 'compact' });
el('arrange').onclick = () => {
  if (settings.hidden) before = { ...current };
  settings.hidden = !settings.hidden;
  el('arrange').setAttribute('aria-expanded', String(!settings.hidden));
};
if (desktop?.end) {
  el('finish').hidden = el('tray-option').hidden = false;
  el('finish').onclick = () => desktop.end();
}
el('undo-layout').onclick = () => apply(before);
el('appearance').onchange = event => apply({ theme: event.target.value });
el('background').onchange = event => apply({ background: event.target.value });
for (const name of ['dense', 'flip', 'locked', 'tray', 'shortcuts','confirmTakes','autoCue']) el(name).onchange = event => apply({ [name]: event.target.checked });
el('reset-layout').onclick = () => apply({ width: widths.balanced, dense: false, flip: false });
divider.ondblclick = () => { if (!current.locked) apply({ width: widths.balanced }); };
divider.onkeydown = event => {
  if (current.locked) return;
  const delta = (current.flip ? 1 : -1) * (event.shiftKey ? 5 : 1);
  const width = { ArrowLeft: current.width - delta, ArrowRight: current.width + delta, Home: 23, End: 55 }[event.key];
  if (typeof width !== 'number') return;
  event.preventDefault();
  apply({ width });
};
divider.onpointerdown = event => {
  if (!current.locked && event.button === 0 && event.isPrimary) divider.setPointerCapture(event.pointerId);
};
divider.onpointermove = event => {
  if (current.locked || !divider.hasPointerCapture(event.pointerId)) return;
  const box = pane.getBoundingClientRect();
  const edge = current.flip ? event.clientX - box.left : box.right - event.clientX;
  current.width = clamp((edge - divider.clientWidth / 2) * 100 / box.width);
  redraw();
};
divider.onlostpointercapture = persist;
