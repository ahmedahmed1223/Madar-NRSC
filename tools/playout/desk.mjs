import { icons } from './icons.mjs';
import { parseRundown } from './rundown.mjs';
import {
  freshState,
  freshList,
  findRow,
  playable,
  block,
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
const action = (name, n, label) =>
  '<button data-act="' + name + '" aria-label="' + label + '" title="' + label + '">' + icon(n) + '</button>';
const kinds = { audio: 'Music2', video: 'FileVideo', image: 'Image' };
const endNames = { hold: 'تثبيت', next: 'التالي آليًا', loop: 'تكرار' };
const modes = {
  idle: 'متوقف',
  held: 'تثبيت آخر لقطة',
  playing: 'قيد التشغيل',
  paused: 'متوقف مؤقتًا',
  error: 'تعذّر التشغيل',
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
let state = (await api.load()) || freshState();
if (await api.training()) {
  document.title = 'مدار • تدريب محلي دون إرسال';
  $('server').disabled = true;
  $('server').textContent = 'تدريب محلي';
  $('server').classList.add('training');
  $('emptyMadar').hidden = true;
  $('cgLink').disabled = true;
  $('cgLink').title = 'لفتح قناة الكنترول المحلي شغّل MadarPlayout.exe خارج وضع التدريب.';
  $('cgLink').querySelector('span').textContent = 'الربط خارج التدريب';
  say('التدريب معزول عن خادم مدار وعن مخارج البث.');
}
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
const matchesSearch = (r) => norm(r.title + ' ' + (r.mediaName || '')).includes(norm($('query').value.trim()));
const locked = (r) =>
  r.id === stage.currentId ||
  (stage.taking && r.id === stage.cueId) ||
  r.id === job ||
  (plan.armed && plan.events.some((e) => e.listId === state.lists.find((l) => l.rows.includes(r))?.id));
const heldList = () => plan.armed && plan.events.some((e) => e.listId === active().id);
const live = (r) => r.id === stage.currentId;
const status = (r) =>
  live(r)
    ? ['running', modes[stage.state]]
    : r.id === job
      ? ['prepared', 'جارٍ التجهيز']
      : r.missing
        ? ['bad', 'ملف مفقود']
        : !r.src
          ? ['bad', r.downloadable ? 'بانتظار التنزيل' : 'يحتاج ربطًا']
          : r.error
            ? ['bad', 'يحتاج تهيئة']
            : r.id === stage.cueId
              ? [
                  stage.cueState === 'error' ? 'bad' : 'prepared',
                  { ready: 'مجهّز', loading: 'جارٍ التحميل', error: 'تعذّر التجهيز' }[stage.cueState] || 'بانتظار التجهيز',
                ]
              : ['ready', 'متاح محليًا'];
function persist() {
  const ticket = ++seen;
  $('saveStatus').textContent = 'جارٍ الحفظ…';
  api
    .save(state)
    .then((ok) => {
      if (ticket === seen) $('saveStatus').textContent = ok ? 'محفوظ محليًا' : 'تعذّر الحفظ المحلي';
    })
    .catch(() => {
      $('saveStatus').textContent = 'تعذّر الحفظ المحلي';
    });
}
function log(text) {
  state.log.unshift({ time: Date.now(), text });
  state.log.length = Math.min(state.log.length, 300);
  persist();
}
async function command(cmd) {
  if (!(await api.command(cmd))) say('تعذّر تنفيذ الأمر. تحقق من الملف وجاهزية المحرّك.');
}
function armRow(id, direct = false) {
  const [first, ...following] = block(active(), id);
  if (!first) return say('المادة غير جاهزة. اربط ملفًا محليًا قابلًا للقراءة.');
  command({ type: direct ? 'switch' : 'cue', row: first, following });
}
function render() {
  $('lists').innerHTML = state.lists.map((l) => option(l.id, l.title, l.id === state.activeId)).join('');
  const list = active(), q = $('query').value.trim(), visible = list.rows.filter(matchesSearch);
  const gaps = list.rows.filter((r) => !playable(r)).length;
  $('counts').textContent =
    'المواد ' +
    list.rows.length +
    ' · ' +
    duration(list.rows.reduce((n, r) => n + length(r), 0)) +
    (gaps ? ' · غير جاهز ' + gaps : '');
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
      const tool =
        r.downloadable && (!r.src || r.missing)
          ? action('fetch', 'CloudDownload', 'تنزيل من مدار')
          : action('link', 'Link2', 'ربط ملف');
      return (
        '<tr data-id="' +
        esc(r.id) +
        '" tabindex="0" aria-selected="' +
        (selected === r.id) +
        '" class="' +
        tone +
        '" draggable="' +
        (!edit && !q) +
        '"><td class="digits">' +
        String(i + 1).padStart(2, '0') +
        '</td>' +
        '<td title="' +
        esc(r.mediaName || r.title) +
        '"><div class="inline"><i>' +
        icon(kinds[r.kind]) +
        '</i><span dir="auto">' +
        esc(r.title) +
        '</span></div></td>' +
        '<td><span class="status ' +
        tone +
        '">' +
        label +
        '</span></td>' +
        [r.inSec, r.outSec, length(r)]
          .map((t) => '<td class="digits">' + (t === 0 || t ? duration(t, true) : '—') + '</td>')
          .join('') +
        '<td><select aria-label="نهاية المادة ' +
        (i + 1) +
        '" ' +
        (edit ? 'disabled' : '') +
        '>' +
        Object.entries(endNames)
          .map(([v, n]) => option(v, n, v === r.end))
          .join('') +
        '</select></td>' +
        '<td><button data-act="cue" class="stage" ' +
        (!playable(r) ? 'disabled' : '') +
        '>CUE</button> ' +
        (edit
          ? icon('LockKeyhole')
          : tool +
            action('edit', 'Pencil', 'تعديل المادة') +
            action('up', 'ChevronUp', 'نقل لأعلى') +
            action('down', 'ChevronDown', 'نقل لأسفل')) +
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
      .join('') || (q ? 'لا توجد مواد مطابقة. امسح البحث لعرض جميع المصادر.' : 'أضف مواد إلى القائمة أولًا.');
  const options = (kind, source, label) =>
    option('', label, !source) +
    state.lists
      .flatMap((l) =>
        l.rows.filter((r) => r.kind === kind && playable(r)).map((r) => option(r.src, r.title, r.src === source)),
      )
      .join('');
  $('bedList').innerHTML = options('audio', state.bedSrc, 'اختر ملف صوت');
  $('logo').innerHTML = options('image', state.overlay.logo, 'دون شعار');
  const s = selectedRow();
  $('cue').disabled = !playable(s) || !matchesSearch(s);
  $('trim').disabled = !s || locked(s);
  if (view === 'plan') renderPlan();
  if (view === 'mix') draft();
}
function change(list = active()) {
  // An explicit cue is a promise about a particular cut. Invalidate stale edits.
  if ((!stage.cueId || stage.cueAuto) && list.rows.some((r) => r.id === stage.currentId)) {
    command({ type: 'following', rows: block(list, stage.currentId).slice(1) });
  } else if (stage.cueId && list.rows.some((r) => r.id === stage.cueId)) {
    const tail = block(list, stage.cueId);
    command(tail.length ? { type: 'following', rows: tail } : { type: 'clearCue' });
  }
  persist();
  render();
}
const preview = $('preview');
function choose(id, scroll = false) {
  selected = id;
  const r = selectedRow();
  $('previewTitle').textContent = r?.title || 'اختر مادة';
  preview.pause();
  preview.removeAttribute('src');
  preview.load();
  $('still').hidden = preview.hidden = true;
  $('previewBlank').hidden = false;
  $('previewBlank').textContent = r
    ? r.error || (!playable(r) ? 'اربط ملفًا صالحًا للمعاينة' : 'معاينة صوتية صامتة')
    : 'اختر مادة للمعاينة';
  $('pvTime').textContent = duration(r?.inSec);
  $('scrub').disabled = $('previewPlay').disabled = !playable(r) || r.kind === 'image';
  if (playable(r)) {
    if (r.kind === 'image') {
      $('still').src = r.src;
      $('still').hidden = false;
    } else {
      preview.src = r.src;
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
  if (preview.getAttribute('src')) say('لا يمكن معاينة الملف. راجع ربط المادة أو تهيئتها.');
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
  preview.play().catch(() => say('تعذّرت قراءة الملف.'));
};
$('scrub').oninput = () => {
  preview.currentTime = Number($('scrub').value);
};
function report(s) {
  const before = stage;
  stage = s;
  const current = row(s.currentId),
    cue = row(s.cueId),
    time = current ? s.position - current.inSec : 0;
  $('current').textContent = current?.title || 'لا توجد مادة جارية';
  $('pgmStatus').textContent = modes[s.state] || 'الاتصال بالمحرّك منقطع';
  $('pgm').classList.toggle('active', !!current);
  $('remaining').textContent = duration(current ? current.outSec - s.position : 0, true);
  $('remaining').classList.toggle('warn', !!current && current.outSec - s.position <= 5);
  $('played').value = current ? time / length(current) : 0;
  $('elapsed').textContent = duration(time, true);
  $('blank').hidden = !!s.thumbnail;
  $('confidence').hidden = !s.thumbnail;
  if (s.thumbnail) $('confidence').src = s.thumbnail;
  $('ready').textContent = cue ? status(cue)[1] + ' · ' + cue.title : 'لا توجد مادة مجهّزة';
  $('ready').title = $('ready').textContent;
  $('ready').classList.toggle('good', s.cueState === 'ready');
  $('take').disabled = !cue || s.cueState !== 'ready' || !s.cueToken;
  for (const [i, name] of ['left', 'right'].entries()) {
    const db = s.meters?.[i] ?? -72;
    $(name).value = Math.max(0, 60 + db);
    $(name).title = (i ? 'R ' : 'L ') + (db <= -60 ? '−∞' : db.toFixed(1)) + ' dBFS';
  }
  $('pause').disabled = !['playing', 'paused'].includes(s.state);
  $('pause').innerHTML = icon(s.state === 'paused' ? 'Play' : 'Pause');
  $('mute').innerHTML = icon(s.muted ? 'VolumeX' : 'Volume2');
  $('mute').classList.toggle('hot', s.muted);
  $('mute').title = s.muted ? 'فتح صوت البرنامج' : 'كتم صوت البرنامج';
  $('mute').setAttribute('aria-label', $('mute').title);
  $('stopBed').disabled = !s.mix?.bedSrc;
  $('clearOverlay').disabled = !s.mix?.overlay?.visible;
  if (s.graphicsLinked!==before.graphicsLinked) {
    $('cgLink').classList.toggle('primary',!!s.graphicsLinked);
    $('cgLink').querySelector('span').textContent=s.graphicsLinked?'فصل الكنترول':'ربط الكنترول';
    if(before.graphicsLinked&&!s.graphicsLinked)say('فُصلت طبقة كنترول الجرافيك.');
  }
  $('overlay').textContent = s.mix?.overlay?.visible ? 'تحديث الشارة' : 'إظهار الشارة';
  if (s.message && s.message !== before.message) say(s.message);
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
    !$('query').value
  )
    choose(cue.id, true);
  if (
    s.currentId !== before.currentId ||
    s.state !== before.state ||
    s.cueId !== before.cueId ||
    s.cueState !== before.cueState ||
    s.taking !== before.taking
  ) {
    if (s.currentId !== before.currentId && (before.currentId || current))
      log(current ? 'بدأ تشغيل ' + current.title : 'توقّف البرنامج');
    render();
  }
}
let pressed;
$('take').onpointerdown = () => {
  pressed = stage.cueToken;
};
$('take').onclick = (e) => {
  if (e.detail && pressed !== stage.cueToken) return say('تغيّرت المادة المجهّزة. راجعها قبل النقل.');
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
$('lists').onchange = () => switchList($('lists').value);
function switchList(id) {
  state.activeId = id;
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
    add ? 'قائمة جديدة' : 'إدارة قائمة التشغيل',
    '<form class="form" id="listForm"><label>اسم القائمة<input id="name" maxlength="96" required></label><div class="line">' +
      (!add ? btn('remove', 'Trash2', 'حذف القائمة') : '') +
      '<span class="spacer"></span><button class="primary">حفظ</button></div></form>',
  );
  $('name').value = add ? 'قائمة التشغيل ' + (state.lists.length + 1) : list.title;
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
        'حذف القائمة؟',
        '<p>تُحذف القائمة من الجهاز فقط. تبقى ملفات الوسائط محفوظة.</p>' + btn('confirm', 'Trash2', 'حذف ' + list.title),
      );
      $('confirm').onclick = () => {
        if (list.rows.some((r) => locked(r) || r.id === stage.cueId)) return;
        state.lists = state.lists.filter((l) => l !== list);
        switchList(state.lists[0].id);
        modal.close();
      };
    };
  }
}

function inspectFile(file) {
  return new Promise((resolve) => {
    const image = file.kind === 'image',
      el = document.createElement(image ? 'img' : file.kind);
    const timeout = setTimeout(() => done(0), 8000);
    function done(seconds) {
      clearTimeout(timeout);
      el.onerror = el.onload = el.onloadeddata = null;
      const duration = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
      el.removeAttribute('src');
      if (!image) el.load();
      resolve({ ...file, duration, error: duration ? '' : 'تعذّرت قراءة الملف. اختر تعديل المادة ثم تهيئة.' });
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
  if (importing || job) return say('انتظر اكتمال العملية الحالية.');
  dialog('استيراد نشرة محلية',
    '<form class="form" id="localForm"><label>ملف النشرة<input type="file" id="manifest" accept=".json" required></label>' +
    '<small>اختر ملف JSON. للتجربة افتح studio.madar.json من مجلد Demo.</small>' +
    '<div id="localReview" hidden><strong id="localSummary"></strong>' +
    '<p id="localInfo"></p>' + btn('pickMedia','FolderOpen','اختيار وسائط النشرة') +
    '<p>تُفتح قائمة مستقلة دون تشغيل. تبقى المواد الناقصة في ترتيبها حتى تربطها يدويًا.</p>' +
    '<button class="primary">استيراد القائمة</button></div></form>');
  const form = $('localForm'), input = $('manifest');
  let draft, reading = false;
  const here = () => form.isConnected && modal.open;
  function review() {
    const ready = draft.rows.filter(playable).length;
    $('localSummary').textContent = draft.title + ' · ' + draft.rows.length + ' مواد';
    $('localInfo').textContent = 'جاهز ' + ready + ' · يحتاج مراجعة ' + (draft.rows.length - ready);
    $('localReview').hidden = false;
  }
  input.onchange = async () => {
    draft = null;
    problem('');
    $('localReview').hidden = true;
    const file = input.files[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) return problem('حجم ملف النشرة يتجاوز ٤ ميغابايت.');
    try {
      const data = parseRundown(await file.text());
      if (!here() || input.files[0] !== file) return;
      draft = freshList(data.title, data.rows.map(r => ({
        ...r, id: crypto.randomUUID(), src: '', inSec: 0, outSec: r.duration,
      })));
      review();
    } catch (error) {
      if (here() && input.files[0] === file) problem(error.message || 'تعذّرت قراءة النشرة.');
    }
  };
  $('pickMedia').onclick = async () => {
    if (!draft || reading) return;
    reading = input.disabled = true;
    const controls = form.querySelectorAll('button');
    controls.forEach(b => b.disabled = true);
    try {
      const files = await api.openFiles();
      if (!here() || !files.length) return;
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
          $('localInfo').textContent = 'فحص ' + f.title;
          inspected.set(f.src, await inspectFile(f));
          if (!here()) return;
        }
        Object.assign(row, linkSlot(row, inspected.get(f.src)));
      }
      review();
      problem(ambiguous ? 'تكرّر اسم ملف في اختيارك. اختر نسخة واحدة فقط للربط.' : '');
    } catch {
      if (here()) problem('تعذّر فحص الوسائط. أعد اختيار الملفات المحلية.');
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
    say('استُوردت النشرة محليًا. راجع المواد قبل التجهيز.');
  };
};
async function insert(files, target) {
  const list = active();
  if (importing || heldList() || !files?.length || job)
    return say('تعذّرت الإضافة. تحقق من الملفات أو أوقف الجدولة أولًا.');
  if (target && files.length !== 1) return say('اختر ملفًا واحدًا للربط.');
  importing = true;
  let first;
  try {
    for (const [i, file] of files.entries()) {
      say('قراءة ' + (i + 1) + ' من ' + files.length + ' · ' + file.title);
      const info = await inspectFile(file);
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
        const r = slot({}, info);
        first ??= r;
        list.rows.push(r);
      }
      if (i % 10 === 9) change();
    }
    if (first) {
      change();
      if (active() === list) {
        $('query').value = '';
        choose(first.id, true);
      }
      say(first.error || 'تمت الإضافة محليًا. جهّز المادة ثم انقلها للبرنامج.');
    }
  } finally {
    importing = false;
  }
}
$('open').onclick = $('emptyLocal').onclick = async () => {
  const files = await api.openFiles();
  if (files.length) await insert(files);
};
document.ondragover = (e) => {
  e.preventDefault();
  if (!modal.open && e.dataTransfer.types.includes('Files')) $('drop').hidden = false;
};
document.ondragleave = (e) => {
  if (!e.relatedTarget) $('drop').hidden = true;
};
document.ondrop = async (e) => {
  e.preventDefault();
  $('drop').hidden = true;
  if (!modal.open && e.dataTransfer.files.length) await insert(await api.dropFiles([...e.dataTransfer.files]));
};
function unlinkCue(r) {
  if (r.id === stage.cueId) {
    stage.cueId = null;
    $('take').disabled = true;
    command({ type: 'clearCue' });
  }
}
function move(r, to) {
  const rows = active().rows,
    at = rows.indexOf(r);
  if (locked(r) || at < 0 || to < 0 || to >= rows.length || at === to) return;
  rows.splice(at, 1);
  rows.splice(to, 0, r);
  change();
}
const rows = $('rows');
rows.ondragstart = (e) => {
  const item = e.target.closest('tr');
  if (item?.draggable) e.dataTransfer.setData('application/x-madar-row', item.dataset.id);
};
rows.ondrop = (e) => {
  const id = e.dataTransfer.getData('application/x-madar-row'),
    dest = e.target.closest('tr');
  const r = active().rows.find((x) => x.id === id);
  if (r && dest && dest.draggable) move(r, active().rows.indexOf(row(dest.dataset.id)));
};
rows.onchange = (e) => {
  const r = row(e.target.closest('tr')?.dataset.id);
  if (!r || locked(r) || !Object.hasOwn(endNames, e.target.value)) return;
  unlinkCue(r);
  r.end = e.target.value;
  change();
};
rows.onclick = async (e) => {
  const r = row(e.target.closest('tr')?.dataset.id);
  if (!r || e.target.closest('select')) return;
  const act = e.target.closest('button')?.dataset.act;
  if (!act || act === 'cue') {
    choose(r.id);
    if (act) armRow(r.id);
    return;
  }
  if (locked(r)) return;
  if (act === 'up' || act === 'down') move(r, active().rows.indexOf(r) + (act === 'up' ? -1 : 1));
  if (act === 'link') {
    const files = await api.openFiles();
    if (files.length) await insert(files, r);
  }
  if (act === 'fetch') prepare([r], 'fetch');
  if (act === 'edit') editRow(r);
};
$('trim').onclick = () => editRow(selectedRow());
function editRow(r) {
  if (!r || locked(r)) return;
  const valid = playable(r),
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
    'تعديل المادة',
    '<form class="form" id="editor"><label>اسم المادة<input required maxlength="180" id="rowName"></label>' +
      (valid
        ? '<div class="line">' +
          (image ? '' : field('inPoint', 'الدخول بالثواني', r.inSec)) +
          field('outPoint', image ? 'مدة الصورة بالثواني' : 'الخروج بالثواني', r.outSec) +
          '</div>' +
          (image
            ? ''
            : '<small>طول الملف ' +
              duration(r.duration, true) +
              '</small>' +
              (r.id === selected
                ? '<div class="line">' +
                  btn('markIn', 'Scissors', 'الدخول عند المؤشر') +
                  btn('markOut', 'Scissors', 'الخروج عند المؤشر') +
                  '</div>'
                : ''))
        : '<p>' + esc(r.error || 'اربط الملف أو نزّله لتعديل المدة.') + '</p>') +
      '<div class="line">' +
      btn('deleteRow', 'Trash2', 'إزالة الصف') +
      btn('replace', 'Link2', 'ربط ملف') +
      (r.src && !image && !r.missing ? btn('prepare', 'RefreshCw', 'تهيئة') : '') +
      '<span class="spacer"></span><button class="primary">حفظ</button></div></form>',
  );
  $('rowName').value = r.title;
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
    if (locked(r)) return problem('أصبحت المادة قيد التشغيل أو الجدولة.');
    if (!$('rowName').value.trim()) return problem('اكتب اسم المادة.');
    if (valid) {
      const start = image ? 0 : Number($('inPoint').value),
        end = Number($('outPoint').value);
      if (start < 0 || end - start < 0.04 || end > (image ? 86400 : r.duration))
        return problem('راجع نقاط القص وطول المادة.');
      r.inSec = start;
      r.outSec = end;
      if (image) r.duration = end;
    }
    r.title = $('rowName').value.trim();
    unlinkCue(r);
    modal.close();
    change();
    choose(r.id);
  };
  $('replace').onclick = async () => {
    const files = await api.openFiles();
    if (files.length) {
      modal.close();
      await insert(files, r);
    }
  };
  $('deleteRow').onclick = () => {
    if (locked(r)) return problem('المادة محجوزة للتشغيل.');
    unlinkCue(r);
    const list = active();
    list.rows = list.rows.filter((m) => m !== r);
    state.events = state.events.filter((e) => e.rowId !== r.id);
    modal.close();
    change();
    choose(list.rows[0]?.id);
    say('أزيل الصف من القائمة. بقي الملف على الجهاز.');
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
    'تجهيز ' +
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
  if (job || importing) return say('انتظر اكتمال العملية الحالية.');
  stopped = false;
  let success = 0,
    failure = '';
  try {
    for (const r of items) {
      if (stopped || locked(r) || !row(r.id)) break;
      const owner = state.lists.find((l) => l.rows.includes(r));
      job = r.id;
      $('cancelJob').hidden = false;
      say('تجهيز ' + r.title + '…');
      render();
      const result = await api.cache({ action, id: r.id, src: r.src, source: r.source });
      if (!result.ok) {
        failure = result.error;
        break;
      }
      const info = await inspectFile(result.item);
      if (stopped || stage.currentId === r.id || row(r.id) !== r) break;
      if (info.error && playable(r)) {
        failure = 'فشلت تهيئة الملف. بقيت النسخة السابقة.';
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
    failure = 'تعذّر تجهيز الملف محليًا. راجع مساحة القرص.';
  } finally {
    job = '';
    $('cancelJob').hidden = true;
    render();
    say(
      (stopped ? 'توقف التجهيز. ' : '') +
        'جاهز ' +
        success +
        ' من ' +
        items.length +
        ' · ' +
        (failure || 'تحقق من المعاينة قبل التشغيل.'),
    );
  }
}
let origin = 'https://aqwork.tech',
  lastQuery = { kind: 'bulletin', date: localDate().slice(0, 10) };
function connection() {
  if (job) return say('انتظر اكتمال تجهيز المادة قبل تغيير الاتصال.');
  if (connected) return catalog();
  dialog(
    'الاتصال بمدار',
    '<form id="login" class="form" autocomplete="off"><label>عنوان خادم المؤسسة<input dir="ltr" id="origin" type="url" required></label>' +
      '<label>اسم المستخدم أو البريد<input id="username" required></label><label>كلمة المرور<input type="password" dir="ltr" id="password" required></label>' +
      '<label>رمز التحقق عند تفعيله<input dir="ltr" id="otp" inputmode="numeric" autocomplete="one-time-code"></label>' +
      '<small>تحقق من عنوان المؤسسة قبل الدخول. لا تُحفظ كلمة المرور أو الجلسة على القرص.</small><button class="primary">دخول واستعراض القوائم</button></form>',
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
  problem('جارٍ الاتصال…');
  try {
    const res = await api.madar(action, params);
    if (!modal.open || !form.isConnected) {
      if (action === 'login' && res.ok) await api.madar('logout');
      return;
    }
    if (!res.ok) return problem(res.error || 'تعذر استرداد البيانات.');
    problem('');
    success(res);
  } catch {
    if (form.isConnected) problem('تعذّر الاتصال بمدار. راجع الشبكة وحاول من جديد.');
  } finally {
    button.disabled = false;
  }
}
function catalog() {
  dialog(
    'استيراد قائمة من مدار',
    '<div class="line"><bdi class="clip" dir="ltr">' +
      esc(origin) +
      '</bdi><span class="spacer"></span>' +
      btn('logout', 'Unplug', 'خروج') +
      '</div>' +
      '<form id="catalog" class="form"><div class="line"><label>المحتوى<select id="kind">' +
      option('bulletin', 'نشرة أخبار', lastQuery.kind === 'bulletin') +
      option('episode', 'حلقة برنامج', lastQuery.kind === 'episode') +
      '</select></label>' +
      '<label>التاريخ<input type="date" required id="date" value="' +
      lastQuery.date +
      '"></label></div><button class="primary">عرض القوائم</button></form><div id="found"></div>',
  );
  $('logout').onclick = async () => {
    connected = false;
    modal.close();
    await api.madar('logout');
    say('انتهت الجلسة. بقيت القوائم والملفات المحلية على الجهاز.');
  };
  $('catalog').onchange = () => $('found').replaceChildren();
  $('catalog').onsubmit = (e) => {
    e.preventDefault();
    $('found').replaceChildren();
    const query = { kind: $('kind').value, date: $('date').value };
    submit(e.target, 'catalog', query, ({ items }) => {
      if (query.kind !== $('kind').value || query.date !== $('date').value) return;
      lastQuery = query;
      if (!items.length) return problem('لا توجد قوائم متاحة لهذا التاريخ ضمن صلاحياتك.');
      $('found').innerHTML =
        '<form id="importForm" class="form"><label>القائمة<select id="pick">' +
        items.map((i) => option(i.id, i.time + ' · ' + i.title, false)).join('') +
        '</select></label>' +
        '<small>ينشئ الاستيراد قائمة مستقلة. اختر «تجهيز الناقص» لتنزيل الوسائط المتاحة محليًا.</small><button class="primary">استيراد قائمة جديدة</button></form>';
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
          say('استُوردت ' + list.rows.length + ' مادة. جهّز ملفات القائمة أو اربط ملفات محلية.');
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
  $('bedList').value ? command({ type: 'bed', src: $('bedList').value }) : say('أضف ملفًا صوتيًا واختره من القائمة.');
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
    return say('أضف نصًا أو شعارًا أولًا.');
  command({ type: 'overlay', ...state.overlay, logo: $('logo').value, visible: true });
};
$('clearOverlay').onclick = () => command({ type: 'overlay', title: '', subtitle: '', logo: '', visible: false });
$('cgLink').onclick = async () => {
  if(stage.graphicsLinked)return api.graphics(null);
  if(await api.training())return say('الربط متاح في وضع التشغيل العادي فقط.');
  dialog('كنترول الجرافيك على هذا الجهاز',
    '<form class="form" id="cgForm"><label>عنوان الخرج الشفاف<input id="cgAddress" type="password" dir="ltr" required autocomplete="off" placeholder="http://127.0.0.1:…"></label>'+
    '<p>انسخ رابط المتصفح المحلي من كنترول الجرافيك. سيظهر ما يعرضه الكنترول فوق صورة البرنامج فور الربط. يُفصل عند إيقاف الكل.</p>'+
    '<button class="primary">ربط بالبرنامج</button></form>');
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
    if(ok){modal.close();say('ارتبطت طبقة الكنترول المحلي.');}
    else {button.disabled=false;problem('تعذّر قراءة الخرج. شغّل الخرج الشفاف وانسخ رابط الجلسة الحالية.');}
  };
};
const outcomes = {
  sent: 'أُرسل إلى المحرك',
  busy: 'تخطي لحماية البرنامج',
  late: 'فات الموعد',
  rejected: 'تعذّر الإرسال',
  offline: 'المحرك غير متصل',
};
$('zone').textContent = Intl.DateTimeFormat().resolvedOptions().timeZone;
function renderPlan() {
  $('armed').textContent = plan.armed ? ' ●' : '';
  $('arm').textContent = plan.armed ? 'إيقاف الجدولة' : 'تفعيل الجدولة';
  $('arm').disabled = !plan.armed && (!state.events.some((e) => e.at > Date.now()) || !!job || importing);
  $('addEvent').disabled = plan.armed || !active().rows.some(playable);
  $('events').innerHTML =
    state.events
      .map((e) => {
        const list = state.lists.find((l) => l.id === e.listId),
          r = row(e.rowId);
        const result = plan.recent.find((v) => v.id === e.id);
        const text = result
          ? outcomes[result.result]
          : e.at <= Date.now()
            ? 'موعد سابق'
            : !playable(r)
              ? 'غير جاهز'
              : plan.armed
                ? 'مُفعّل'
                : 'غير مفعّل';
        return (
          '<div class="line"><span dir="ltr" class="digits">' +
          dt(e.at) +
          '</span><span class="clip">' +
          esc(list?.title) +
          ' / ' +
          esc(r?.title) +
          '</span>' +
          '<span class="spacer"></span><small>' +
          (e.policy === 'cut' ? 'قطع في الموعد' : 'حماية الجاري') +
          '</small><b>' +
          text +
          '</b>' +
          '<button data-remove="' +
          esc(e.id) +
          '" title="إزالة الموعد" aria-label="إزالة الموعد" ' +
          (plan.armed ? 'disabled' : '') +
          '>' +
          icon('Trash2') +
          '</button></div>'
        );
      })
      .join('') || '<p>اختر قائمة جاهزة وحدّد موعد بدء أول مادة منها.</p>';
}
$('addEvent').onclick = () => {
  const list = active();
  dialog(
    'موعد تشغيل جديد',
    '<form id="eventForm" class="form"><label>بدء التشغيل من<select id="first">' +
      list.rows
        .filter(playable)
        .map((r) => option(r.id, r.title, selected === r.id))
        .join('') +
      '</select></label>' +
      '<label>توقيت الجهاز · ' +
      esc($('zone').textContent) +
      '<input id="when" type="datetime-local" step="1" dir="ltr" value="' +
      localDate(Date.now() + 60000).slice(0, 19) +
      '" required></label>' +
      '<label>عند وجود مادة قيد التشغيل<select id="policy">' +
      option('protect', 'تخطّي الموعد وحماية المادة الجارية', true) +
      option('cut', 'قطع المادة الجارية وبدء الجديدة', false) +
      '</select></label>' +
      '<button class="primary">إضافة الموعد</button></form>',
  );
  $('eventForm').onsubmit = (e) => {
    e.preventDefault();
    const at = Date.parse($('when').value);
    if (!Number.isFinite(at) || at <= Date.now() || at > Date.now() + 366 * 86400000)
      return problem('حدّد موعدًا قادمًا خلال عام.');
    if (state.events.some((ev) => Math.abs(ev.at - at) < 1000)) return problem('يوجد موعد آخر في الثانية نفسها.');
    state.events.push({
      id: crypto.randomUUID(),
      listId: list.id,
      rowId: $('first').value,
      at,
      policy: $('policy').value,
    });
    state.events.sort((a, b) => a.at - b.at);
    modal.close();
    persist();
    renderPlan();
  };
};
$('events').onclick = (e) => {
  const id = e.target.closest('button')?.dataset.remove;
  if (!plan.armed && id) {
    state.events = state.events.filter((v) => v.id !== id);
    persist();
    renderPlan();
  }
};
$('arm').onclick = async () => {
  try {
    if (plan.armed) {
      await api.schedule({ armed: false });
      return;
    }
    const events = state.events
      .filter((e) => e.at > Date.now())
      .map((e) => {
        const list = state.lists.find((l) => l.id === e.listId),
          rows = block(list, e.rowId);
        return { ...e, title: titleOf(row(e.rowId)).slice(0, 256), rows };
      });
    if (
      events.some(
        (e) =>
          !e.rows.length ||
          (e.rows.at(-1).end === 'next' &&
            e.rows.at(-1).id !== state.lists.find((l) => l.id === e.listId).rows.at(-1)?.id),
      )
    )
      return say('توجد فجوة في القائمة. جهّز المواد أولًا.');
    await api.schedule({ armed: true, events });
  } catch {
    say('تعذر تفعيل الجدول. راجع المواعيد والملفات والحد الأقصى 100 موعد و500 مادة لكل موعد.');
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

const routeNames = { test: 'اختبار محلي', ndiTest:'NDI · اختبار', ndi: 'NDI', srt: 'SRT', decklink: 'DeckLink SDI' };
function wire(s) {
  const before = output.state;
  output = s;
  const running = ['starting', 'sending'].includes(s.state);
  $('wire').textContent = running
    ? routeNames[s.mode] + (s.state === 'starting' ? ' …' : ' · ' + s.frames)
    : 'خرج محلي';
  $('routes').classList.toggle('hot', running && s.mode !== 'test');
  if ($('routeStatus')) {
    $('routeStatus').textContent = running
      ? routeNames[s.mode] + (s.state === 'starting' ? ' · انتظار الصورة' : ' · ' + s.frames + ' إطارًا في المرسل')
      : s.message || 'لا يوجد إرسال';
    $('routeForm').hidden = running;
    $('endRoute').hidden = !running;
  }
  if (s.message) say(s.message);
  if (s.state !== before && s.state !== 'starting')
    log(s.message || (running ? 'بدأ المرسل · ' + routeNames[s.mode] : 'توقّف المرسل'));
}
$('routes').onclick = async () => {
  dialog(
    'توجيه خرج البرنامج',
    '<p>1920 × 1080 · 25p · Stereo 48 kHz</p><div id="routeStatus"></div>' +
      btn('endRoute', 'CircleStop', 'إيقاف المرسل') +
      '<form class="form" id="routeForm"><p>جارٍ فحص المتطلبات…</p></form>',
  );
  const form = $('routeForm');
  $('endRoute').onclick = () => api.transport({ action: 'stop' });
  wire(output);
  const caps = await api.transport({ action: 'inspect' });
  if (!form.isConnected) return;
  if (!caps.ffmpeg) {
    form.textContent = 'لم نجد FFmpeg. افتح «المتطلبات» للتحقق من التثبيت.';
    return;
  }
  form.innerHTML =
    '<label>المخرج<select id="dest">' +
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
          (available ? '' : ' · غير متاح') +
          '</option>'
        );
      })
      .join('') +
    '</select></label>' +
    '<div class="line" id="caller" hidden><label>IPv4<input id="host" dir="ltr" placeholder="عنوان المستقبل"></label><label>المنفذ<input id="port" type="number" dir="ltr" value="9000" min="1" max="65535"></label></div>' +
    '<select id="device" hidden aria-label="بطاقة الإخراج">' +
    caps.devices.map((d) => option(d, d, false)).join('') +
    '</select><p id="info"></p><button id="send" class="primary">بدء الاختبار</button>';
  $('dest').onchange = () => {
    const d = $('dest').value;
    $('caller').hidden = d !== 'srt';
    $('device').hidden = d !== 'decklink';
    $('info').textContent = {
      test: 'فك الصورة والصوت محليًا دون إرسال أو حفظ ملف.',
      srt: 'SRT Caller غير مشفّر. استخدمه داخل شبكة موثوقة فقط.',
      ndi: 'سيظهر المصدر على شبكة الاستوديو.',
      ndiTest: 'مصدر مستقل باسم Madar TEST 105 في مجموعة MadarTEST105. يظهر على الشبكة ويتوقف تلقائيًا خلال أربع دقائق.',
      decklink: 'تأكّد من تخصيص البطاقة وإعداد نمط 1080p25.',
    }[d];
    $('send').textContent = d === 'test' ? 'بدء الاختبار المحلي' : 'بدء الإرسال عبر ' + routeNames[d];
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
      problem('راجع عنوان المستقبل والمنفذ والمخرج المطلوب.');
    } finally {
      b.disabled = false;
    }
  };
};
$('settings').onclick = async () => {
  if (!(await api.setup())) say('شغّل MadarSetup.exe من مجلد التطبيق وافحص المتطلبات.');
};
$('logBtn').onclick = () =>
  dialog(
    'آخر عمليات التشغيل',
    state.log
      .map((e) => '<div class="entry"><bdi class="digits">' + dt(e.time) + '</bdi> · ' + esc(e.text) + '</div>')
      .join('') || 'لم يبدأ التشغيل بعد.',
  );
$('shortcuts').onclick = () =>
  dialog(
    'اختصارات لوحة المفاتيح',
    '<p>↑ و ↓ لاختيار مادة · Enter لتجهيزها</p><p>F9 لنقل المادة المجهّزة إلى البرنامج · مسافة لإيقاف مؤقت أو استئناف</p><p>Ctrl + O لإضافة ملفات · Ctrl + F للبحث · Ctrl + Shift + X لإيقاف الكل وإلغاء الجدولة</p>',
  );
document.addEventListener('keydown', (e) => {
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
  $('clock').textContent = new Date().toTimeString().slice(0, 8);
};
setInterval(clock, 500);
clock();
levels();
$('saveStatus').textContent = 'قائمة محلية';
choose(active().rows[0]?.id);
api.onTransport(wire);
api.onReport((s) => {
  if (s.mix && !stage.mix) {
    $('master').value = s.mix.mainGain * 100;
    $('bed').value = s.mix.bedGain * 100;
    levels();
  }
  report(s);
});
api.onOutput((m) => {
  mode = m;
  $('show').querySelector('span').textContent = m === 'hide' ? 'شاشة الخرج' : 'إخفاء الخرج';
});
