import { t, setLanguage, localizeShell } from './language.mjs';
import { factory, resolveLayout, validateLayouts } from './layouts.mjs';
import { icons } from './icons.mjs';
import { parseRundown } from './rundown.mjs';
import { attachAvi, inspectAvi } from './avi.mjs';
import { playTiming, clockTime } from './timing.mjs';
import {
  freshState,
  freshList,
  findRow,
  playable,
  block,
  scheduleSelection,
  scheduledItems,
  duration,
  length,
  slot,
  importedList,
  norm,
} from './model.mjs';
const api = window.desk,
  $ = (id) => document.getElementById(id);
const esc = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const icon = (n) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + (icons[n] || icons.Link2) + '</svg>';
const btn = (id, n, label) => '<button type="button" id="' + id + '">' + icon(n) + esc(label) + '</button>';
const option = (v, t, selected) =>
  '<option value="' + esc(v) + '" ' + (selected ? 'selected' : '') + '>' + esc(t) + '</option>';
const action = (name, n, label, disabled = false) =>
  '<button data-act="' + name + '" aria-label="' + label + '" title="' + label + '"' +
  (disabled ? ' disabled' : '') + '>' + icon(n) + '</button>';
const kinds = { audio: 'Music2', video: 'FileVideo', image: 'Image' };
const endNames = {
  get hold() {return t('تثبيت');},
  get next() {return t('التالي آليًا');},
  get cue() {return t('تشغيل CUE');},
  get loop() {return t('تكرار');},
};
const modes = {
  get idle() {return t('متوقف');},
  get held() {return t('تثبيت آخر لقطة');},
  get playing() {return t('قيد التشغيل');},
  get paused() {return t('متوقف مؤقتًا');},
  get error() {return t('تعذّر التشغيل');},
};
const titleOf = (r) => r?.title || '—';
const localDate = (t = Date.now()) => {
  const d = new Date(t);
  return new Date(t - d.getTimezoneOffset() * 60000).toISOString();
};
const dt = (t) => new Date(t).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'medium', hour12: false });
const say = (t) => {
  $('message').textContent = t;
  $('message').title = t;
};
const problem = (t) => {
  $('problem').textContent = t;
};
const modal = $('modal');
function dialog(title, html) {
  $('title').textContent = title;
  $('content').innerHTML = html;
  problem('');
  if (!modal.open) modal.showModal();
}
$('close').onclick = () => modal.close();
document.querySelectorAll('[data-i]').forEach((el) => (el.innerHTML = icon(el.dataset.i)));
const translateShell = localizeShell(document.documentElement);
const training = await api.training();
const canSync = !training && typeof api.studioSync === 'function';
const studioModes = { local: 'هذا الجهاز', network: 'استوديو الشبكة' };
const studioStates = {
  off: ['مزامنة الاستوديو', 'المزامنة متوقفة.'],
  waiting: ['مزامنة · انتظار', 'بانتظار تشغيل قصة مرتبطة بنشرة.'],
  sending: ['مزامنة · إرسال', 'يُرسل المشغّل موضع القصة الحالية.'],
  busy: ['مزامنة · مشغول', 'يوجد مرسل آخر في هذا الاستوديو. أوقفه ثم أعد المحاولة.'],
  failed: ['مزامنة · خطأ', 'تعذّرت المزامنة. تحقّق من المجلد وصلاحية الكتابة ثم أعد المحاولة.'],
  unlinked: ['مزامنة · دون ربط', 'المادة غير مرتبطة بنشرة. يلزم معرّف النشرة ومعرّف القصة.'],
};
let studio = { mode: 'off', state: 'off' };
let studioPending = false, studioRevision = 0;
let language = setLanguage(await api.language());
let layouts = await api.layouts();
let activeLayout = layouts.preferred;
let saving = 'جارٍ استعادة القوائم';
let backupAlert = '';
function saveLabel(key) {
  saving = key;
  $('saveStatus').textContent = t(key);
  $('playlistBackups').dataset.warning = String(key === 'تعذّر الحفظ المحلي' || !!backupAlert);
}
function updateLanguage() {
  translateShell();
  const toggle = $('language');
  toggle.lang = language === 'ar' ? 'en' : 'ar';
  toggle.textContent = language === 'ar' ? 'EN' : 'عربي';
  toggle.title = language === 'ar' ? 'English' : 'العربية';
  toggle.setAttribute('aria-label', toggle.title);
  saveLabel(saving);
  paintStudio();
  if (!training) return;
  document.title = t('مدار • تدريب محلي دون إرسال');
  $('server').disabled = true;
  $('server').textContent = t('تدريب محلي');
  $('server').classList.add('training');
  $('emptyMadar').hidden = true;
  $('cgLink').disabled = true;
  $('cgLink').title = t('لفتح قناة الكنترول المحلي شغّل MadarPlayout.exe خارج وضع التدريب.');
  $('cgLink').querySelector('span').textContent = t('الربط خارج التدريب');
  say(t('التدريب معزول عن خادم مدار وعن مخارج البث.'));
}
updateLanguage();
let state = (await api.load()) || freshState();
let selected,
  view = 'list',
  stage = { state: 'idle', muted: true },
  mode = 'hide',
  plan = { armed: false, recent: [], events: [] };
let seen = 0,
  job = '',
  stopped = false,
  connected = false,
  output = { state: 'off' };
const active = () => state.lists.find((l) => l.id === state.activeId);
const row = (id) => findRow(state, id);
const selectedRow = () => active().rows.find((r) => r.id === selected);
const itemTags = [
  { key: 'group', label: () => t('المجموعة') },
  { key: 'category', label: () => t('التصنيف') },
];
let tagFilters = {};
const tagValue = (r, key) => typeof r[key] === 'string' ? r[key].trim().slice(0, 48) : '';
const hasFilters = () => !!(tagFilters.group || tagFilters.category || $('query').value.trim());
const matchesSearch = (r) => itemTags.every(({key}) => !tagFilters[key] || tagFilters[key] === tagValue(r, key)) &&
  norm([r.title, r.mediaName, tagValue(r, 'group'), tagValue(r, 'category')].join(' ')).includes(norm($('query').value.trim()));
function tagOptions(key) {
  const values = new Set(active().rows.map(r => tagValue(r, key)).filter(Boolean));
  return [...values].map(v => option(v, v, tagFilters[key] === v)).join('');
}
function tagBadges(r) {
  return itemTags.map(({key, label}) => {
    const text = tagValue(r, key);
    return text ? '<bdi class="rowTag clip ' + key + '" title="' + label() + ' · ' + esc(text) + '">' + esc(text) + '</bdi>' : '';
  }).join('');
}
const locked = (r) =>
  r.id === stage.currentId ||
  (stage.taking && r.id === stage.cueId) ||
  r.id === job ||
  (plan.armed && plan.events.some((e) => e.listId === state.lists.find((l) => l.rows.includes(r))?.id));
const heldList = () => plan.armed && plan.events.some((e) => e.listId === active().id);
const live = (r) => r.id === stage.currentId;
const canTranscode = (r) => r.src && !r.missing && r.kind !== 'image' && !r.disabled && !locked(r);
const status = (r) =>
  live(r)
    ? ['running', stage.state === 'playing' ? 'ON AIR' : modes[stage.state]]
    : r.id === job
      ? ['prepared', t('جارٍ التجهيز')]
      : r.disabled ? ['skipped', t('معطّلة')]
      : r.missing
        ? ['bad', t('ملف مفقود')]
        : !r.src
          ? ['bad', r.downloadable ? t('بانتظار التنزيل') : t('يحتاج ربطًا')]
          : r.error
            ? ['bad', r.kind === 'image' ? t('تعذّرت قراءة الصورة') : t('يحتاج تهيئة')]
            : r.id === stage.cueId
              ? [
                  stage.cueState === 'error' ? 'bad' : 'prepared',
                  { ready: stage.autoTake ? 'CUE → AUTO' : 'CUE', loading: t('جارٍ التحميل'), error: t('تعذّر التجهيز') }[stage.cueState] || t('بانتظار التجهيز'),
                ]
              : ['ready', t('متاح محليًا')];
function persist() {
  const ticket = ++seen;
  saveLabel('جارٍ الحفظ…');
  return api
    .save(state)
    .then((ok) => {
      if (ticket === seen) saveLabel(ok ? 'محفوظ محليًا' : 'تعذّر الحفظ المحلي');
      return ok;
    })
    .catch(() => {
      if (ticket === seen) saveLabel('تعذّر الحفظ المحلي');
    });
}
function log(text) {
  state.log.unshift({ time: Date.now(), text });
  state.log.length = Math.min(state.log.length, 300);
  persist();
}
async function command(cmd) {
  if (!(await api.command(cmd))) say(t('تعذّر تنفيذ الأمر. تحقق من الملف وجاهزية المحرّك.'));
}
let pendingCue = null;
async function armRow(id, direct = false) {
  const [first, ...following] = block(active(), id);
  if (!first) return say(t('المادة غير جاهزة. اربط ملفًا محليًا قابلًا للقراءة.'));
  if (direct) return command({ type: 'switch', row: first, following });
  // IPC acknowledges dispatch, not preparation. Invalidate the displayed
  // token immediately, even when the new CUE has exactly the same row ID.
  const request = { id, title: first.title, previous: stage.cueToken, current: stage.currentId };
  pendingCue = request;
  cueControls();
  renderItemTools();
  let accepted = false;
  try { accepted = await api.command({ type: 'cue', row: first, following }); }
  catch { /* A rejected IPC call did not confirm dispatch. */ }
  if (!accepted && pendingCue === request) {
    pendingCue = null;
    cueControls();
    renderItemTools();
    say(t('تعذّر تنفيذ الأمر. تحقق من الملف وجاهزية المحرّك.'));
  }
}
// A staged or pending CUE must survive unrelated selection/playlist changes.
const itemReserved = r => locked(r) || r.id === stage.cueId || r.id === pendingCue?.id;
function visibleItem() {
  const r = selectedRow();
  return view === 'list' && r && matchesSearch(r) ? r : undefined;
}
function renderItemTools() {
  const tools = $('itemTools'), list = active().rows;
  tools.hidden = view !== 'list' || !list.length;
  if (tools.hidden) return;
  const r = visibleItem(), index = list.indexOf(r);
  const busy = !r || itemReserved(r) || !!job || importing;
  const [tone, label] = r ? status(r) : ['', ''];
  const title = r ? r.title : t('اختر مادة من نتائج البحث');
  $('itemTitle').title = title;
  $('itemTitle').textContent = title;
  $('itemNumber').textContent = r ? String(index + 1).padStart(2, '0') : '';
  $('itemState').textContent = label;
  $('itemState').className = 'status ' + tone;
  $('itemLinkLabel').textContent = r?.src && !r.missing ? t('استبدال الملف') : t('ربط ملف');
  $('itemToggle').textContent = r?.disabled ? t('إعادة التفعيل') : t('تعطيل');
  $('itemToggle').title = r?.disabled ? t('إعادة المادة إلى تسلسل التشغيل.') : t('تخطّي المادة في التشغيل مع إبقائها في القائمة.');
  $('itemToggle').classList.toggle('restore', !!r?.disabled);
  $('itemPrepare').disabled = busy || !canTranscode(r);
  $('itemEdit').disabled = $('itemLink').disabled = $('itemRemove').disabled = $('itemToggle').disabled = busy;
  $('itemUp').disabled = busy || !canMove(index, index - 1);
  $('itemDown').disabled = busy || !canMove(index, index + 1);
}
function render() {
  $('lists').innerHTML = state.lists.map((l) => option(l.id, l.defaultName ? t('قائمة التشغيل ') + '1' : l.title, l.id === state.activeId)).join('');
  const list = active(), q = hasFilters(), visible = list.rows.filter(matchesSearch);
  const filters = itemTags.filter(({key}) => tagFilters[key]);
  const filterButton = $('itemFilter');
  filterButton.hidden = view === 'plan' || (!filters.length && !list.rows.some(r => r.group || r.category));
  filterButton.classList.toggle('active', !!filters.length);
  filterButton.querySelector('span').textContent = filters.length || '';
  filterButton.title = [t('تصفية حسب المجموعة والتصنيف'), ...filters.map(({key, label}) => label() + ' · ' + tagFilters[key])].join(' — ');
  filterButton.setAttribute('aria-label', filterButton.title);
  const gaps = list.rows.filter((r) => !r.disabled && !playable(r)).length;
  $('counts').textContent =
    t('المواد ') +
    list.rows.length +
    ' · ' +
    duration(list.rows.reduce((n, r) => r.disabled ? n : n + length(r), 0)) +
    (gaps ? t(' · غير جاهز ') + gaps : '');
  $('empty').hidden = list.rows.length > 0;
  $('grid').hidden = !visible.length;
  $('notFound').hidden = !list.rows.length || visible.length > 0;
  $('downloads').hidden = !list.rows.some((r) => (!r.src || r.missing) && r.downloadable);
  $('downloads').disabled = !!job || heldList();
  $('open').disabled = heldList() || !!job;
  $('rows').innerHTML = visible
    .map((r) => {
      const [tone, label] = status(r),
        i = list.rows.indexOf(r);
      const edit = locked(r);
      const up = canMove(i, i - 1), down = canMove(i, i + 1);
      const tool =
        r.downloadable && (!r.src || r.missing)
          ? action('fetch', 'CloudDownload', t('تنزيل من مدار'))
          : action('link', 'Link2', t('ربط ملف'));
      return (
        '<tr data-id="' +
        esc(r.id) +
        '" tabindex="0" aria-selected="' +
        (selected === r.id) +
        '" class="' +
        tone +
        '" draggable="' +
        (up || down) +
        '"><td class="digits" title="' + (up || down ? t('اسحب لتغيير ترتيب المادة') : '') + '">' +
        String(i + 1).padStart(2, '0') +
        '</td>' +
        '<td title="' +
        esc(r.mediaName || r.title) +
        '"><div class="inline"><i>' +
        icon(kinds[r.kind]) +
        '</i><span dir="auto">' +
        esc(r.title) +
        '</span>' + tagBadges(r) + '</div></td>' +
        '<td><span class="status ' +
        tone +
        '">' +
        label +
        '</span></td>' +
        [r.inSec, r.outSec, length(r)]
          .map((t) => '<td class="digits">' + (t === 0 || t ? duration(t, true) : '—') + '</td>')
          .join('') +
        '<td><select aria-label="' + t('نهاية المادة ') +
        (i + 1) +
        '" ' +
        (edit ? 'disabled' : '') +
        '>' +
        Object.entries(endNames)
          .map(([v, n]) => option(v, n, v === r.end))
          .join('') +
        '</select></td>' +
        '<td>' +
        (r.error && canTranscode(r)
          ? action('prepare', 'RefreshCw', t('تهيئة نسخة محلية للتشغيل مع إبقاء الملف الأصلي.'), !!job || importing)
          : '<button data-act="cue" class="stage" ' + (!playable(r) ? 'disabled' : '') + '>CUE</button>') +
        ' ' +
        (edit
          ? icon('LockKeyhole')
          : tool +
            action('edit', 'Pencil', t('تعديل المادة')) +
            action('up', 'ChevronUp', t('نقل لأعلى'), !up) +
            action('down', 'ChevronDown', t('نقل لأسفل'), !down)) +
        '</td></tr>'
      );
    })
    .join('');
  $('sources').innerHTML =
    visible
      .map(
        (r) =>
          '<button data-id="' +
          esc(r.id) +
          '" class="' +
          (live(r) ? 'program' : selected === r.id ? 'chosen' : '') +
          '" ' +
          (playable(r) ? '' : 'disabled') +
          '>' +
          icon(kinds[r.kind]) +
          '<span>' +
          esc(r.title) +
          '</span></button>',
      )
      .join('') || (q ? t('لا توجد مواد مطابقة. امسح البحث لعرض جميع المصادر.') : t('أضف مواد إلى القائمة أولًا.'));
  const options = (kind, source, label) =>
    option('', label, !source) +
    state.lists
      .flatMap((l) =>
        l.rows.filter((r) => r.kind === kind && playable(r)).map((r) => option(r.src, r.title, r.src === source)),
      )
      .join('');
  $('bedList').innerHTML = options('audio', state.bedSrc, t('اختر ملف صوت'));
  $('logo').innerHTML = options('image', state.overlay.logo, t('دون شعار'));
  const s = selectedRow();
  $('cue').disabled = !playable(s) || !matchesSearch(s);
  $('trim').disabled = !s || !matchesSearch(s) || locked(s);
  renderItemTools();
  if (view === 'plan') renderPlan();
  if (view === 'mix') draft();
}
function change(list = active()) {
  // An explicit cue is a promise about a particular cut. Invalidate stale edits.
  if (stage.scheduledTail) {
    // Keep the frozen scheduled sequence, including its last hold.
  } else if ((!stage.cueId || stage.cueAuto) && list.rows.some((r) => r.id === stage.currentId)) {
    command({ type: 'following', rows: block(list, stage.currentId).slice(1) });
  } else if (stage.cueId && list.rows.some((r) => r.id === stage.cueId)) {
    const tail = block(list, stage.cueId);
    command(tail.length ? { type: 'following', rows: tail } : { type: 'clearCue' });
  }
  persist();
  render();
}
const preview = $('preview');
let previewStream;
function choose(id, scroll = false) {
  previewStream?.abort();
  selected = id;
  const r = selectedRow();
  $('previewTitle').textContent = r?.title || t('اختر مادة');
  preview.pause();
  preview.removeAttribute('src');
  preview.load();
  $('still').hidden = preview.hidden = true;
  $('previewBlank').hidden = false;
  $('previewBlank').textContent = r
    ? r.error || (!playable(r) ? t('اربط ملفًا صالحًا للمعاينة') : t('معاينة صوتية صامتة'))
    : t('اختر مادة للمعاينة');
  $('pvTime').textContent = duration(r?.inSec);
  $('scrub').disabled = $('previewPlay').disabled = !playable(r) || r.kind === 'image';
  if (playable(r)) {
    if (r.kind === 'image') {
      $('still').src = r.src;
      $('still').hidden = false;
    } else {
      if (r.avi) {
        previewStream = new AbortController();
        attachAvi(preview,r.src,r.avi,r.inSec,previewStream.signal);
      } else preview.src = r.src;
      preview.hidden = r.kind !== 'video';
      preview.currentTime = r.inSec;
      $('scrub').min = r.inSec;
      $('scrub').max = r.outSec;
      $('scrub').value = r.inSec;
    }
    $('previewBlank').hidden = r.kind !== 'audio';
  }
  render();
  if (scroll) document.querySelector('tr[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
}
preview.onplay = () => ($('previewPlay').innerHTML = icon('Pause'));
preview.onpause = () => ($('previewPlay').innerHTML = icon('Play'));
preview.onerror = () => {
  if (preview.getAttribute('src')) say(t('لا يمكن معاينة الملف. راجع ربط المادة أو تهيئتها.'));
};
preview.ontimeupdate = () => {
  const s = selectedRow();
  if (!s || !preview.getAttribute('src')) return;
  if (preview.currentTime >= s.outSec) preview.pause();
  $('scrub').value = preview.currentTime;
  $('pvTime').textContent = duration(preview.currentTime, true);
};
$('previewPlay').onclick = () => {
  if (!preview.paused) return preview.pause();
  if (preview.currentTime >= selectedRow().outSec - 0.01) preview.currentTime = selectedRow().inSec;
  preview.play().catch(() => say(t('تعذّرت قراءة الملف.')));
};
$('scrub').oninput = () => {
  preview.currentTime = Number($('scrub').value);
};
function cueControls(cue = row(stage.cueId)) {
  const ready = $('ready'), auto = $('autoTake');
  const loaded = !pendingCue && stage.cueState === 'ready' && !!stage.cueToken;
  ready.textContent = pendingCue ? t('جارٍ التجهيز') + ' · ' + pendingCue.title :
    cue ? (stage.cueState === 'ready' ? 'CUE' : status(cue)[1]) + ' · ' + cue.title : t('لا توجد مادة مجهّزة');
  ready.title = ready.textContent;
  ready.classList.toggle('good', loaded);
  $('take').disabled = !cue || !loaded;
  auto.disabled = !loaded || !stage.mayOverrideEnd;
  auto.setAttribute('aria-pressed',String(!!stage.autoTake));
  auto.title = stage.autoTake ? t('إلغاء الانتقال التلقائي لهذا التجهيز') : t('تشغيل المادة المجهّزة عند النهاية');
  if (auto.disabled) auto.title = pendingCue ? t('جارٍ التجهيز') :
    stage.scheduledTail ? t('تتحكم الجدولة في هذا الانتقال') : t('جهّز مادة أثناء التشغيل دون تكرار');
  auto.setAttribute('aria-label',auto.title);
}
function report(s) {
  const before = stage;
  stage = s;
  const current = row(s.currentId),
    cue = row(s.cueId),
    time = current ? s.position - current.inSec : 0;
  $('current').textContent = current?.title || t('لا توجد مادة جارية');
  $('pgmFlag').textContent = s.state === 'playing' ? 'ON AIR' : 'PGM';
  $('pgmStatus').textContent = modes[s.state] || t('الاتصال بالمحرّك منقطع');
  $('pgm').classList.toggle('active', !!current);
  $('remaining').textContent = duration(current ? current.outSec - s.position : 0, true);
  $('remaining').classList.toggle('warn', !!current && current.outSec - s.position <= 5);
  $('played').value = current ? time / length(current) : 0;
  $('elapsed').textContent = duration(time, true);
  $('blank').hidden = !!s.thumbnail;
  $('confidence').hidden = !s.thumbnail;
  if (s.thumbnail) $('confidence').src = s.thumbnail;
  cueControls(cue);
  for (const [i, name] of ['left', 'right'].entries()) {
    const db = s.meters?.[i] ?? -72;
    $(name).value = Math.max(0, 60 + db);
    $(name).title = (i ? 'R ' : 'L ') + (db <= -60 ? '−∞' : db.toFixed(1)) + ' dBFS';
  }
  $('pause').disabled = !['playing', 'paused'].includes(s.state);
  $('pause').innerHTML = icon(s.state === 'paused' ? 'Play' : 'Pause');
  $('mute').innerHTML = icon(s.muted ? 'VolumeX' : 'Volume2');
  $('mute').classList.toggle('hot', s.muted);
  $('mute').title = s.muted ? t('فتح صوت البرنامج') : t('كتم صوت البرنامج');
  $('mute').setAttribute('aria-label', $('mute').title);
  $('stopBed').disabled = !s.mix?.bedSrc;
  $('clearOverlay').disabled = !s.mix?.overlay?.visible;
  if (s.graphicsLinked!==before.graphicsLinked) {
    $('cgLink').classList.toggle('primary',!!s.graphicsLinked);
    $('cgLink').querySelector('span').textContent=s.graphicsLinked?t('فصل الكنترول'):t('ربط الكنترول');
    if(before.graphicsLinked&&!s.graphicsLinked)say(t('فُصلت طبقة كنترول الجرافيك.'));
  }
  $('overlay').textContent = s.mix?.overlay?.visible ? t('تحديث الشارة') : t('إظهار الشارة');
  if (s.message && s.message !== before.message) say(t(s.message));
  // Follow automatic preparation only when the operator is still looking at
  // the shot just taken. Don't interrupt preview of a different clip or list.
  if (
    cue &&
    s.cueAuto &&
    s.cueId !== before.cueId &&
    current?.id === selected &&
    active().rows.includes(cue) &&
    !modal.open &&
    view === 'list' &&
    !hasFilters()
  )
    choose(cue.id, true);
  if (
    s.currentId !== before.currentId ||
    s.state !== before.state ||
    s.cueId !== before.cueId ||
    s.cueState !== before.cueState ||
    s.taking !== before.taking ||
    s.autoTake !== before.autoTake
  ) {
    if (s.currentId !== before.currentId && (before.currentId || current))
      log(current ? t('بدأ تشغيل ') + current.title : t('توقّف البرنامج'));
    render();
  }
}
let pressed, autoPress;
$('autoTake').onpointerdown = () => { autoPress = stage.cueToken; };
$('autoTake').onclick = (e) => {
  if (pendingCue) return;
  if (e.detail && autoPress !== stage.cueToken) return say(t('تغيّرت المادة المجهّزة. راجعها قبل النقل.'));
  if (stage.mayOverrideEnd && stage.cueToken) command({type:'autoTake',cueToken:stage.cueToken,enabled:!stage.autoTake});
};
$('take').onpointerdown = () => {
  pressed = stage.cueToken;
};
$('take').onclick = (e) => {
  if (pendingCue) return;
  if (e.detail && pressed !== stage.cueToken) return say(t('تغيّرت المادة المجهّزة. راجعها قبل النقل.'));
  if (stage.cueId && stage.cueToken && stage.cueState === 'ready')
    command({ type: 'take', id: stage.cueId, cueToken: stage.cueToken });
};
$('pause').onclick = () => command({ type: stage.state === 'paused' ? 'resume' : 'pause' });
$('mute').onclick = () => command({ type: 'mute', value: !stage.muted });
$('stop').onclick = () => command({ type: 'stop' });
$('cue').onclick = () => armRow(selected);
$('show').onclick = () => api.output(mode === 'hide' ? 'show' : 'hide');
$('full').onclick = () => api.output(mode === 'fullscreen' ? 'show' : 'fullscreen');
$('query').oninput = render;
$('itemFilter').onclick = () => {
  const fields = itemTags.map(({key,label}) => '<label>' + label() + '<select id="filter-' + key + '">' +
    option('', t('عرض الكل'), !tagFilters[key]) + tagOptions(key) + '</select></label>').join('');
  dialog(t('تصفية حسب المجموعة والتصنيف'), '<form class="form" id="filterForm">' + fields +
    '<small>' + t('التصفية تغيّر العرض فقط. يبقى ترتيب التشغيل كما هو.') + '</small><div class="line">' +
    btn('clearTags', 'X', t('مسح التصفية')) + '<div class="spacer"></div><button class="primary">' +
    t('تطبيق التصفية') + '</button></div></form>');
  $('filterForm').onsubmit = e => {
    e.preventDefault();
    for (const { key } of itemTags) tagFilters[key] = $('filter-' + key).value;
    modal.close();
    render();
  };
  $('clearTags').onclick = () => {
    tagFilters = {};
    modal.close();
    render();
  };
};
$('lists').onchange = () => switchList($('lists').value);
function switchList(id) {
  state.activeId = id;
  tagFilters = {};
  $('query').value = '';
  choose(active().rows[0]?.id);
  persist();
}
function showView(v) {
  view = v;
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', b.dataset.view === v);
  for (const id of ['list', 'mix', 'plan']) $(id).hidden = id !== v;
  $('find').hidden = v === 'plan';
  draft();
  render();
}
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => showView(b.dataset.view);
$('new').onclick = () => manageList(true);
$('editList').onclick = () => manageList(false);
function manageList(add) {
  const list = active();
  dialog(
    add ? t('قائمة جديدة') : t('إدارة قائمة التشغيل'),
    '<form class="form" id="listForm"><label>' + t('اسم القائمة') + '<input id="name" maxlength="96" required></label><div class="line">' +
      (!add ? btn('remove', 'Trash2', t('حذف القائمة')) : '') +
      '<span class="spacer"></span><button class="primary">' + t('حفظ') + '</button></div></form>',
  );
  $('name').value = add ? t('قائمة التشغيل ') + (state.lists.length + 1) : list.title;
  $('name').select();
  $('listForm').onsubmit = (e) => {
    e.preventDefault();
    const name = $('name').value.trim();
    if (!name) return;
    if (add) {
      const l = freshList(name);
      state.lists.push(l);
      switchList(l.id);
    } else {
      list.title = name;
      delete list.defaultName;
      persist();
      render();
    }
    modal.close();
  };
  if (!add) {
    $('remove').disabled =
      state.lists.length === 1 ||
      list.rows.some((r) => locked(r) || r.id === stage.cueId) ||
      state.events.some((e) => e.listId === list.id);
    $('remove').onclick = () => {
      dialog(
        t('حذف القائمة؟'),
        '<p>' + t('تُحذف القائمة من الجهاز فقط. تبقى ملفات الوسائط محفوظة.') + '</p>' + btn('confirm', 'Trash2', t('حذف ') + list.title),
      );
      $('confirm').onclick = () => {
        if (list.rows.some((r) => locked(r) || r.id === stage.cueId) ||
            state.events.some((e) => e.listId === list.id)) return;
        state.lists = state.lists.filter((l) => l !== list);
        switchList(state.lists[0].id);
        modal.close();
      };
    };
  }
}

async function selectMedia(dropped) {
  try {
    const { files, selected } = dropped
      ? { files: await api.dropFiles(dropped), selected: dropped.length }
      : await api.openFiles(true);
    if (files.length === selected) return { files, warning: '' };
    if (files.length) return { files, warning: t('ملفات لم تُضف: ') + (selected - files.length) + ' · ' + mediaHelp() };
  } catch { /* Never expose IPC errors or filesystem paths. */ }
  return { files: [], warning: t('تعذّر فتح الملفات. ') + mediaHelp() };
}
const mediaHelp = () => t('تحقق من الصيغة وصلاحية القراءة واتصال قرص الشبكة، أو جرّب نسخة محلية.');

function inspectFile(file) {
  if (file.kind === 'video' && /\.avi$/i.test(file.title)) return inspectAvi(file,t);
  return new Promise((resolve) => {
    const image = file.kind === 'image',
      el = document.createElement(image ? 'img' : file.kind);
    const timeout = setTimeout(() => done(0, t('انتهت مهلة القراءة. تحقق من الاتصال أو جرّب نسخة محلية.')), 8000);
    function done(seconds, error) {
      clearTimeout(timeout);
      el.onerror = el.onload = el.onloadeddata = null;
      const duration = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
      el.removeAttribute('src');
      if (!image) el.load();
      resolve({ ...file, avi:null, duration, error: duration ? '' : error || (image
        ? t('تعذّرت قراءة الصورة. اختر صورة سليمة بصيغة مدعومة.')
        : t('تعذّرت قراءة الوسائط. جرّب تهيئة نسخة محلية من صف المادة.')) });
    }
    el.onerror = () => done(0);
    if (image) el.onload = () => done(5);
    else {
      el.preload = 'auto';
      el.muted = true;
      el.onloadeddata = () => done(file.kind === 'audio' || el.videoWidth ? el.duration : 0);
    }
    el.src = file.src;
  });
}
let importing = false;
function linkSlot(row, info) {
  const slotInfo = slot(row, info);
  if (!row.src && !info.error && row.duration > 0) {
    if (info.kind === 'image') slotInfo.duration = row.duration;
    slotInfo.outSec = Math.min(row.duration, slotInfo.duration);
  }
  return slotInfo;
}

// Only operator-picked files can be linked. The rundown has no path, session,
// download or scheduling authority, even if it also contains graphics or text.
$('localList').onclick = $('emptyRundown').onclick = () => {
  if (importing || job) return say(t('انتظر اكتمال العملية الحالية.'));
  dialog(t('استيراد نشرة محلية'),
    '<form class="form" id="localForm"><label>' + t('ملف النشرة') + '<input type="file" id="manifest" accept=".json" required></label>' +
    '<small>' + t('اختر ملف JSON. للتجربة افتح studio.madar.json من مجلد Demo.') + '</small>' +
    '<div id="localReview" hidden><strong id="localSummary"></strong>' +
    '<p id="localInfo"></p>' + btn('pickMedia','FolderOpen',t('اختيار وسائط النشرة')) +
    '<p>' + t('تُفتح قائمة مستقلة دون تشغيل. تبقى المواد الناقصة في ترتيبها حتى تربطها يدويًا.') + '</p>' +
    '<button class="primary">' + t('استيراد القائمة') + '</button></div></form>');
  const form = $('localForm'), input = $('manifest');
  let draft, reading = false;
  const here = () => form.isConnected && modal.open;
  function review() {
    const ready = draft.rows.filter(playable).length;
    $('localSummary').textContent = draft.title + ' · ' + draft.rows.length + t(' مواد');
    $('localInfo').textContent = t('جاهز ') + ready + t(' · يحتاج مراجعة ') + (draft.rows.length - ready);
    $('localReview').hidden = false;
  }
  input.onchange = async () => {
    draft = null;
    problem('');
    $('localReview').hidden = true;
    const file = input.files[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) return problem(t('حجم ملف النشرة يتجاوز ٤ ميغابايت.'));
    try {
      const data = parseRundown(await file.text());
      if (!here() || input.files[0] !== file) return;
      draft = freshList(data.title, data.rows.map(r => ({
        ...r, id: crypto.randomUUID(), src: '', inSec: 0, outSec: r.duration,
      })));
      review();
    } catch (error) {
      if (here() && input.files[0] === file) problem(t(error.message) || t('تعذّرت قراءة النشرة.'));
    }
  };
  $('pickMedia').onclick = async () => {
    if (!draft || reading) return;
    reading = input.disabled = true;
    const controls = form.querySelectorAll('button');
    controls.forEach(b => b.disabled = true);
    try {
      const { files, warning } = await selectMedia();
      if (!here()) return;
      if (!files.length) {
        if (warning) problem(warning);
        return;
      }
      const index = new Map();
      for (const f of files) {
        const key = f.title.toLowerCase();
        index.set(key, index.has(key) ? null : f);
      }
      const inspected = new Map();
      let ambiguous = false;
      for (const row of draft.rows) {
        const f = index.get(row.mediaName.toLowerCase());
        if (f === null) ambiguous = true;
        if (!f || f.kind !== row.kind) continue;
        if (!inspected.has(f.src)) {
          $('localInfo').textContent = t('فحص ') + f.title;
          inspected.set(f.src, await inspectFile(f));
          if (!here()) return;
        }
        Object.assign(row, linkSlot(row, inspected.get(f.src)));
      }
      review();
      problem([warning, ambiguous && t('تكرّر اسم ملف في اختيارك. اختر نسخة واحدة فقط للربط.')].filter(Boolean).join(' · '));
    } catch {
      if (here()) problem(t('تعذّر فحص الوسائط. أعد اختيار الملفات المحلية.'));
    } finally {
      reading = input.disabled = false;
      controls.forEach(b => b.disabled = false);
    }
  };
  form.onsubmit = e => {
    e.preventDefault();
    if (!draft || reading || !here() || job || importing) return;
    state.lists.push(draft);
    switchList(draft.id);
    showView('list');
    modal.close();
    say(t('استُوردت النشرة محليًا. راجع المواد قبل التجهيز.'));
  };
};
async function insert({ files, warning }, target, before) {
  if (!files.length) {
    if (warning) say(warning);
    return;
  }
  const list = active();
  if (importing || heldList() || job)
    return say(t('تعذّرت الإضافة. تحقق من الملفات أو أوقف الجدولة أولًا.'));
  if (target && (files.length !== 1 || warning)) return say(t('اختر ملفًا واحدًا للربط.'));
  importing = true;
  render();
  let first, readError;
  try {
    for (const [i, file] of files.entries()) {
      say(t('قراءة ') + (i + 1) + t(' من ') + files.length + ' · ' + file.title);
      const info = await inspectFile(file);
      readError ||= info.error;
      if (
        !state.lists.includes(list) ||
        active() !== list ||
        heldList() ||
        (target && (locked(target) || !list.rows.includes(target)))
      )
        break;
      if (target) {
        unlinkCue(target);
        Object.assign(target, linkSlot(target, info));
        first = target;
      } else {
        // The list or cue may have changed while reading metadata. Never
        // silently fall back to appending if the indicated boundary is gone.
        const index = before ? list.rows.indexOf(before) : list.rows.length;
        if (before && !canInsert(index)) {
          say(t('تغيّر موضع الإدراج. راجع القائمة وأعد الإفلات.'));
          break;
        }
        const r = slot({}, info);
        first ??= r;
        list.rows.splice(index, 0, r);
      }
      if (i % 10 === 9) change();
    }
    if (first) {
      change(list);
      if (active() === list) {
        tagFilters = {};
        $('query').value = '';
        choose(first.id, true);
      }
      say([warning, readError].filter(Boolean).join(' · ') || t('تمت الإضافة محليًا. جهّز المادة ثم انقلها للبرنامج.'));
    }
  } finally {
    importing = false;
    render();
  }
}
$('open').onclick = $('emptyLocal').onclick = async () => {
  await insert(await selectMedia());
};
function unlinkCue(r) {
  if (r.id === stage.cueId) {
    stage.cueId = null;
    $('take').disabled = true;
    command({ type: 'clearCue' });
  }
}
const rows = $('rows');
// A move shifts every row between its endpoints. Neither the drag gesture
// nor the keyboard buttons may displace a live or prepared item indirectly.
function canShift(from, to) {
  const list = active().rows;
  if (stage.taking || heldList() || from < 0 || to >= list.length) return false;
  for (let i = from; i <= to; i++) {
    const id = list[i].id;
    if (id === stage.currentId || id === stage.cueId || id === pendingCue?.id || id === job) return false;
  }
  return true;
}
function canInsert(index) {
  return canShift(index, active().rows.length - 1);
}
function canMove(from, to) {
  return from !== to && !importing && !job && !hasFilters() &&
    canShift(Math.min(from, to), Math.max(from, to));
}
function move(r, to, button) {
  const items = active().rows, from = items.indexOf(r);
  if (modal.open || !canMove(from, to)) return;
  items.splice(from, 1);
  items.splice(to, 0, r);
  change();
  const moved = rows.children[to];
  const control = button && moved.querySelector('[data-act="' + button + '"]:enabled');
  (control || moved).focus({ preventScroll: true });
  moved.scrollIntoView({ block: 'nearest' });
}
const rowType = 'application/x-madar-row';
let dragging, marked;
function clearMarker() {
  if (marked) delete marked.dataset.insert;
  marked = undefined;
  $('drop').hidden = true;
}
function endDrag() {
  clearMarker();
  dragging?.node.classList.remove('moving');
  dragging = undefined;
}
rows.ondragstart = (e) => {
  endDrag();
  const node = e.target.closest('tr');
  if (!node?.draggable || modal.open) return e.preventDefault();
  const list = active(), item = list.rows.find(r => r.id === node.dataset.id);
  if (!item) return e.preventDefault();
  dragging = { node, list, item, token: crypto.randomUUID() };
  e.dataTransfer.setData(rowType, dragging.token);
  e.dataTransfer.effectAllowed = 'move';
  node.classList.add('moving');
};
document.ondragend = endDrag;
document.ondragleave = e => {
  if (!e.relatedTarget) clearMarker();
};
function dropTarget(e) {
  const list = active(), files = e.dataTransfer.types.includes('Files');
  if (modal.open || importing || job || heldList() || stage.taking) return;
  if (!files && (!dragging || !dragging.node.isConnected || dragging.list !== list ||
      !e.dataTransfer.types.includes(rowType) || !$('list').contains(e.target))) return;
  let node, side, index = list.rows.length;
  if ($('list').contains(e.target) && !hasFilters() && list.rows.length) {
    const hit = e.target.closest('#rows tr'), header = e.target.closest('thead');
    node = hit || (header ? rows.firstElementChild : rows.lastElementChild);
    const b = node.getBoundingClientRect();
    side = header || (hit && e.clientY < b.top + b.height / 2) ? 'before' : 'after';
    const at = list.rows.findIndex(r => r.id === node.dataset.id);
    if (at < 0) return;
    index = at + (side === 'after' ? 1 : 0);
  }
  if (files) {
    if (canInsert(index)) return { node, side, list, before: list.rows[index], effect: 'copy' };
    return;
  }
  const from = list.rows.indexOf(dragging.item);
  const to = index > from ? index - 1 : index;
  if (canMove(from, to)) return { node, side, to, effect: 'move' };
}
document.ondragover = e => {
  e.preventDefault();
  const target = dropTarget(e);
  e.dataTransfer.dropEffect = target?.effect || 'none';
  if (marked !== target?.node) clearMarker();
  marked = target?.node;
  if (marked) marked.dataset.insert = target.side;
  $('drop').hidden = !target || !!marked;
};
document.ondrop = async e => {
  e.preventDefault();
  const target = dropTarget(e), source = dragging;
  endDrag();
  if (!target) return;
  if (target.effect === 'move') {
    if (e.dataTransfer.getData(rowType) === source.token) move(source.item, target.to);
    return;
  }
  const files = [...e.dataTransfer.files];
  if (files.some(file => file.name.toLowerCase().endsWith('.json'))) {
    if (files.length !== 1) return say(t('أفلت ملف النشرة وحده، ثم اختر وسائطه في المراجعة.'));
    $('localList').click();
    const input = $('manifest');
    input.files = e.dataTransfer.files;
    input.dispatchEvent(new Event('change'));
    return;
  }
  const items = await selectMedia(files);
  if (modal.open || active() !== target.list) return;
  await insert(items, null, target.before);
};
rows.onchange = (e) => {
  const r = row(e.target.closest('tr')?.dataset.id);
  if (!r || locked(r) || !Object.hasOwn(endNames, e.target.value)) return;
  unlinkCue(r);
  r.end = e.target.value;
  change();
};
rows.onclick = (e) => {
  const r = row(e.target.closest('tr')?.dataset.id);
  if (!r || e.target.closest('select')) return;
  const act = e.target.closest('button')?.dataset.act;
  if (!act || act === 'cue') {
    choose(r.id);
    if (act) armRow(r.id);
    return;
  }
  return runItemAction(r, act);
};
let itemPress;
$('itemTools').onpointerdown = () => { itemPress = visibleItem(); };
$('itemTools').onclick = (event) => {
  const control = event.target.closest('button'), r = visibleItem();
  if (!control || control.disabled || !r || modal.open || itemReserved(r) || importing || job) return;
  // A transition may change the selection between pointer down and click.
  if (event.detail && r !== itemPress) return;
  return runItemAction(r, control.dataset.command, control);
};
async function runItemAction(r, act, control) {
  if (locked(r) || !active().rows.includes(r) || !matchesSearch(r)) return;
  if (act === 'up' || act === 'down') {
    move(r, active().rows.indexOf(r) + (act === 'up' ? -1 : 1), act);
    if (control && !control.disabled) control.focus({ preventScroll:true });
  }
  if (act === 'link') {
    const selection = await selectMedia();
    if (control && (visibleItem() !== r || itemReserved(r))) return;
    if (matchesSearch(r)) await insert(selection, r);
  }
  if (act === 'prepare' && canTranscode(r)) prepare([r], 'prepare');
  if (act === 'fetch') prepare([r], 'fetch');
  if (act === 'edit') editRow(r);
  if (act === 'toggle' && !itemReserved(r)) {
    r.disabled = !r.disabled;
    change();
    choose(r.id);
  }
  if (act === 'remove') removeRow(r);
}
function removeRow(r) {
  const list = active(), visible = list.rows.filter(matchesSearch), index = visible.indexOf(r);
  if (index < 0 || itemReserved(r)) return;
  list.rows = list.rows.filter((m) => m !== r);
  // A removed first row must never silently retarget a bounded schedule.
  state.events = state.events.filter((e) => e.rowId !== r.id || e.scope === 'single' || e.scope === 'range');
  if (modal.open) modal.close();
  change();
  choose((visible[index + 1] || visible[index - 1])?.id);
  say(t('أزيل الصف من القائمة. بقي الملف على الجهاز.'));
}
$('trim').onclick = () => editRow(selectedRow());
function editRow(r) {
  if (!r || locked(r)) return;
  const valid = playable(r.disabled ? { ...r, disabled:false } : r),
    image = r.kind === 'image';
  const field = (id, text, value) =>
    '<label>' +
    text +
    '<input id="' +
    id +
    '" type="number" dir="ltr" min="0" step="any" value="' +
    Number(value) +
    '" required></label>';
  dialog(
    t('تعديل المادة'),
    '<form class="form" id="editor"><label>' + t('اسم المادة') + '<input required maxlength="180" id="rowName"></label>' +
      '<div class="line">' + itemTags.map(({key,label}) => '<label>' + label() +
        '<input dir="auto" maxlength="48" id="row-' + key + '" list="options-' + key + '" placeholder="' + t('اختياري') +
        '"><datalist id="options-' + key + '">' + tagOptions(key) + '</datalist></label>').join('') + '</div>' +
      (valid
        ? '<div class="line">' +
          (image ? '' : field('inPoint', t('الدخول بالثواني'), r.inSec)) +
          field('outPoint', image ? t('مدة الصورة بالثواني') : t('الخروج بالثواني'), r.outSec) +
          '</div>' +
          (image
            ? ''
            : '<small>' + t('طول الملف ') +
              duration(r.duration, true) +
              '</small>' +
              (r.id === selected
                ? '<div class="line">' +
                  btn('markIn', 'Scissors', t('الدخول عند المؤشر')) +
                  btn('markOut', 'Scissors', t('الخروج عند المؤشر')) +
                  '</div>'
                : ''))
        : '<p>' + esc(r.error || t('اربط الملف أو نزّله لتعديل المدة.')) + '</p>') +
      '<div class="line">' +
      btn('deleteRow', 'Trash2', t('إزالة الصف')) +
      btn('replace', 'Link2', t('ربط ملف')) +
      (r.src && !image && !r.missing ? btn('prepare', 'RefreshCw', t('تهيئة')) : '') +
      '<span class="spacer"></span><button class="primary">' + t('حفظ') + '</button></div></form>',
  );
  $('rowName').value = r.title;
  for (const { key } of itemTags) $('row-' + key).value = tagValue(r, key);
  if ($('markIn'))
    for (const [id, target] of [
      ['markIn', 'inPoint'],
      ['markOut', 'outPoint'],
    ])
      $(id).onclick = () => {
        $(target).value = preview.currentTime.toFixed(3);
      };
  $('editor').onsubmit = (e) => {
    e.preventDefault();
    if (locked(r)) return problem(t('أصبحت المادة قيد التشغيل أو الجدولة.'));
    if (!$('rowName').value.trim()) return problem(t('اكتب اسم المادة.'));
    if (valid) {
      const start = image ? 0 : Number($('inPoint').value),
        end = Number($('outPoint').value);
      if (start < 0 || end - start < 0.04 || end > (image ? 86400 : r.duration))
        return problem(t('راجع نقاط القص وطول المادة.'));
      r.inSec = start;
      r.outSec = end;
      if (image) r.duration = end;
    }
    r.title = $('rowName').value.trim();
    for (const { key } of itemTags) {
      const value = $('row-' + key).value.trim();
      if (value) r[key] = value;
      else delete r[key];
    }
    unlinkCue(r);
    modal.close();
    change();
    choose(r.id);
  };
  $('replace').onclick = async () => {
    const editor = $('editor'), selection = await selectMedia();
    if (!modal.open || !editor.isConnected) return;
    if (selection.warning) return problem(selection.warning);
    if (!selection.files.length) return;
    if (selection.files.length !== 1) return problem(t('اختر ملفًا واحدًا للربط.'));
    modal.close();
    await insert(selection, r);
  };
  $('deleteRow').disabled = itemReserved(r);
  $('deleteRow').onclick = () => {
    if (itemReserved(r)) return problem(t('المادة محجوزة للتشغيل.'));
    removeRow(r);
  };
  if ($('prepare'))
    $('prepare').onclick = () => {
      modal.close();
      prepare([r], 'prepare');
    };
}

api.onCache((s) => {
  if (s.id !== job) return;
  say(
    t('جارٍ التجهيز') + ' ' +
      titleOf(row(job)) +
      ' · ' +
      (s.seconds != null
        ? duration(s.seconds)
        : s.total
          ? Math.floor((100 * s.loaded) / s.total) + '%'
          : Math.ceil(s.loaded / 1048576) + ' MB'),
  );
});
$('cancelJob').onclick = () => {
  stopped = true;
  api.cache({ action: 'cancel', id: job });
};
$('downloads').onclick = () =>
  prepare(
    active().rows.filter((r) => r.downloadable && (!r.src || r.missing)),
    'fetch',
  );
async function prepare(items, action) {
  if (job || importing) return say(t('انتظر اكتمال العملية الحالية.'));
  stopped = false;
  let success = 0,
    failure = '';
  try {
    for (const r of items) {
      if (stopped || locked(r) || !row(r.id)) break;
      const owner = state.lists.find((l) => l.rows.includes(r));
      job = r.id;
      $('cancelJob').hidden = false;
      say(t('جارٍ التجهيز') + ' ' + r.title + '…');
      render();
      const result = await api.cache({ action, id: r.id, src: r.src, source: r.source });
      if (!result.ok) {
        failure = t(result.error);
        break;
      }
      const info = await inspectFile(result.item);
      if (stopped || stage.currentId === r.id || row(r.id) !== r) break;
      if (info.error && playable(r)) {
        failure = t('فشلت تهيئة الملف. بقيت النسخة السابقة.');
        break;
      }
      const was = playable(r),
        start = r.inSec,
        end = r.outSec;
      unlinkCue(r);
      Object.assign(r, slot(r, info), { digest: result.digest });
      if (was && action === 'prepare' && start < info.duration) {
        r.inSec = start;
        r.outSec = Math.min(info.duration, end);
      }
      if (playable(r)) success++;
      else failure = info.error;
      change(owner);
      if (selected === r.id) choose(r.id);
    }
  } catch {
    failure = t('تعذّر تجهيز الملف محليًا. راجع مساحة القرص.');
  } finally {
    job = '';
    $('cancelJob').hidden = true;
    render();
    say(
      (stopped ? t('توقف التجهيز. ') : '') +
        t('جاهز ') +
        success +
        t(' من ') +
        items.length +
        ' · ' +
        (failure || t('تحقق من المعاينة قبل التشغيل.')),
    );
  }
}
let origin = 'https://aqwork.tech',
  lastQuery = { kind: 'bulletin', date: localDate().slice(0, 10) };
function connection() {
  if (job) return say(t('انتظر اكتمال تجهيز المادة قبل تغيير الاتصال.'));
  if (connected) return catalog();
  dialog(
    t('الاتصال بمدار'),
    '<form id="login" class="form" autocomplete="off"><label>' + t('عنوان خادم المؤسسة') + '<input dir="ltr" id="origin" type="url" required></label>' +
      '<label>' + t('اسم المستخدم أو البريد') + '<input id="username" required></label><label>' + t('كلمة المرور') + '<input type="password" dir="ltr" id="password" required></label>' +
      '<label>' + t('رمز التحقق عند تفعيله') + '<input dir="ltr" id="otp" inputmode="numeric" autocomplete="one-time-code"></label>' +
      '<small>' + t('تحقق من عنوان المؤسسة قبل الدخول. لا تُحفظ كلمة المرور أو الجلسة على القرص.') + '</small><button class="primary">' + t('دخول واستعراض القوائم') + '</button></form>',
  );
  $('origin').value = origin;
  $('login').onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    const params = {
      origin: $('origin').value.trim(),
      email: $('username').value,
      password: $('password').value,
      totp: $('otp').value,
    };
    $('password').value = $('otp').value = '';
    await submit(form, 'login', params, () => {
      origin = params.origin;
      connected = true;
      catalog();
    });
  };
}
async function submit(form, action, params, success) {
  const button = form.querySelector('button.primary');
  if (button.disabled) return;
  button.disabled = true;
  problem(t('جارٍ الاتصال…'));
  try {
    const res = await api.madar(action, params);
    if (!modal.open || !form.isConnected) {
      if (action === 'login' && res.ok) await api.madar('logout');
      return;
    }
    if (!res.ok) return problem(t(res.error) || t('تعذر استرداد البيانات.'));
    problem('');
    success(res);
  } catch {
    if (form.isConnected) problem(t('تعذّر الاتصال بمدار. راجع الشبكة وحاول من جديد.'));
  } finally {
    button.disabled = false;
  }
}
function catalog() {
  dialog(
    t('استيراد قائمة من مدار'),
    '<div class="line"><bdi class="clip" dir="ltr">' +
      esc(origin) +
      '</bdi><span class="spacer"></span>' +
      btn('logout', 'Unplug', t('خروج')) +
      '</div>' +
      '<form id="catalog" class="form"><div class="line"><label>' + t('المحتوى') + '<select id="kind">' +
      option('bulletin', t('نشرة أخبار'), lastQuery.kind === 'bulletin') +
      option('episode', t('حلقة برنامج'), lastQuery.kind === 'episode') +
      '</select></label>' +
      '<label>' + t('التاريخ') + '<input type="date" required id="date" value="' +
      lastQuery.date +
      '"></label></div><button class="primary">' + t('عرض القوائم') + '</button></form><div id="found"></div>',
  );
  $('logout').onclick = async () => {
    connected = false;
    modal.close();
    await api.madar('logout');
    say(t('انتهت الجلسة. بقيت القوائم والملفات المحلية على الجهاز.'));
  };
  $('catalog').onchange = () => $('found').replaceChildren();
  $('catalog').onsubmit = (e) => {
    e.preventDefault();
    $('found').replaceChildren();
    const query = { kind: $('kind').value, date: $('date').value };
    submit(e.target, 'catalog', query, ({ items }) => {
      if (query.kind !== $('kind').value || query.date !== $('date').value) return;
      lastQuery = query;
      if (!items.length) return problem(t('لا توجد قوائم متاحة لهذا التاريخ ضمن صلاحياتك.'));
      $('found').innerHTML =
        '<form id="importForm" class="form"><label>' + t('القائمة') + '<select id="pick">' +
        items.map((i) => option(i.id, i.time + ' · ' + i.title, false)).join('') +
        '</select></label>' +
        '<small>' + t('ينشئ الاستيراد قائمة مستقلة. اختر «تجهيز الناقص» لتنزيل الوسائط المتاحة محليًا.') + '</small><button class="primary">' + t('استيراد قائمة جديدة') + '</button></form>';
      $('importForm').onsubmit = (event) => {
        event.preventDefault();
        const { id, version } = items.find((i) => i.id === $('pick').value);
        const chosen = { ...query, id, version };
        submit(event.target, 'rundown', chosen, (data) => {
          const list = importedList(data, chosen);
          state.lists.push(list);
          showView('list');
          switchList(list.id);
          modal.close();
          say(t('استُوردت ') + list.rows.length + t(' مادة. جهّز ملفات القائمة أو اربط ملفات محلية.'));
        });
      };
    });
  };
}
$('server').onclick = $('emptyMadar').onclick = connection;
modal.addEventListener('close', () => {
  if (!modal.open) $('content').replaceChildren();
});

function draft() {
  $('draft').hidden = view !== 'mix' || (!state.overlay.title && !state.overlay.subtitle);
  $('draftTitle').textContent = state.overlay.title;
  $('draftSub').textContent = state.overlay.subtitle;
  $('direct').disabled = !playable(selectedRow()) || !matchesSearch(selectedRow());
}
$('sources').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  choose(b.dataset.id);
  draft();
};
$('direct').onclick = () => armRow(selected, true);
$('bedList').onchange = () => {
  state.bedSrc = $('bedList').value;
  persist();
};
$('playBed').onclick = () =>
  $('bedList').value ? command({ type: 'bed', src: $('bedList').value }) : say(t('أضف ملفًا صوتيًا واختره من القائمة.'));
$('stopBed').onclick = () => command({ type: 'bed', src: '' });
function levels() {
  $('mainValue').textContent = $('master').value + '%';
  $('bedValue').textContent = $('bed').value + '%';
}
$('master').oninput = $('bed').oninput = () => {
  levels();
  command({ type: 'mix', mainGain: $('master').value / 100, bedGain: $('bed').value / 100 });
};
$('headline').value = state.overlay.title;
$('subtitle').value = state.overlay.subtitle;
$('headline').oninput =
  $('subtitle').oninput =
  $('logo').onchange =
    () => {
      state.overlay = { title: $('headline').value, subtitle: $('subtitle').value, logo: $('logo').value };
      draft();
      persist();
    };
$('overlay').onclick = () => {
  if (!$('headline').value.trim() && !$('subtitle').value.trim() && !$('logo').value)
    return say(t('أضف نصًا أو شعارًا أولًا.'));
  command({ type: 'overlay', ...state.overlay, logo: $('logo').value, visible: true });
};
$('clearOverlay').onclick = () => command({ type: 'overlay', title: '', subtitle: '', logo: '', visible: false });
$('cgLink').onclick = async () => {
  if(stage.graphicsLinked)return api.graphics(null);
  if(await api.training())return say(t('الربط متاح في وضع التشغيل العادي فقط.'));
  dialog(t('كنترول الجرافيك على هذا الجهاز'),
    '<form class="form" id="cgForm"><label>' + t('عنوان الخرج الشفاف') + '<input id="cgAddress" type="password" dir="ltr" required autocomplete="off" placeholder="http://127.0.0.1:…"></label>'+
    '<p>' + t('انسخ رابط المتصفح المحلي من كنترول الجرافيك. سيظهر ما يعرضه الكنترول فوق صورة البرنامج فور الربط. يُفصل عند إيقاف الكل.') + '</p>'+
    '<button class="primary">' + t('ربط بالبرنامج') + '</button></form>');
  $('cgForm').onsubmit = async e => {
    e.preventDefault();
    const form=e.target,button=form.querySelector('button');
    if(button.disabled)return;
    button.disabled=true;
    const cancel=()=>{ void api.graphics(null); };
    modal.addEventListener('close',cancel,{once:true});
    const pending=api.graphics($('cgAddress').value.trim());
    $('cgAddress').value='';
    const ok=await pending.catch(()=>false);
    modal.removeEventListener('close',cancel);
    if(!form.isConnected||!modal.open)return;
    if(ok){modal.close();say(t('ارتبطت طبقة الكنترول المحلي.'));}
    else {button.disabled=false;problem(t('تعذّر قراءة الخرج. شغّل الخرج الشفاف وانسخ رابط الجلسة الحالية.'));}
  };
};
const outcomes = {
  get sent() {return t('أُرسل إلى المحرك');},
  get busy() {return t('تخطي لحماية البرنامج');},
  get late() {return t('فات الموعد');},
  get rejected() {return t('تعذّر الإرسال');},
  get offline() {return t('المحرك غير متصل');},
};
$('zone').textContent = Intl.DateTimeFormat().resolvedOptions().timeZone;
const eventModes = {
  get playlist() { return t('القائمة حسب نهاية كل صف'); },
  get single() { return t('مادة واحدة'); },
  get range() { return t('مجموعة متتالية'); },
};
function planIssue(reason) {
  if (reason === 'gap') return t('توجد فجوة في القائمة. جهّز المواد أولًا.');
  if (reason === 'range') return t('اختر مادة أخيرة بعد مادة البداية.');
  if (reason === 'limit') return t('اختر 500 مادة على الأكثر لكل موعد.');
  if (reason === 'cue') return t('التجهيز اليدوي لا يعمل في الجدولة التلقائية. اختر مادة واحدة أو مجموعة.');
  return t('تغيّر ترتيب المواد أو الملف أو القص. احذف الموعد وأعد تحديده.');
}
function planSummary(selection, scope) {
  if (selection.error) return planIssue(selection.error);
  const { rows, start } = selection;
  const label = index => (start + index + 1) + ' · ' + titleOf(rows[index]);
  if (!scope || scope === 'playlist') return label(0);
  const seconds = rows.reduce((sum, r) => sum + length(r), 0);
  const range = scope === 'range' ? ' ' + t('حتى') + ' ' + label(rows.length - 1) + ' · ' +
    t('المواد ') + rows.length : '';
  return label(0) + range + ' · ' + duration(seconds, true) + ' · ' + t('تثبيت آخر لقطة');
}
let requestingPlan = false;
function renderPlan() {
  const now = Date.now();
  let issue = '';
  $('armed').textContent = plan.armed && !requestingPlan ? ' ●' : '';
  $('arm').textContent = requestingPlan ? t('جارٍ التحقق…') : plan.armed ? t('إيقاف الجدولة') : t('تفعيل الجدولة');
  $('planHint').textContent = t('فعّل الجدولة لكل جلسة. تتوقف المادة أو المجموعة عند آخر لقطة، وتتبع القائمة إعداد نهاية كل صف.');
  $('addEvent').disabled = requestingPlan || plan.armed || !!job || importing || !active().rows.some(playable);
  $('events').innerHTML = state.events.map(e => {
    const list = state.lists.find(l => l.id === e.listId);
    const result = plan.recent.find(v => v.id === e.id);
    const selection = scheduledItems(list, e);
    const expired = e.at <= now;
    const invalid = !expired && !result && !!selection.error;
    const text = result ? outcomes[result.result] : expired ? t('موعد سابق') : invalid ? t('غير جاهز') :
      requestingPlan ? t('جارٍ التحقق…') : plan.armed ? t('مُفعّل') : t('غير مفعّل');
    const summary = selection.error && !invalid ? result?.title || '—' : planSummary(selection, e.scope);
    if (invalid) issue ||= summary;
    const name = list?.defaultName ? t('قائمة التشغيل ') + '1' : list?.title;
    const label = eventModes[e.scope || 'playlist'];
    return '<div class="line"><span dir="ltr" class="digits">' + dt(e.at) + '</span>' +
      '<div class="eventLabel"><b>' + esc(name) + ' · ' + esc(label) + '</b>' +
      '<span class="' + (invalid ? 'planIssue' : '') + '">' + esc(summary) + '</span></div>' +
      '<small class="' + (e.policy === 'cut' ? 'planIssue' : '') + '">' +
      (e.policy === 'cut' ? t('قطع في الموعد') : t('حماية الجاري')) + '</small><b>' + text + '</b>' +
      '<button data-remove="' + esc(e.id) + '" title="' + t('إزالة الموعد') + '" aria-label="' + t('إزالة الموعد') + '" ' +
      (plan.armed || requestingPlan ? 'disabled' : '') + '>' + icon('Trash2') + '</button></div>';
  }).join('') || '<p>' + t('اختر مادة واحدة أو مجموعة متتالية أو ابدأ القائمة من صف محدد.') + '</p>';
  $('arm').disabled = requestingPlan || (!plan.armed && (!!issue || !state.events.some(e => e.at > now) || !!job || importing));
  $('arm').title = plan.armed ? '' : issue;
}
$('addEvent').onclick = () => {
  const list = active();
  const choices = list.rows.map((r, i) => playable(r) ? option(r.id, (i + 1) + ' · ' + r.title, selected === r.id) : '').join('');
  dialog(
    t('موعد تشغيل جديد'),
    '<form id="eventForm" class="form"><label>' + t('نطاق التشغيل') + '<select id="scope">' +
      Object.entries(eventModes).map(([id, label]) => option(id, label, id === 'playlist')).join('') +
      '</select></label><div class="line"><label>' + t('بدء التشغيل من') + '<select id="first" required>' + choices +
      '</select></label><label id="lastLabel" hidden>' + t('حتى المادة') + '<select id="last"></select></label></div>' +
      '<div role="status" id="planSummary"></div>' +
      '<label>' + t('توقيت الجهاز · ') + esc($('zone').textContent) +
      '<input id="when" type="datetime-local" step="1" dir="ltr" value="' +
      localDate(Date.now() + 60000).slice(0, 19) + '" required></label>' +
      '<label>' + t('عند وجود مادة قيد التشغيل') + '<select id="policy">' +
      option('protect', t('تخطّي الموعد وحماية المادة الجارية'), true) +
      option('cut', t('قطع المادة الجارية وبدء الجديدة'), false) + '</select></label>' +
      '<button class="primary">' + t('إضافة الموعد') + '</button></form>',
  );
  const id = crypto.randomUUID();
  const selection = () => ({ id, ...scheduleSelection(list, $('scope').value, $('first').value, $('last').value) });
  function previewSelection() {
    problem('');
    const event = selection();
    const result = scheduledItems(list, event);
    $('planSummary').textContent = planSummary(result, event.scope);
    $('planSummary').classList.toggle('planIssue', !!result.error);
    $('eventForm').querySelector('button.primary').disabled = !!result.error;
  }
  function ends() {
    const range = $('scope').value === 'range';
    $('lastLabel').hidden = !range;
    if (range) {
      const start = list.rows.findIndex(r => r.id === $('first').value);
      const previous = $('last').value;
      $('last').innerHTML = list.rows.slice(start + 1, start + 500).map((r, i) =>
        playable(r) ? option(r.id, (start + i + 2) + ' · ' + r.title, previous === r.id) : '').join('');
    }
    previewSelection();
  }
  $('first').onchange = $('scope').onchange = ends;
  $('last').onchange = previewSelection;
  ends();
  $('eventForm').onsubmit = (e) => {
    e.preventDefault();
    if (requestingPlan || plan.armed || job || importing || active() !== list) return;
    const at = Date.parse($('when').value);
    if (!Number.isFinite(at) || at <= Date.now() || at > Date.now() + 366 * 86400000)
      return problem(t('حدّد موعدًا قادمًا خلال عام.'));
    if (state.events.some(ev => Math.abs(ev.at - at) < 1000)) return problem(t('يوجد موعد آخر في الثانية نفسها.'));
    const event = selection();
    const result = scheduledItems(list, event);
    if (result.error) return problem(planIssue(result.error));
    state.events.push({ ...event, at, policy: $('policy').value });
    state.events.sort((a, b) => a.at - b.at);
    modal.close();
    persist();
    renderPlan();
  };
};
$('events').onclick = (e) => {
  const id = e.target.closest('button')?.dataset.remove;
  if (!plan.armed && !requestingPlan && id) {
    state.events = state.events.filter(v => v.id !== id);
    persist();
    renderPlan();
  }
};
$('arm').onclick = async () => {
  if (requestingPlan) return;
  const prior = plan;
  let pending;
  try {
    if (plan.armed) {
      requestingPlan = true;
      $('arm').disabled = true;
      await api.schedule({ armed: false });
      return;
    }
    if (job || importing) return;
    const events = [];
    const now = Date.now();
    for (const e of state.events) {
      if (e.at <= now) continue;
      const selection = scheduledItems(state.lists.find(l => l.id === e.listId), e);
      if (selection.error) return say(planIssue(selection.error));
      events.push({ id: e.id, listId: e.listId, at: e.at, policy: e.policy,
        title: titleOf(selection.rows[0]).slice(0, 256), rows: selection.rows });
    }
    if (!events.length) return renderPlan();
    // Lock the selected playlists immediately, including the IPC round trip.
    requestingPlan = true;
    pending = { ...plan, armed: true, events };
    plan = pending;
    render();
    // load waits for queued saves and checks the opaque file handles against
    // the actual local files. Never replace the operator's editable state.
    const saved = await api.load();
    if (plan !== pending) return; // Stop or a session change cancelled arming.
    const available = new Set();
    for (const list of saved?.lists || []) {
      for (const r of list.rows) if (r.src && !r.missing) available.add(r.src);
    }
    if (events.some(event => event.rows.some(r => !available.has(r.src)))) {
      plan = prior;
      return say(t('تعذّر العثور على ملف مجدول. راجع الربط والحفظ المحلي ثم أعد التفعيل.'));
    }
    const next = await api.schedule({ armed: true, events });
    if (plan === pending) plan = next;
  } catch {
    if (plan === pending) plan = prior;
    say(t('تعذر تفعيل الجدول. راجع المواعيد والملفات والحد الأقصى 100 موعد و500 مادة لكل موعد.'));
  } finally {
    requestingPlan = false;
    render();
  }
};
api.onSchedule((s) => {
  const prev = plan;
  plan = s;
  for (const event of s.recent.slice().reverse())
    if (!prev.recent.some((e) => e.id === event.id)) {
      const message = event.title + ' · ' + outcomes[event.result];
      say(message);
      log(message);
    }
  renderPlan();
  render();
});

const routeNames = { get test() {return t('اختبار محلي');}, get ndiTest(){return t('NDI · اختبار');}, ndi: 'NDI', srt: 'SRT', decklink: 'DeckLink SDI' };
function wire(s) {
  const before = output.state;
  output = s;
  const running = ['starting', 'sending'].includes(s.state);
  const ndi = running && (s.mode === 'ndi' || s.mode === 'ndiTest');
  const verify = t('افحص الصورة والصوت في المستقبل قبل النقل. العدّاد للمرسل فقط.');
  $('routes').title = ndi ? verify : t('توجيه خرج البرنامج');
  if (ndi && s.state === 'sending' && before !== 'sending') say(verify);
  $('wire').textContent = running
    ? routeNames[s.mode] + (s.state === 'starting' ? ' …' : ndi && s.frames < 150 ? t(' · افحص الاستقبال') : ' · ' + s.frames)
    : t('خرج محلي');
  $('routes').classList.toggle('hot', running && s.mode !== 'test');
  if ($('routeStatus')) {
    $('routeStatus').textContent = running
      ? routeNames[s.mode] + (s.state === 'starting' ? t(' · انتظار الصورة') : ' · ' + s.frames + t(' إطارًا في المرسل')) +
        (ndi ? ' — ' + verify : '')
      : t(s.message) || t('لا يوجد إرسال');
    $('routeForm').hidden = running;
    $('endRoute').hidden = !running;
  }
  if (s.message) say(t(s.message));
  if (s.state !== before && s.state !== 'starting')
    log(s.message || (running ? t('بدأ المرسل · ') + routeNames[s.mode] : t('توقّف المرسل')));
}
$('routes').onclick = async () => {
  dialog(
    t('توجيه خرج البرنامج'),
    '<p>1920 × 1080 · 25p · Stereo 48 kHz</p><div id="routeStatus"></div>' +
      btn('endRoute', 'CircleStop', t('إيقاف المرسل')) +
      '<form class="form" id="routeForm"><p>' + t('جارٍ فحص المتطلبات…') + '</p></form>',
  );
  const form = $('routeForm');
  $('endRoute').onclick = () => api.transport({ action: 'stop' });
  wire(output);
  const caps = await api.transport({ action: 'inspect' });
  if (!form.isConnected) return;
  if (!caps.ffmpeg) {
    form.textContent = t('لم نجد FFmpeg. افتح «المتطلبات» للتحقق من التثبيت.');
    return;
  }
  form.innerHTML =
    '<label>' + t('المخرج') + '<select id="dest">' +
    Object.entries(routeNames)
      .map(([id, n]) => {
        const available = id === 'test' || (id === 'decklink' ? caps.devices.length : caps[id==='ndiTest'?'ndi':id]);
        return (
          '<option value="' +
          id +
          '" ' +
          (available ? '' : 'disabled') +
          '>' +
          n +
          (available ? '' : t(' · غير متاح')) +
          '</option>'
        );
      })
      .join('') +
    '</select></label>' +
    '<div class="line" id="caller" hidden><label>IPv4<input id="host" dir="ltr" placeholder="' + t('عنوان المستقبل') + '"></label><label>' + t('المنفذ') + '<input id="port" type="number" dir="ltr" value="9000" min="1" max="65535"></label></div>' +
    '<select id="device" hidden aria-label="' + t('بطاقة الإخراج') + '">' +
    caps.devices.map((d) => option(d, d, false)).join('') +
    '</select><p id="info"></p><button id="send" class="primary">' + t('بدء الاختبار') + '</button>';
  $('dest').onchange = () => {
    const d = $('dest').value;
    $('caller').hidden = d !== 'srt';
    $('device').hidden = d !== 'decklink';
    $('info').textContent = {
      test: t('فك الصورة والصوت محليًا دون إرسال أو حفظ ملف.'),
      srt: t('SRT Caller غير مشفّر. استخدمه داخل شبكة موثوقة فقط.'),
      ndi: t('سيظهر المصدر على شبكة الاستوديو.'),
      ndiTest: t('مصدر مستقل باسم Madar TEST 105 في مجموعة MadarTEST105. يظهر على الشبكة ويتوقف تلقائيًا خلال أربع دقائق.'),
      decklink: t('تأكّد من تخصيص البطاقة وإعداد نمط 1080p25.'),
    }[d];
    $('send').textContent = d === 'test' ? t('بدء الاختبار المحلي') : t('بدء الإرسال عبر ') + routeNames[d];
  };
  $('dest').onchange();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const b = $('send');
    if (b.disabled) return;
    b.disabled = true;
    try {
      wire(
        await api.transport({
          action: 'start',
          mode: $('dest').value,
          host: $('host').value.trim(),
          port: Number($('port').value),
          device: $('device').value,
          confirm: true,
        }),
      );
    } catch {
      problem(t('راجع عنوان المستقبل والمنفذ والمخرج المطلوب.'));
    } finally {
      b.disabled = false;
    }
  };
};
function paintStudio() {
  const { state, mode, directory } = studio;
  const [label, detail] = studioStates[state];
  const button = $('studioSync');
  button.disabled = !canSync;
  button.hidden = !canSync && !training;
  button.dataset.state = state;
  button.title = training ? t('المزامنة غير متاحة في وضع التدريب.') : t('مزامنة الاستوديو') + ' — ' + t(detail);
  $('studioLabel').textContent = t(label);
  if (!modal.open || !$('studioStatus')) return;
  $('studioStatus').textContent = (studioModes[mode] ? t(studioModes[mode]) + ' — ' : '') + t(detail);
  $('studioStatus').dataset.state = state;
  $('studioDirectory').textContent = mode === 'network' ? directory || '' : '';
  $('studioLocal').setAttribute('aria-pressed', String(mode === 'local'));
  $('studioNetwork').setAttribute('aria-pressed', String(mode === 'network'));
  $('studioLocal').disabled = studioPending || mode === 'local';
  $('studioNetwork').disabled = studioPending;
  $('studioOff').disabled = studioPending || (mode === 'off' && state !== 'failed');
  $('studioRetry').disabled = studioPending || mode === 'off' || !['failed','busy'].includes(state);
}
function receiveStudio(next) {
  if (next?.state === 'cancelled') {
    if (modal.open && $('studioStatus')) problem(t('أُلغي اختيار المجلد. لم تتغير الإعدادات.'));
    return;
  }
  if (!Object.hasOwn(studioStates, next?.state) || !['off','local','network'].includes(next.mode)) return;
  studio = next;
  studioRevision++;
  paintStudio();
}
async function setStudio(input) {
  if (!canSync || studioPending) return;
  const before = studioRevision;
  studioPending = true;
  if (modal.open && $('studioStatus')) problem('');
  paintStudio();
  try {
    const next = await api.studioSync(input);
    // A newer push may have arrived while the directory picker was open.
    if (before === studioRevision || next?.state === 'cancelled') receiveStudio(next);
  } catch {
    if (before === studioRevision) receiveStudio({ ...studio, state: 'failed' });
  } finally {
    studioPending = false;
    paintStudio();
  }
}
if (canSync) {
  api.onStudioSync?.(receiveStudio);
  void setStudio();
  $('studioSync').onclick = () => {
    dialog(t('مزامنة الاستوديو'), `<div class="form">
      <div class="studioSummary"><strong id="studioStatus" role="status"></strong><bdi id="studioDirectory" dir="ltr"></bdi></div>
      <p class="studioHelp">${t('اجعل المشغّل مرسلًا ليتمكّن التلقين والجرافيك من متابعة القصة نفسها عند تفعيل المتابعة فيهما.')}</p>
      <div class="studioActions">${btn('studioLocal','Monitor',t(studioModes.local))}${btn('studioNetwork','Network',t(studioModes.network))}</div>
      <p class="studioHelp">${t('للعمل عبر الشبكة، اختر مجلدًا مشتركًا في Windows واستخدم المجلد نفسه على كل أجهزة الاستوديو.')}</p>
      <div class="studioActions">${btn('studioOff','Unplug',t('إيقاف المزامنة'))}${btn('studioRetry','RefreshCw',t('إعادة المحاولة'))}</div>
    </div>`);
    paintStudio();
    $('studioLocal').onclick = () => setStudio({ mode: 'local' });
    $('studioNetwork').onclick = () => setStudio({ mode: 'network' });
    $('studioOff').onclick = () => setStudio({ mode: 'off' });
    $('studioRetry').onclick = () => setStudio({ action: 'retry' });
  };
}
$('settings').onclick = async () => {
  if (!(await api.setup())) say(t('شغّل MadarSetup.exe من مجلد التطبيق وافحص المتطلبات.'));
};
$('logBtn').onclick = () =>
  dialog(
    t('آخر عمليات التشغيل'),
    state.log
      .map((e) => '<div class="entry"><bdi class="digits">' + dt(e.time) + '</bdi> · ' + esc(e.text) + '</div>')
      .join('') || t('لم يبدأ التشغيل بعد.'),
  );
$('shortcuts').onclick = () =>
  dialog(
    t('اختصارات لوحة المفاتيح'),
    '<p>' + t('↑ و ↓ لاختيار مادة · Enter لتجهيزها') + '</p><p>' + t('F9 لنقل المادة المجهّزة إلى البرنامج · مسافة لإيقاف مؤقت أو استئناف') + '</p><p>' + t('Ctrl + O لإضافة ملفات · Ctrl + F للبحث · Ctrl + Shift + X لإيقاف الكل وإلغاء الجدولة') + '</p>',
  );
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.code === 'KeyS') {
    // Never allow Chromium's Save Page dialog to export the operator workspace.
    e.preventDefault();
    return;
  }
  if (e.repeat || modal.open || e.altKey || e.metaKey || e.target.closest('input,textarea,select,[contenteditable]'))
    return;
  if (e.ctrlKey) {
    if (e.code === 'KeyF' && view !== 'plan') $('query').focus();
    else if (e.code === 'KeyO') $('open').click();
    else if (e.shiftKey && e.code === 'KeyX') $('stop').click();
    else return;
  } else if (e.code === 'F9') $('take').click();
  else if (e.target.closest('button')) return;
  else if (e.code === 'Space') $('pause').click();
  else if (view === 'list' && e.key === 'Enter') $('cue').click();
  else if (view === 'list' && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
    const ids = [...rows.children].map((el) => el.dataset.id);
    const idx = ids.indexOf(selected);
    choose(ids[Math.max(0, Math.min(ids.length - 1, idx + (e.key === 'ArrowUp' ? -1 : 1)))], true);
  } else return;
  e.preventDefault();
});
const clock = () => {
  const now = Date.now();
  const hint = playTiming({ state, stage, selected, plan:requestingPlan ? null : plan, now });
  const [label, help] = {
    start:[t('بدء ≈'),t('بدء المادة المحددة تقديريًا')],
    finish:[t('نهاية ≈'),t('نهاية المادة الجارية تقديريًا')],
    scheduled:[t('موعد'),t('موعد المادة المحددة في الجدول المفعّل')],
    protect:[t('مشروط'),t('يُتخطّى الموعد إذا كان المشغل مشغولًا')],
    cut:[t('موعد قطع'),t('موعد قطع مجدول قبل نهاية المسار')],
    manual:[t('يدوي')], loop:[t('تكرار')], paused:[t('توقّف مؤقت')],
  }[hint.mode];
  const time = hint.at ? clockTime(hint.at,now) : '—';
  const detail = [help || label, hint.id && row(hint.id)?.title, time].filter(Boolean).join(' · ');
  $('clock').textContent = clockTime(now,now);
  $('clock').title = t('ساعة الجهاز') + ' · ' + $('zone').textContent;
  $('timing').dataset.mode = hint.mode;
  $('timingMode').textContent = label;
  $('timingAt').textContent = time;
  $('timing').title = detail;
};
setInterval(clock, 500);
clock();
levels();
choose(active().rows[0]?.id);
applyLayout(resolveLayout(layouts));
api.onTransport(wire);
api.onReport((s) => {
  if (pendingCue) {
    const fresh = s.cueToken && s.cueToken !== pendingCue.previous;
    const requested = !s.cueAuto && s.cueId === pendingCue.id;
    // A scheduled transition can supersede a manual CUE. A repeated snapshot
    // of the old schedule must still leave both buttons locked.
    const superseded = s.currentId !== pendingCue.current || s.scheduledTail;
    if (!s.cueId || s.cueState === 'error' || (fresh && (requested || superseded))) {
      pendingCue = null;
      renderItemTools();
    }
  }
  if (s.mix && !stage.mix) {
    $('master').value = s.mix.mainGain * 100;
    $('bed').value = s.mix.bedGain * 100;
    levels();
  }
  report(s);
});
api.onOutput((m) => {
  mode = m;
  $('show').querySelector('span').textContent = m === 'hide' ? t('شاشة الخرج') : t('إخفاء الخرج');
});

$('language').onclick = async () => {
  const toggle = $('language');
  toggle.disabled = true;
  try {
    const next = language === 'ar' ? 'en' : 'ar';
    if (await api.language(next) !== next) throw Error();
    language = setLanguage(next);
    updateLanguage();
    // Do not reload the controller or re-cue media while switching languages.
    if (!selectedRow()) $('previewTitle').textContent = t('اختر مادة');
    const selectedItem=selectedRow();
    if (!$('previewBlank').hidden) $('previewBlank').textContent = !selectedItem ? t('اختر مادة للمعاينة') :
      t(selectedItem.error) || (!playable(selectedItem) ? t('اربط ملفًا صالحًا للمعاينة') : t('معاينة صوتية صامتة'));
    $('show').querySelector('span').textContent = mode === 'hide' ? t('شاشة الخرج') : t('إخفاء الخرج');
    if(!training) $('cgLink').querySelector('span').textContent=stage.graphicsLinked?t('فصل الكنترول'):t('ربط الكنترول');
    render();
    report(stage);
    wire(output);
    if (!job && !output.message && !training) say(t(stage.message) || t('تم تغيير لغة الواجهة.'));
  } catch { say(t('تعذّر حفظ لغة الواجهة.')); }
  finally { toggle.disabled = false; }
};

function applyLayout(layout) {
  const root = document.documentElement;
  root.style.setProperty('--monitor-height', layout.height + 'vh');
  root.dataset.pgm = layout.position;
  root.dataset.density = layout.density;
  showView(layout.home);
}
$('layouts').onclick = () => {
  if (layouts.readOnly) {
    dialog(t('تخطيطات الواجهة'), '<p role="alert" id="layoutReadError">' +
      t('تعذّر فتح التخطيطات المحفوظة. نستخدم تخطيط المصنع مؤقتًا. تحقّق من ملف التخطيطات ثم أعد فتح البرنامج.') + '</p>');
    return;
  }
  dialog(t('تخطيطات الواجهة'),
    '<form class="form" id="layoutForm"><label>' + t('التخطيطات المحفوظة') + '<select id="preset"></select></label>' +
    '<label>' + t('اسم التخطيط') + '<input id="layoutName" dir="auto" maxlength="48"></label>' +
    '<label>' + t('ترتيب الشاشتين') + '<select id="pgmSide">' +
    option('left',t('المعاينة يمينًا · على الهواء يسارًا')) +
    option('right',t('المعاينة يسارًا · على الهواء يمينًا')) + '</select></label>' +
    '<div class="line"><label>' +
    t('ارتفاع الصفوف') + '<select id="rowSize">' + option('normal',t('عادي')) + option('compact',t('مضغوط')) +
    option('large',t('واسع')) + '</select></label><label>' + t('مساحة البدء') + '<select id="homeView">' +
    option('list',t('التشغيل')) + option('mix',t('المازج')) + option('plan',t('الجدولة')) + '</select></label></div>' +
    '<label>' + t('مساحة الشاشتين') + ' <output id="sizeText"></output><input type="range" id="screenHeight" min="30" max="55" dir="ltr"></label>' +
    '<label class="presetDefault"><input type="checkbox" id="makeDefault">' + t('اجعله الافتراضي عند الفتح') + '</label>' +
    '<div class="line">' + btn('factory','RefreshCw',t('تخطيط المصنع')) + btn('eraseLayout','Trash2',t('حذف التخطيط')) +
    '<span class="spacer"></span><button class="primary" id="useLayout"></button></div></form>');
  const form=$('layoutForm'), preset=$('preset'), name=$('layoutName'), height=$('screenHeight');
  function label(id, title) { return id === layouts.preferred ? '★ ' + title : title; }
  preset.innerHTML = option('factory',label('factory', t('تخطيط المصنع')), activeLayout === 'factory') +
    layouts.custom.map(item=>option(item.name,label(item.name,item.name),activeLayout===item.name)).join('');
  const update = () => {
    const original = resolveLayout(layouts,preset.value);
    const changing = ['height','position','density','home'].some(key=>fields()[key]!==original[key]);
    $('sizeText').textContent = height.value + '%';
    $('useLayout').textContent = name.value.trim() !== (original.name || '') ? t('حفظ وتطبيق')
      : changing ? t('حفظ التغييرات') : t('تطبيق');
  };
  function fields() {
    return {height:Number(height.value),position:$('pgmSide').value,density:$('rowSize').value,home:$('homeView').value};
  }
  function load() {
    const item=resolveLayout(layouts,preset.value);
    name.value=item.name||'';
    height.value=item.height;
    $('pgmSide').value=item.position;
    $('rowSize').value=item.density;
    $('homeView').value=item.home;
    $('makeDefault').checked=preset.value===layouts.preferred;
    $('eraseLayout').hidden=item===factory;
    problem('');
    update();
  }
  async function save(next,id) {
    const controls=[...form.elements].filter(el=>el.tagName!=='OUTPUT');
    if (form.dataset.pending) return;
    form.dataset.pending='1';
    controls.forEach(el=>el.disabled=true);
    const ok=await api.layouts(next).catch(()=>false);
    controls.forEach(el=>el.disabled=false);
    delete form.dataset.pending;
    if (ok) layouts=next;
    if (!modal.open || !form.isConnected) return;
    if (!ok) return problem(t('تعذّر حفظ التخطيط على الجهاز.'));
    activeLayout=id;
    modal.close();
    applyLayout(resolveLayout(layouts,id));
    say(t('تم تطبيق التخطيط.'));
  }
  preset.onchange=load;
  form.oninput=update;
  $('factory').onclick=()=>{preset.value='factory';load();};
  $('eraseLayout').onclick=()=>{
    if (preset.value==='factory') return;
    const next = {preferred:layouts.preferred===preset.value?'factory':layouts.preferred,
      custom:layouts.custom.filter(x=>x.name!==preset.value)};
    save(next, activeLayout===preset.value?'factory':activeLayout);
  };
  form.onsubmit=e=>{
    e.preventDefault();
    const next=structuredClone(layouts);
    const item=fields(), title=name.value.trim();
    const builtIn=!title && Object.keys(factory).every(k=>factory[k]===item[k]);
    if(!builtIn && !title) return problem(t('أدخل اسمًا لحفظ التخطيط المخصّص.'));
    const id=builtIn?'factory':title;
    if (!builtIn) {
      const entry=next.custom.find(p=>p.name===title);
      if (entry && preset.value!==title) return problem(t('اختر التخطيط الموجود لتعديله أو غيّر الاسم.'));
      if(entry) Object.assign(entry,item);
      else next.custom.push({name:title,...item});
    }
    if($('makeDefault').checked)next.preferred=id;
    else if(next.preferred===id)next.preferred='factory';
    if(!validateLayouts(next))return problem(t('اختر اسمًا مميزًا. الحد الأقصى ٢٤ تخطيطًا.'));
    save(next,id);
  };
  load();
};

function updateStorage(info) {
  backupAlert = info.readError ? t('تعذّر فتح قوائم التشغيل المحفوظة.')
    : info.warning ? t('تعذّر تحديث نقاط الاستعادة.')
    : info.invalid ? t('تعذّر فتح إعداد المجلد. اختره مجددًا.')
    : info.fallback ? t('تعذّرت النسخة الإضافية. استمر الحفظ المحلي.') : '';
  $('playlistBackups').title = backupAlert || t('الحفظ التلقائي والاستعادة');
  saveLabel(info.readError ? 'تعذّر الحفظ المحلي' : saving);
  const panel = $('backupPanel');
  if (!modal.open || !panel) return;
  $('backupWarning').textContent = backupAlert;
  $('backupLocation').textContent = info.folder
    ? t('المجلد الإضافي') + ' · ' + info.folder + (info.copying ? ' · ' + t('جارٍ النسخ…') : '')
    : t('مجلد التطبيق الافتراضي فقط');
  $('backupReset').hidden = !info.folder && !info.invalid;
  $('saveNow').disabled = !!info.readError;
  const entries = info.backups.map(entry =>
    '<button data-recover="' + esc(entry.id) + '">' + icon('RotateCcw') + t('استعادة') +
    '<bdi dir="ltr">' + esc(dt(entry.at)) + '</bdi></button>');
  if (info.folder && !info.copying) entries.push('<button data-recover="external">' + icon('FolderOpen') +
    t('استعادة النسخة من المجلد الإضافي') + '</button>');
  $('restoreList').innerHTML = entries.join('') || t('تظهر نقطة الاستعادة الأولى بعد الحفظ.');
}
if (api.playlistStorage) {
  api.onPlaylistState?.(updateStorage);
  api.playlistStorage('status').then(updateStorage).catch(() => saveLabel('تعذّر الحفظ المحلي'));
  $('playlistBackups').onclick = async () => {
    const blocked = () => stage.state !== 'idle' || job || importing || requestingPlan || plan.armed ||
      stage.currentId || stage.cueId || stage.taking || stage.graphicsLinked || stage.mix?.bedSrc ||
      stage.mix?.overlay?.visible || !['off','error'].includes(output.state);
    const busy = t('أوقف التشغيل والتجهيز والجدولة والمخارج وافصل الجرافيك قبل الاستعادة.');
    if (blocked() || modal.open) return say(busy);
    dialog(t('الحفظ التلقائي والاستعادة'), '<div id="backupPanel">' +
      '<p>' + t('تُحفظ القوائم بعد التعديل على هذا الجهاز. تشمل النسخ روابط الوسائط دون الملفات نفسها.') + '</p>' +
      '<div class="studioSummary"><strong id="backupLocation"></strong><div class="line">' +
      btn('backupPick','FolderOpen',t('اختيار مجلد إضافي')) +
      btn('backupReset','RotateCcw',t('العودة للافتراضي')) +
      '<button id="saveNow" class="primary" disabled>' + t('حفظ الآن') + '</button></div>' +
      '<p class="studioHelp">' + t('تُشفّر النسخة الإضافية لحساب ويندوز الحالي. تغيير المجلد لا يحذف النسخ السابقة.') +
      '</p><p role="status" id="backupWarning"></p></div>' +
      '<strong>' + t('آخر خمس نقاط استعادة') + '</strong><div id="restoreList"></div></div>');
    const panel = $('backupPanel');
    async function request(action,id) {
      if (panel.inert) return;
      if (blocked()) return problem(busy);
      panel.inert = true;
      problem('');
      try {
        if (action === 'save' && !(await persist())) throw Error('save');
        const info = await api.playlistStorage(action === 'save' ? 'status' : action,id);
        if (!modal.open || !panel.isConnected || info?.restarting) return;
        if (!info) throw Error('storage');
        if (info.busy) return problem(busy);
        updateStorage(info);
      } catch {
        if (modal.open && panel.isConnected) problem(t('لم تكتمل العملية. تحقق من المجلد أو اختر نسخة سليمة لحسابك.'));
      } finally { panel.inert = false; }
    }
    $('saveNow').onclick = () => request('save');
    $('backupPick').onclick = () => request('pick');
    $('backupReset').onclick = () => request('default');
    $('restoreList').onclick = e => {
      const id = e.target.closest('button')?.dataset.recover;
      if (id) request('recover',id);
    };
    await request('status');
  };
} else $('playlistBackups').disabled = true;
// updateLanguage() also renders the status during startup. Defer the ready
// indication until the async library load and all operator handlers are wired.
saveLabel('قائمة محلية');
document.documentElement.dataset.ready = 'true';
