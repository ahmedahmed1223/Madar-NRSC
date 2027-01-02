import { t, setLanguage, localizeShell } from './language.mjs';
import { factory, resolveLayout, rowHeights, sameLayout, validateLayouts } from './layouts.mjs';
import {overlap} from './mixTransition.mjs';
import {mountMixPanel} from './mixPanel.mjs';
let consoleMix;
import { setupColumns } from './columns.mjs';
import { setupRanges } from './rangeControls.mjs';
import { setupTrim } from './trim.mjs';
import { setupItemNotes, notesFor } from './itemNotes.mjs';
import { setupFraming } from './framing.mjs';
import { setupPreviewWindow } from './previewWindow.mjs';
import { icons } from './icons.mjs';
import { parseRundown } from './rundown.mjs';
import { attachAvi, inspectAvi } from './avi.mjs';
import { playTiming, clockTime, rundownTiming } from './timing.mjs';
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
  loopIndex,
  slot,
  importedList,
  norm,
} from './model.mjs';
const api = window.desk,
  $ = (id) => document.getElementById(id);
// Restore the desk appearance before the first asynchronous desktop call.
const themeKey='madar.playout.theme';
let dayMode=api.initialTheme==='day';
try {
  const cached=localStorage.getItem(themeKey);
  if (cached==='day' || cached==='night') dayMode=cached==='day';
} catch { /* The desktop profile still works when browser storage is disabled. */ }
function paintTheme() {
  document.documentElement.dataset.theme=dayMode?'day':'night';
  $('theme').setAttribute('aria-pressed',String(dayMode));
  $('theme').title=dayMode?t('التبديل إلى المظهر الليلي'):t('التبديل إلى المظهر النهاري');
  $('themeSun').toggleAttribute('hidden',dayMode);
  $('themeMoon').toggleAttribute('hidden',!dayMode);
}
paintTheme();
$('theme').onclick=async()=>{
  dayMode=!dayMode;
  paintTheme();
  const value=document.documentElement.dataset.theme;
  try { localStorage.setItem(themeKey,value); } catch { /* Keep the current appearance. */ }
  if (api.theme && await api.theme(value).catch(()=>false)!==value && document.documentElement.dataset.theme===value)
    say(t('تغيّر المظهر لهذه الجلسة فقط. تعذّر حفظه على الجهاز.'));
};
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
const columns=setupColumns({grid:$('grid'),button:$('columns'),dialog,icon,say,saveLayout:()=>$('layouts').click()});
const rowScales=Object.keys(rowHeights);
function rowPixels(scale) {
  return rowHeights[scale]+' '+t('بكسل');
}
function applyScale(scale) {
  const index=rowScales.indexOf(scale);
  document.documentElement.dataset.density=scale;
  $('rowPixels').value=rowPixels(scale);
  $('smallerRows').disabled=index===0;
  $('largerRows').disabled=index===rowScales.length-1;
}
function stepScale(delta) {
  const next=rowScales[rowScales.indexOf(document.documentElement.dataset.density)+delta];
  if (!next) return;
  applyScale(next);
  columns.size();
}
$('smallerRows').onclick=()=>stepScale(-1);
$('largerRows').onclick=()=>stepScale(1);
let saving = 'جارٍ استعادة القوائم';
let backupAlert = '';
function saveLabel(key) {
  saving = key;
  $('saveStatus').textContent = t(key);
  $('playlistBackups').dataset.warning = String(key === 'تعذّر الحفظ المحلي' || !!backupAlert);
}
function updateLanguage() {
  translateShell();
  paintTheme();
  columns.translate();
  applyScale(document.documentElement.dataset.density || factory.density);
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
function setText(el,value) {
  if (el.textContent!==value) el.textContent=value;
}
function setGlyph(el,name) {
  if (el.dataset.glyph===name) return;
  el.dataset.glyph=name;
  el.innerHTML=icon(name);
}
const selectedRow = () => active().rows.find((r) => r.id === selected);
const itemTags = [
  { key: 'group', label: () => t('المجموعة') },
  { key: 'category', label: () => t('التصنيف') },
];
let tagFilters = {};
const tagValue = (r, key) => typeof r[key] === 'string' ? r[key].trim().slice(0, 48) : '';
const hasFilters = () => !!(tagFilters.group || tagFilters.category || $('query').value.trim());
function matchesSearch(r,index) {
  if (!itemTags.every(({key}) => !tagFilters[key] || tagFilters[key] === tagValue(r,key))) return false;
  const query=norm($('query').value.trim());
  if (!query) return true;
  const number=/^#?\s*(\d+)$/.exec(query);
  if (number) {
    const exact=Number(number[1])===(index ?? active().rows.indexOf(r))+1;
    if (exact || query.startsWith('#')) return exact;
  }
  return norm([r.title,r.fileName,r.mediaName,tagValue(r,'group'),tagValue(r,'category')].join(' ')).includes(query)
    || notesFor(r).some(note=>norm(note.text).includes(query));
}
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
function titleHint(r) {
  const tags = itemTags.filter(({key}) => tagValue(r,key))
    .map(({key,label}) => label() + ' · ' + tagValue(r,key));
  return [...new Set([r.title,r.fileName,r.mediaName,...tags].filter(Boolean))].join(' — ');
}
let pendingCue = null;
const loopBusy = list => pendingCue?.loopList === list || !!list.loops?.some?.(loop => loop &&
  (stage.currentRange?.id===loop.id || stage.cueRange?.id===loop.id));
const loopOrderAllowed = (list,rows) => !!loopIndex(list,rows);
const loopEnd = entry=>entry.index===entry.loop.rowIds.length-1 ? entry.loop.after : 'next';
function totals(rows,loops,source=rows) {
  let previous,total=0;
  for (const r of rows) {
    if(r.disabled)continue;
    const mark=loops?.get(r.id), count=mark?.loop.count??1;
    if(!count)return Infinity;
    const priorMark=loops?.get(previous?.id);
    const continues=priorMark ? loopEnd(priorMark)==='next' : previous?.end==='next';
    const shared=continues?overlap(previous,r):0;
    total+=length(r)*count-shared;
    if (count>1) {
      const last=mark.index===0?source[mark.first+mark.loop.rowIds.length-1]:previous;
      total-=overlap(last,r)*(count-1);
    }
    previous=r;
  }
  return total;
}
function loopMark(entry) {
  if (!entry) return '';
  const {index,first,loop}=entry;
  const total=loop.rowIds.length;
  const edge=index===0 || index===total-1;
  const title=t('نطاق التكرار')+' · '+(first+1)+'–'+(first+total)+' × '+(loop.count || '∞');
  return '<bdi class="rangeMark'+(edge?' rangeEdge':'')+'" title="'+esc(title)+'">'+
    (index===0 ? '↻ ×'+(loop.count || '∞') : edge ? '↲' : '│')+'</bdi>';
}
function insideLoop(list,index) {
  return !!list.loops?.length && loopIndex(list)?.get(list.rows[index]?.id)?.index>0;
}
const loopLocked = r => !!(pendingCue?.loopList || stage.currentRange || stage.cueRange) &&
  state.lists.some(list=>loopBusy(list) && list.rows.includes(r));
const locked = (r) =>
  loopLocked(r) ||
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
function audit(kind,id,details={}) {
  // Log user decisions only, not editor contents, filenames or clock ticks.
  api.audit?.('event',{kind,id,...details})?.catch?.(()=>{});
}
async function command(cmd) {
  if (!(await api.command(cmd))) say(t('تعذّر تنفيذ الأمر. تحقق من الملف وجاهزية المحرّك.'));
}
function setPendingCue(request) {
  // The entire pass and its tail are sent before the first engine report.
  // Reserve them immediately, including per-row controls and file insertion.
  const updateRows = pendingCue?.loopList || request?.loopList;
  pendingCue = request;
  cueControls();
  if (updateRows) render();
  else renderItemTools();
}
async function armRow(id, direct = false) {
  if (framing.active() && selected===id) return say(t('احفظ التحجيم أو ألغِه قبل التجهيز.'));
  if (loopIndex(active())?.get(id)?.index>0) return say(t('جهّز أول مادة في نطاق التكرار.'));
  const [first, ...following] = block(active(), id);
  if (!first) return say(t('المادة غير جاهزة. اربط ملفًا محليًا قابلًا للقراءة.'));
  if (direct) {
    delete first.transition;
    return command({ type: 'switch', row: first, following });
  }
  // IPC acknowledges dispatch, not preparation. Invalidate the displayed
  // token immediately, even when the new CUE has exactly the same row ID.
  const request = { id, title: first.title, previous: stage.cueToken, current: stage.currentId,
    loopList: first.range ? active() : undefined };
  // A station's "play CUE at OUT" rule must not cross the bulletin boundary.
  // The operator can still opt into AUTO for this particular ready cue.
  const program = stage.currentId && state.lists.find(l=>l.rows.some(r=>r.id===stage.currentId));
  const manualTake = program !== active() && (active().bulletin || program?.bulletin);
  setPendingCue(request);
  let accepted = false;
  try { accepted = await api.command({ type: 'cue', row: first, following, ...(manualTake ? {manualTake:true} : {}) }); }
  catch { /* A rejected IPC call did not confirm dispatch. */ }
  if (!accepted && pendingCue === request) {
    setPendingCue(null);
    say(t('تعذّر تنفيذ الأمر. تحقق من الملف وجاهزية المحرّك.'));
  }
}
// A staged or pending CUE must survive unrelated selection/playlist changes.
const itemReserved = r => locked(r) || r.id === stage.cueId || r.id === pendingCue?.id;
// The preview still has one target. The batch is a transient selection on
// this playlist only, never a second ordering or a set of transport targets.
let batchIds = new Set(), batchAnchor;
const batchHelp = () => t('Ctrl مع النقر لمواد متفرقة · Shift مع النقر أو الأسهم لتحديد نطاق · Esc للتحديد الفردي');
function clearBatch() {
  batchIds = new Set();
  batchAnchor = undefined;
}
function selectedBatch() {
  if (batchIds.size < 2 || view !== 'list' || hasFilters()) return [];
  const items = active().rows.filter(r => batchIds.has(r.id));
  return items.length === batchIds.size ? items : [];
}
function focusSelected() {
  const el = rows.children[active().rows.indexOf(selectedRow())];
  el?.focus({preventScroll:true});
  el?.scrollIntoView({block:'nearest'});
}
function pickBatchItem(target, event) {
  if (!target || view !== 'list' || modal.open || importing || job) return;
  if (hasFilters()) return say(t('أزل التصفية قبل تحديد عدة مواد.'));
  const list = active().rows, current = selectedRow();
  const anchor = event.shiftKey ? (batchAnchor || current?.id) : target.id;
  const next = new Set(batchIds.size ? batchIds : current && !itemReserved(current) ? [current.id] : []);
  if (event.shiftKey) {
    const start = Math.max(0, list.findIndex(r => r.id === anchor)), end = list.indexOf(target);
    if (!event.ctrlKey) next.clear();
    for (let i = Math.min(start,end); i <= Math.max(start,end); i++) next.add(list[i].id);
  } else if (next.has(target.id)) {
    if (next.size === 1) return;
    next.delete(target.id);
  } else next.add(target.id);
  const picked = list.filter(r => next.has(r.id));
  if (picked.some(itemReserved)) return say(t('يتضمن التحديد مادة محمية. اختر مواد متاحة.'));
  const primary = next.has(target.id) ? target : picked.at(-1);
  batchIds = next.size > 1 ? next : new Set();
  batchAnchor = next.has(anchor) ? anchor : primary.id;
  if (primary.id !== selected) choose(primary.id, false, true);
  else render();
  focusSelected();
}
$('clearBatch').onclick = () => {
  clearBatch();
  render();
  focusSelected();
};
function visibleItem() {
  const r = selectedRow();
  return view === 'list' && r && matchesSearch(r) ? r : undefined;
}
// Locate without changing the operator's selection, filters, preview or transport.
const findTargets = {findLive:()=>stage.currentId, findCued:()=>stage.cueId, findSelected:()=>selected};
let clearLocate;
for (const [id,target] of Object.entries(findTargets)) {
  $(id).onclick = () => {
    const key=target(), item=row(key);
    if (!item || view!=='list') return;
    const owner=state.lists.find(list=>list.rows.includes(item));
    if (owner!==active()) return say(t('المادة في قائمة أخرى')+' · '+owner.title);
    const el=Array.from(rows.rows).find(tr=>tr.dataset.id===key);
    if (!el) return say(t('المادة مخفية بالتصفية. أزل الفلتر لإظهارها.'));
    clearTimeout(clearLocate);
    rows.querySelector('.located')?.classList.remove('located');
    el.classList.add('located');
    const list=$('list'), head=$('grid').tHead.offsetHeight;
    list.scrollTop+=el.getBoundingClientRect().top-list.getBoundingClientRect().top
      -Math.max(head,(list.clientHeight+head-el.offsetHeight)/2);
    clearLocate=setTimeout(()=>el.classList.remove('located'),1600);
  };
}
const renderLoopTools=setupRanges({active,selectedRow,selectedBatch,clearBatch,audit,
  stage:()=>stage,option,dialog,problem,modal,command,say,choose,change,
  busy:list=>list!==active() || importing || !!job || requestingPlan || heldList() || loopBusy(list) ||
    stage.taking || list.rows.some(itemReserved)});
let endTarget, revealing=false;
const cachedOriginal=r=>r.originalCached || (r.digest && !r.originalSrc);
async function revealItem(r) {
  if (revealing || !r.src || visibleItem()!==r) return;
  revealing=true;
  renderItemTools();
  try {
    const result=await api.reveal(active().id,r.id);
    if (result==='shown') say(cachedOriginal(r)
      ? t('طُلب تحديد النسخة المحلية في المستكشف. لا يوجد رابط مستقل للملف الأصلي.')
      : t('طُلب تحديد الملف الأصلي في المستكشف.'));
    else if (result==='offline') say(t('تحقّق من اتصال قرص الشبكة وتعيينه الصحيح ثم أعد المحاولة.'));
    else if (result==='missing') say(cachedOriginal(r)
      ? t('النسخة المحلية غير متاحة. أعد تنزيلها أو اربط ملفًا آخر.')
      : t('الملف الأصلي غير متاح. أعده إلى موضعه أو اربط ملفًا آخر.'));
    else if (result==='stale') say(t('تحقّق من حفظ القائمة ثم حدّد المادة مجددًا.'));
    else throw Error();
  } catch { say(t('تعذّر تحديد الملف في المستكشف. تحقّق من صلاحيّات القراءة.')); }
  finally { revealing=false; renderItemTools(); }
}
function renderItemTools() {
  const tools = $('itemTools'), list = active().rows;
  $('quickBar').hidden = tools.hidden = view !== 'list' || !list.length;
  const batch = selectedBatch();
  $('batchTools').hidden = !batch.length;
  $('quickBar').classList.toggle('batch', !!batch.length);
  $('batchCount').textContent = String(batch.length);
  consoleMix?.selection();
  renderLoopTools();
  if (tools.hidden) return;
  for (const [id,target] of Object.entries(findTargets)) $(id).disabled=!row(target());
  const r = visibleItem(), index = list.indexOf(r);
  const busy = !!batch.length || !r || itemReserved(r) || !!job || importing;
  const [tone, label] = r ? status(r) : ['', ''];
  const title = r ? r.title : t('اختر مادة من نتائج البحث');
  $('itemTitle').title = title;
  $('itemTitle').textContent = title;
  $('itemNumber').textContent = r ? String(index + 1).padStart(2, '0') : '';
  $('itemState').textContent = label;
  $('itemState').className = 'status ' + tone;
  $('itemLinkLabel').textContent = r?.src && !r.missing ? t('استبدال الملف') : t('ربط ملف');
  $('itemLink').title = $('itemLinkLabel').textContent;
  $('itemLink').setAttribute('aria-label',$('itemLinkLabel').textContent);
  const reveal=$('itemReveal');
  reveal.disabled=!!batch.length || !r?.src || revealing || importing || !!job || typeof api.reveal!=='function';
  reveal.title=!r ? t('اختر مادة من نتائج البحث') : !r.src ? t('اربط ملفًا محليًا أولًا.')
    : cachedOriginal(r) ? t('إظهار النسخة المحلية في مستكشف Windows') : t('إظهار الملف الأصلي في مستكشف Windows');
  reveal.setAttribute('aria-label',reveal.title);
  const end=$('itemEnd');
  if (end.dataset.language!==language) {
    end.innerHTML=Object.entries(endNames).map(([v,n])=>option(v,n)).join('');
    end.dataset.language=language;
  }
  const loop=loopIndex(active())?.get(r?.id);
  end.value=loop ? loopEnd(loop) : r?.end || '';
  end.disabled=busy || !!loop;
  $('itemToggle').textContent = r?.disabled ? t('إعادة التفعيل') : t('تعطيل');
  $('itemToggle').title = r?.disabled ? t('إعادة المادة إلى تسلسل التشغيل.') : t('تخطّي المادة في التشغيل مع إبقائها في القائمة.');
  $('itemToggle').classList.toggle('restore', !!r?.disabled);
  $('itemPrepare').disabled = busy || !canTranscode(r);
  $('itemEdit').disabled = $('itemLink').disabled = $('itemRemove').disabled = $('itemToggle').disabled = busy;
  if (loop) {
    $('itemToggle').disabled=$('itemRemove').disabled=true;
    $('itemToggle').title=$('itemRemove').title=t('فك التكرار قبل تعطيل هذه المادة أو إزالتها.');
  } else $('itemRemove').title=t('إزالة من قائمة التشغيل فقط. يبقى الملف على الجهاز.');
  for (const [id, step, label] of [
    ['itemUp', -1, batch.length ? t('نقل المحدّد لأعلى') : t('نقل لأعلى')],
    ['itemDown', 1, batch.length ? t('نقل المحدّد لأسفل') : t('نقل لأسفل')],
  ]) {
    $(id).title = label;
    $(id).setAttribute('aria-label', label);
    $(id).disabled = batch.length ? !batchOrder(step) : busy || !canMove(index, index + step);
  }
}
const tabViews=new WeakMap();
const tabStrip=$('listTabs');
const tabTitle=list=>list.defaultName?t('قائمة البث'):list.title;
function renderTabs() {
  const lists=state.lists;
  const items=tabStrip.children;
  // Keep the same controls under the pointer while the running item changes.
  const refresh=items.length!==lists.length || lists.some((list,i)=>
    items[i].dataset.list!==list.id || items[i].title!==tabTitle(list) || items[i].lang!==language);
  if (refresh) {
    $('lists').innerHTML=lists.map(l=>option(l.id,l.defaultName?t('قائمة التشغيل ')+'1':l.title)).join('');
    tabStrip.innerHTML=lists.map(list=>'<button role="tab" lang="'+language+'" aria-controls="list" data-list="'+
      esc(list.id)+'" title="'+esc(tabTitle(list))+'">'+icon(list.bulletin?'ListVideo':'RadioTower')+
      '<span dir="auto" class="clip">'+esc(tabTitle(list))+'</span><b dir="ltr" hidden>PGM</b><b dir="ltr" hidden>CUE</b></button>').join('');
  }
  $('lists').value=state.activeId;
  for (const [i,list] of lists.entries()) {
    const tab=items[i], on=list.id===state.activeId;
    const changed=on && tab.getAttribute('aria-selected')!=='true';
    tab.setAttribute('aria-selected',String(on));
    tab.tabIndex=on?0:-1;
    const [pgm,cue]=tab.querySelectorAll('b');
    pgm.hidden=!stage.currentId || !list.rows.some(r=>r.id===stage.currentId);
    cue.hidden=!stage.cueId || !list.rows.some(r=>r.id===stage.cueId);
    if (changed) tab.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  $('tabBar').hidden=view!=='list';
}
tabStrip.onclick=e=>{
  const tab=e.target.closest('[role=tab]');
  if (tab && tab.dataset.list!==state.activeId) switchList(tab.dataset.list);
};
tabStrip.onkeydown=e=>{
  if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
  e.preventDefault();
  const n=state.lists.length;
  const delta=(e.key==='ArrowRight'?1:-1)*(language==='ar'?-1:1);
  const i=e.key==='Home'?0:e.key==='End'?n-1:(state.lists.indexOf(active())+delta+n)%n;
  switchList(state.lists[i].id);
  tabStrip.children[i].focus();
};
function render() {
  renderTabs();
  const list = active(), q = hasFilters(), visible = list.rows.filter(matchesSearch);
  $('clearSearch').hidden=!$('query').value;
  $('searchCount').hidden=!q;
  $('searchCount').value=q ? visible.length+'/'+list.rows.length : '';
  if (q || view !== 'list' || (batchIds.size && !selectedBatch().length)) clearBatch();
  const multiple = batchIds.size > 1;
  const loops=loopIndex(list);
  const filters = itemTags.filter(({key}) => tagFilters[key]);
  const filterButton = $('itemFilter');
  filterButton.hidden = view === 'plan' || !list.rows.length;
  filterButton.classList.toggle('active', !!filters.length);
  filterButton.querySelector('span').textContent = filters.length || '';
  filterButton.title = [t('المجموعات والتصفية'), ...filters.map(({key, label}) => label() + ' · ' + tagFilters[key])].join(' — ');
  filterButton.setAttribute('aria-label', filterButton.title);
  const gaps = list.rows.filter((r) => !r.disabled && !playable(r)).length;
  const total = totals(list.rows,loops);
  $('counts').textContent =
    t('المواد ') +
    list.rows.length +
    ' · ' +
    (total===Infinity ? '∞' : duration(total)) +
    (gaps ? t(' · غير جاهز ') + gaps : '');
  $('empty').hidden = list.rows.length > 0;
  $('grid').hidden = !visible.length;
  $('notFound').hidden = !list.rows.length || visible.length > 0;
  $('downloads').hidden = !list.rows.some((r) => (!r.src || r.missing) && r.downloadable);
  $('downloads').disabled = $('open').disabled = !!job || heldList() || loopBusy(list);
  const positions = q ? new Map(list.rows.map((r,i)=>[r,i])) : undefined;
  $('rows').innerHTML = visible
    .map((r, position) => {
      const [tone, label] = status(r),
        i = positions?.get(r) ?? position;
      const cue = r.id === stage.cueId && !live(r) && ['ready','loading','error'].includes(stage.cueState)
        ? stage.cueState : '';
      const cueAttrs = cue ? ' data-cue="' + cue + '" aria-description="' +
        esc(cue === 'ready' ? label : 'CUE · ' + label) + '"' : '';
      const picked = batchIds.has(r.id), edit = locked(r);
      const loop=loops?.get(r.id);
      const up = !multiple && canMove(i, i - 1, loops), down = !multiple && canMove(i, i + 1, loops);
      const draggable = multiple ? picked && !itemReserved(r) && !stage.taking && !job && !importing : up || down;
      const tool =
        r.downloadable && (!r.src || r.missing)
          ? action('fetch', 'CloudDownload', t('تنزيل من مدار'))
          : action('link', 'Link2', t('ربط ملف'));
      return (
        '<tr data-id="' +
        esc(r.id) +
        '" tabindex="0"' + cueAttrs + ' aria-selected="' +
        (picked || selected === r.id) +
        '" class="' +
        tone + (picked ? ' batch' : '') +
        '" draggable="' +
        draggable +
        '"><td class="digits" title="' + (draggable ? t('اسحب لتغيير ترتيب المادة') + ' · ' : '') + batchHelp() + '">' +
        String(i + 1).padStart(2, '0') +
        '</td>' +
        '<td title="' +
        esc(titleHint(r)) +
        '"><div class="inline"><i>' +
        icon(kinds[r.kind]) +
        '</i>'+loopMark(loop)+(r.scene?'<bdi class="fxTag">DVE</bdi>':'')+
        (r.transition?'<bdi class="fxTag">'+(r.transition.kind==='dip'?'DIP':r.transition.kind==='dissolve'?'MIX':'AF')+'</bdi>':'')+(r.notes?.length ? action('notes','StickyNote',t('ملاحظات المادة')) : '')+'<span dir="auto">' +
        esc(r.title) +
        '</span>' + tagBadges(r) + '</div></td>' +
        '<td title="' + esc(label) + '"><span class="status ' +
        tone +
        '">' +
        label +
        '</span></td>' +
        (live(r) && Number.isFinite(stage.currentOut)
          ? [stage.currentIn ?? r.inSec,stage.currentOut,stage.currentOut-(stage.currentIn ?? r.inSec)]
          : [r.inSec, r.outSec, length(r)])
          .map((t) => {
            const text=Number.isFinite(t) ? duration(t,true) : '—';
            return '<td class="digits'+(text.length>8?' hours':'')+'" title="'+text+'">'+text+'</td>';
          })
          .join('') +
        '<td><select aria-label="' + t('نهاية المادة ') +
        (i + 1) +
        '" ' +
        (edit || multiple || loop ? 'disabled' : '') +
        '>' +
        Object.entries(endNames)
          .map(([v, n]) => option(v, n, v === (loop ? loopEnd(loop) : r.end)))
          .join('') +
        '</select></td>' +
        '<td class="airTimes" data-field="times"><span></span><span></span></td>' +
        '<td>' +
        (multiple ? '' : r.error && canTranscode(r)
          ? action('prepare', 'RefreshCw', t('تهيئة نسخة محلية للتشغيل مع إبقاء الملف الأصلي.'), !!job || importing)
          : '<button data-act="cue" class="stage" ' + (!playable(r) ? 'disabled' : '') + '>CUE</button>') +
        ' ' +
        (multiple ? '' : edit
          ? icon('LockKeyhole')
          : tool +
            action('edit', 'Pencil', t('تعديل المادة')) +
            action('up', 'ChevronUp', t('نقل لأعلى'), !up) +
            action('down', 'ChevronDown', t('نقل لأسفل'), !down)) +
        '</td></tr>'
      );
    })
    .join('');
  observeTimings();
  columns.refresh();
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
  $('cue').disabled = multiple || !playable(s) || !matchesSearch(s) || framing.active();
  $('trim').disabled = multiple || !s || !matchesSearch(s) || (live(s) ? !stage.mayTrimLive : locked(s));
  cutter.refresh();
  itemNotes.refresh();
  framing.refresh();
  renderItemTools();
  if (view === 'plan') renderPlan();
  if (view === 'mix') draft();
}
function change(list = active()) {
  // An explicit cue is a promise about a particular cut. Invalidate stale edits.
  if (stage.scheduledTail || stage.currentRange || stage.cueRange) {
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
const still = $('still');
const framing=setupFraming({
  selected:selectedRow,preview,still,say,changed:()=>popout.refresh(),
  toggle:()=>{ render(); },
  blocked:r=>itemReserved(r) || requestingPlan || !!batchIds.size || !matchesSearch(r),
  beforeEdit(){
    if (cutter.pending()) return false;
    cutter.leave(true);
    return true;
  },
  save(r) {
    audit('item.edit',r.id);
    change();
  },
});
const popout=setupPreviewWindow({api,preview,still,selected:selectedRow,settings:framing.settings,button:$('popPreview'),say});
const itemNotes=setupItemNotes({dialog,modal,preview,selected:selectedRow,active,render,persist,icon,say,
  seek(r,time) {
    if (r!==selectedRow()) return;
    if (cutter.active()) return cutter.seek(time);
    preview.pause();
    preview.currentTime=time;
    $('scrub').value=time;
  },
});
let autoOpened=false;
$('autoPreview').onchange=()=>{
  state.previewOnTrim=$('autoPreview').checked;
  persist();
  if (state.previewOnTrim) autoOpened=popout.open() || autoOpened;
  else if (autoOpened) { popout.close(true);autoOpened=false; }
};
const cutter=setupTrim({preview,selected:selectedRow,stage:()=>stage,
  onTrim(item) {
    if (!item) {
      if (autoOpened) popout.close(true);
      autoOpened=false;
      return;
    }
    framing.leave();
    $('autoPreviewLabel').hidden=item.kind!=='video' || !api.previewWindow;
    $('autoPreview').checked=state.previewOnTrim!==false;
    if (!$('autoPreviewLabel').hidden && $('autoPreview').checked) autoOpened=popout.open();
  },
  blocked:r=>locked(r) || pendingCue?.id===r.id || requestingPlan || !!batchIds.size,
  send:cmd=>api.command(cmd),icon,say,
  save(r,start,end) {
    unlinkCue(r);
    r.inSec=start;
    r.outSec=end;
    audit('item.trim',r.id,{inSec:start,outSec:end});
    change();
    choose(r.id);
  }});
let previewStream;
function choose(id, scroll = false, keepBatch = false, restoreTime) {
  cutter.leave();
  framing.leave();
  if (!keepBatch) clearBatch();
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
  $('pvTime').textContent = duration(0);
  $('pvDuration').textContent = playable(r) ? duration(length(r),true) : '—';
  $('scrub').disabled = $('previewPlay').disabled = !playable(r) || r.kind === 'image';
  if (playable(r)) {
    if (r.kind === 'image') {
      $('still').src = r.src;
      $('still').hidden = false;
    } else {
      const start=Number.isFinite(restoreTime)?Math.max(r.inSec,Math.min(r.outSec,restoreTime)):r.inSec;
      if (r.avi) {
        previewStream = new AbortController();
        attachAvi(preview,r.src,r.avi,start,previewStream.signal);
      } else preview.src = r.src;
      preview.hidden = r.kind !== 'video';
      preview.currentTime = start;
      $('scrub').min = r.inSec;
      $('scrub').max = r.outSec;
      $('scrub').value = start;
    }
    $('previewBlank').hidden = r.kind !== 'audio';
  }
  framing.paint();
  render();
  if (scroll) document.querySelector('tr[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
}
preview.onplay = () => ($('previewPlay').innerHTML = icon('Pause'));
preview.onpause = () => ($('previewPlay').innerHTML = icon('Play'));
preview.onerror = () => {
  if (preview.getAttribute('src')) say(t('لا يمكن معاينة الملف. راجع ربط المادة أو تهيئتها.'));
};
preview.ontimeupdate = () => {
  if (cutter.active()) return cutter.tickPreview();
  const s = selectedRow();
  if (!s || !preview.getAttribute('src')) return;
  if (preview.currentTime >= s.outSec) preview.pause();
  $('scrub').value = preview.currentTime;
  $('pvTime').textContent = duration(preview.currentTime-s.inSec, true);
};
$('previewPlay').onclick = () => {
  if (cutter.active()) return cutter.playback();
  if (!preview.paused) return preview.pause();
  if (preview.currentTime >= selectedRow().outSec - 0.01) preview.currentTime = selectedRow().inSec;
  preview.play().catch(() => say(t('تعذّرت قراءة الملف.')));
};
$('scrub').oninput = () => {
  if (cutter.active()) return cutter.seek(Number($('scrub').value));
  preview.currentTime = Number($('scrub').value);
};
function cueControls(cue = row(stage.cueId)) {
  const ready = $('ready'), auto = $('autoTake');
  const loaded = !pendingCue && stage.cueState === 'ready' && !!stage.cueToken;
  setText(ready,pendingCue ? t('جارٍ التجهيز') + ' · ' + pendingCue.title :
    cue ? (stage.cueState === 'ready' ? 'CUE' : status(cue)[1]) + ' · ' + cue.title : t('لا توجد مادة مجهّزة'));
  if (ready.title!==ready.textContent) ready.title = ready.textContent;
  ready.classList.toggle('good', loaded);
  $('take').disabled = !cue || !loaded || !!stage.mixer?.detached || !!stage.mixer?.moving;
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
    time = current ? s.position - (s.currentIn ?? current.inSec) : 0;
  const airLength=current ? (s.currentOut ?? current.outSec)-(s.currentIn ?? current.inSec) : 0;
  cutter.received(s);
  $('trimLive').hidden=!current || current.kind==='image';
  $('trimLive').disabled=!s.mayTrimLive || cutter.pending();
  if (current && selected===s.currentId)
    $('trim').disabled=!s.mayTrimLive || !!batchIds.size || !matchesSearch(current);
  const onMixer=s.mixer?.owned;
  setText($('current'),onMixer ? s.mixer.active || t('المازج') : current?.title || t('لا توجد مادة جارية'));
  setText($('pgmFlag'),onMixer || s.state==='playing' ? 'ON AIR' : 'PGM');
  setText($('pgmStatus'),s.mixer?.lost ? t('إشارة مفقودة') :
    onMixer ? t('المازج') : modes[s.state] || t('الاتصال بالمحرّك منقطع'));
  $('pgm').classList.toggle('active', !!current||!!onMixer);
  const left = current ? Math.max(0,(s.currentOut ?? current.outSec)-s.position) : 0;
  setText($('remaining'),s.mixer?.detached?'LIVE':duration(left,true));
  $('remaining').classList.toggle('hours',$('remaining').textContent.length>8);
  $('timeLeftLabel').hidden = !current;
  $('remaining').classList.toggle('warn', !!current && left <= 10 && left > 5);
  $('remaining').classList.toggle('critical', !!current && left <= 5);
  setText($('airDuration'),current ? duration(airLength,true) : '—');
  $('played').value = airLength>0 ? time/airLength : 0;
  setText($('elapsed'),duration(time, true));
  $('blank').hidden = !!s.thumbnail;
  $('confidence').hidden = !s.thumbnail;
  if (s.thumbnail && before.thumbnail!==s.thumbnail) $('confidence').src = s.thumbnail;
  cueControls(cue);
  for (const [i, name] of ['left', 'right'].entries()) {
    const db = s.meters?.[i] ?? -72;
    $(name).value = Math.max(0, 60 + db);
    $(name).title = (i ? 'R ' : 'L ') + (db <= -60 ? '−∞' : db.toFixed(1)) + ' dBFS';
  }
  $('pause').disabled = !!s.mixer?.detached || !['playing', 'paused'].includes(s.state);
  setGlyph($('pause'),s.state === 'paused' ? 'Play' : 'Pause');
  setGlyph($('mute'),s.muted ? 'VolumeX' : 'Volume2');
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
  setText($('overlay'),s.mix?.overlay?.visible ? t('تحديث الشارة') : t('إظهار الشارة'));
  if (s.message && s.message !== before.message) say(t(s.message));
  // Follow automatic preparation only when the operator is still looking at
  // the shot just taken. Don't interrupt preview of a different clip or list.
  if (
    cue &&
    s.cueAuto &&
    s.cueId !== before.cueId &&
    current?.id === selected &&
    !cutter.active() &&
    !framing.active() &&
    !batchIds.size &&
    active().rows.includes(cue) &&
    !modal.open &&
    view === 'list' &&
    !hasFilters()
  )
    choose(cue.id, true);
  if (
    s.mixer?.moving!==before.mixer?.moving ||
    s.mixer?.detached!==before.mixer?.detached ||
    s.currentId !== before.currentId ||
    s.currentOut !== before.currentOut ||
    s.state !== before.state ||
    s.cueId !== before.cueId ||
    s.cueState !== before.cueState ||
    s.taking !== before.taking ||
    s.autoTake !== before.autoTake ||
    s.currentRange?.pass!==before.currentRange?.pass ||
    s.currentRange?.exiting!==before.currentRange?.exiting ||
    s.currentRange?.id!==before.currentRange?.id || s.cueRange?.id!==before.cueRange?.id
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
function clearSearch() {
  $('query').value='';
  render();
  $('query').focus();
}
$('clearSearch').onclick=clearSearch;
$('query').onkeydown=e=>{
  if (e.isComposing || !['Escape','Enter'].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key==='Escape') return clearSearch();
  const id=rows.rows[0]?.dataset.id;
  if (!id || !hasFilters()) return;
  if (selected!==id) choose(id);
  if (view==='list') $('findSelected').click();
};
// Groups are playlist metadata. Never insert display rows into the rundown,
// sort the queue, or change a prepared clip to edit its classification.
function playlistGroups(list) {
  const groups = new Map();
  const loops=loopIndex(list);
  list.rows.forEach((r, index) => {
    const name = tagValue(r, 'group');
    if (!name) return;
    if (!groups.has(name)) groups.set(name, { first:index, count:0, seconds:0, skipped:0, incomplete:0, items:[] });
    const group = groups.get(name);
    group.last = index;
    group.count++;
    if (r.disabled) return group.skipped++;
    group.items.push(r);
    if (playable(r)) {
      // Compute each group once after collecting all of its rows.
      if (loops?.has(r.id)) group.looped=true;
    }
    else group.incomplete++;
  });
  for(const group of groups.values())group.seconds=totals(group.items.filter(playable),loops,list.rows);
  return groups;
}
function refreshGroups(rows, now) {
  const panel = $('groupSummary');
  if (!modal.open || !panel || !rows) return;
  for (const field of panel.querySelectorAll('.groupTime')) {
    const group = panel.groups.get(field.dataset.name);
    if (!group || group.incomplete || group.looped || group.count !== group.last - group.first + 1) continue;
    const times = group.items.map(r => rows.get(r.id));
    const continuous = times.length && times.every((time,i) => Number.isFinite(time?.start) &&
      Number.isFinite(time?.end) && time.end > time.start && (!i || times[i-1].end === time.start));
    const label = continuous ? '≈' + clockTime(times[0].start, now) + ' – ' + clockTime(times.at(-1).end, now) : '';
    field.title = !label ? '' : stage.state === 'idle' && !plan.armed ? t('لو بدأت الآن') : t('توقيت تقديري');
    if (field.textContent !== label) field.textContent = label;
  }
}
function groupOverview([name, group]) {
  const title = esc(name);
  const counts = [t('المواد ') + group.count];
  if (group.skipped) counts.push(t('معطّلة') + ' ' + group.skipped);
  if (group.incomplete) counts.push(t('مدة غير مكتملة') + ' ' + group.incomplete);
  return '<div class="groupCard"><button type="button" class="groupOverview" data-group="' + title +
    '" title="' + t('عرض مواد المجموعة') + ' · ' + title + '"><bdi class="clip">' + title +
    '</bdi><bdi dir="ltr" class="groupDuration digits">' + (group.seconds===Infinity?'∞':duration(group.seconds, true)) +
    '</bdi><small class="' + (group.incomplete ? 'incomplete' : '') + '">' + counts.join(' · ') +
    '</small><bdi class="groupTime digits" dir="ltr" data-name="' + title + '"></bdi></button>' +
    '<button type="button" data-add="' + title + '" title="' + t('إدراج ملفات بعد آخر مادة في المجموعة') +
    '" aria-label="' + t('إضافة ملفات') + ' · ' + title + '">' + icon('ListPlus') + t('إضافة ملفات') + '</button></div>';
}
function groupManager(list) {
  const panel = $('groupSummary'), groups = panel.groups = playlistGroups(list);
  panel.innerHTML = [...groups].map(groupOverview).join('');
  const available = () => active() === list && !heldList() && !loopBusy(list) && !job && !importing;
  const changed = () => problem(t('تغيّرت حالة المواد. أعد فتح المجموعات وراجع اختيارك.'));
  panel.onclick = async event => {
    const button = event.target.closest('button');
    if (!button || active() !== list) return;
    if (button.dataset.group) {
      tagFilters = {group:button.dataset.group};
      $('query').value = '';
      modal.close();
      render();
      $('list').scrollTop = 0;
      return;
    }
    const name = button.dataset.add, group = groups.get(name);
    if (!group || !available()) return changed();
    const index = group.last + 1;
    if (!canInsert(index)) return problem(t('يتعذّر الإدراج هنا أثناء التشغيل أو التجهيز.'));
    const before = list.rows[index];
    const selection = await selectMedia();
    if (!modal.open || !panel.isConnected) return;
    if (!selection.files.length) return problem(selection.warning);
    if (!available() || !canInsert(index) || list.rows[index] !== before) return changed();
    modal.close();
    await insert(selection, null, before, name);
  };
  const details = $('groupPick');
  details.ontoggle = () => {
    if (!details.open || !details.isConnected || $('groupMembers').childElementCount) return;
    $('groupMembers').innerHTML = list.rows.map((r,index) => !matchesSearch(r) ? '' :
      '<label class="groupCheck"><input type="checkbox" value="' + index + '"' +
      (itemReserved(r) || !available() ? ' disabled' : '') + '><bdi class="digits">' +
      String(index+1).padStart(2,'0') + '</bdi><bdi class="clip">' + esc(r.title) +
      '</bdi><small class="clip">' + esc(tagValue(r,'group')) + '</small></label>').join('');
    $('checkMembers').checked = false;
  };
  $('checkMembers').onchange = e => {
    for (const input of $('groupMembers').querySelectorAll('input:enabled')) input.checked = e.target.checked;
  };
  $('groupMembers').onchange = () => {
    const inputs = [...$('groupMembers').querySelectorAll('input:enabled')];
    const checked = inputs.filter(input => input.checked).length;
    $('checkMembers').checked = !!checked && checked === inputs.length;
    $('checkMembers').indeterminate = checked > 0 && checked < inputs.length;
  };
  $('groupForm').onsubmit = e => {
    e.preventDefault();
    const values = [...$('groupMembers').querySelectorAll('input:checked')].map(input => list.rows[Number(input.value)]);
    if (!values.length) return problem(t('اختر المواد أولًا.'));
    const clear = e.submitter?.id === 'ungroup', name = $('groupName').value.trim();
    if (!clear && !name) return problem(t('أدخل اسم المجموعة.'));
    if (!available() || values.some(r => !r || itemReserved(r) || !matchesSearch(r))) return changed();
    for (const r of values) {
      if (clear) delete r.group;
      else r.group = name;
    }
    modal.close();
    persist();
    render();
    say(t('تجميع دون تغيير ترتيب التشغيل.'));
  };
  if (!groups.size) details.open = true;
  clock();
}
$('itemFilter').onclick = () => {
  const fields = itemTags.map(({key,label}) => '<label>' + label() + '<select id="filter-' + key + '">' +
    option('', t('عرض الكل'), !tagFilters[key]) + tagOptions(key) + '</select></label>').join('');
  dialog(t('المجموعات والتصفية'), '<div id="groupManager"><div id="groupSummary"></div>' +
    '<details id="groupPick"><summary>' + t('تجميع مواد من القائمة') + '</summary>' +
    '<form id="groupForm" class="form"><label>' + t('المجموعة') +
    '<input id="groupName" list="groupNames" dir="auto" maxlength="48" placeholder="' + t('اختر مجموعة أو أدخل اسمًا جديدًا') +
    '"><datalist id="groupNames">' + tagOptions('group') + '</datalist></label><label class="groupCheck">' +
    '<input type="checkbox" id="checkMembers">' + t('تحديد كل المواد المتاحة في العرض') + '</label>' +
    '<div id="groupMembers"></div><div class="line"><button class="primary" id="assignGroup">' + t('إسناد إلى المجموعة') +
    '</button><button id="ungroup">' + t('إخراج من المجموعة') + '</button></div></form></details></div>' +
    '<form class="form" id="filterForm"><div class="line">' + fields + '</div>' +
    '<small>' + t('التصفية تغيّر العرض فقط. يبقى ترتيب التشغيل كما هو.') + '</small><div class="line">' +
    btn('clearTags', 'X', t('مسح التصفية')) + '<div class="spacer"></div><button class="primary">' +
    t('تطبيق التصفية') + '</button></div></form>');
  groupManager(active());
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
  const previous=active(), list=state.lists.find(l=>l.id===id);
  if (!list || list===previous) return;
  if (previous) tabViews.set(previous,{selected,tagFilters,query:$('query').value,top:$('list').scrollTop,
    left:$('list').scrollLeft,time:preview.currentTime,src:selectedRow()?.src});
  const stored=tabViews.get(list);
  state.activeId = id;
  tagFilters = stored?.tagFilters || {};
  $('query').value = stored?.query || '';
  const target=list.rows.find(r=>r.id===stored?.selected) || list.rows.find(matchesSearch);
  choose(target?.id,false,false,stored && target?.src===stored.src?stored.time:undefined);
  $('list').scrollTop=stored?.top || 0;
  $('list').scrollLeft=stored?.left || 0;
  persist();
}
function showView(v) {
  if (v!==view) { cutter.leave();framing.leave(); }
  view = v;
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', b.dataset.view === v);
  for (const id of ['list', 'mix', 'plan']) $(id).hidden = id !== v;
  $('find').hidden = v === 'plan';
  $('columns').hidden = v !== 'list';
  $('rowScale').hidden = v !== 'list';
  consoleMix?.show(v==='mix');
  draft();
  render();
}
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => showView(b.dataset.view);
$('new').onclick = () => manageList(true);
$('addBulletin').onclick=()=>manageList(true,true);
$('editList').onclick = () => manageList(false);
function manageList(add,bulletin=false) {
  const list = active();
  dialog(
    add ? (bulletin?t('نشرة جديدة'):t('قائمة جديدة')) : t('إدارة قائمة التشغيل'),
    '<form class="form" id="listForm"><label>' + t('اسم القائمة') + '<input id="name" maxlength="96" required></label>'+
      (bulletin?'<small>'+t('يُفتح تبويب مستقل. استخدم CUE ثم TAKE عندما يحين دور النشرة.')+'</small>':'')+'<div class="line">' +
      (!add ? btn('remove', 'Trash2', t('حذف القائمة')) : '') +
      '<span class="spacer"></span><button class="primary">' + t('حفظ') + '</button></div></form>',
  );
  $('name').value = bulletin?t('نشرة')+' '+(1+state.lists.filter(l=>l.bulletin).length)
    :add ? t('قائمة التشغيل ') + (state.lists.length + 1) : list.title;
  $('name').select();
  $('listForm').onsubmit = (e) => {
    e.preventDefault();
    const name = $('name').value.trim();
    if (!name) return;
    if (add) {
      const l = freshList(name);
      if (bulletin) l.bulletin=true;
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
      draft.bulletin=true;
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
async function insert({ files, warning }, target, before, group) {
  if (!files.length) {
    if (warning) say(warning);
    return;
  }
  const list = active();
  if (loopBusy(list)) return say(t('يتعذّر الإدراج هنا أثناء التشغيل أو التجهيز.'));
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
      if (loopBusy(list)) {
        readError = t('يتعذّر الإدراج هنا أثناء التشغيل أو التجهيز.');
        say(readError);
        break;
      }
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
        if (!canInsert(index)) {
          say(t('تغيّر موضع الإدراج. راجع القائمة وأعد الإفلات.'));
          break;
        }
        const r = slot(group ? {group} : {}, info);
        first ??= r;
        list.rows.splice(index, 0, r);
      }
      if (i % 10 === 9) change();
    }
    if (first) {
      change(list);
      if (active() === list) {
        tagFilters = group ? {group} : {};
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
  // Network shares can return long after the native picker has closed.
  const list = active();
  const selection = await selectMedia();
  if (list !== active()) {
    if (selection.files.length) say(t('تغيّر التبويب. لم تُضف الملفات. أعد اختيارها في القائمة المطلوبة.'));
    return;
  }
  await insert(selection);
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
  if (stage.taking || heldList() || loopBusy(active()) || from < 0 || to >= list.length) return false;
  for (let i = from; i <= to; i++) {
    if (itemReserved(list[i])) return false;
  }
  return true;
}
function canInsert(index) {
  return !insideLoop(active(), index) && canShift(index, active().rows.length - 1);
}
function canMove(from, to, renderedRanges) {
  if (from === to || importing || job || hasFilters() ||
      !canShift(Math.min(from, to), Math.max(from, to))) return false;
  const list = active();
  if (!list.loops?.length) return true;
  // Painting the adjacent-arrow hints for every row must not build and
  // re-index a complete copy per button. Every move still validates on commit.
  if (renderedRanges && Math.abs(from - to) === 1)
    return !renderedRanges.has(list.rows[from].id) && !renderedRanges.has(list.rows[to].id);
  const next = list.rows.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return loopOrderAllowed(list, next);
}
// Arrows move each run one slot, retaining gaps. Dropping packs the picked
// items at one insertion point, always in playlist order, not click order.
function batchOrder(step, insertion) {
  if (job || importing) return;
  const picked = selectedBatch(), list = active(), items = list.rows;
  if (!picked.length) return;
  const first = items.indexOf(picked[0]), last = items.indexOf(picked.at(-1));
  let next;
  if (step) {
    if (!canShift(Math.min(first, first + step), Math.max(last, last + step))) return;
    next = items.slice();
    for (let i = step < 0 ? first : last; i >= first && i <= last; i -= step) {
      if (batchIds.has(items[i].id)) [next[i], next[i+step]] = [next[i+step], next[i]];
    }
  } else {
    if (!Number.isInteger(insertion) || insertion < 0 || insertion > items.length ||
        !canShift(Math.min(first, insertion), Math.max(last, insertion-1))) return;
    const rest = r => !batchIds.has(r.id);
    next = [...items.slice(0, insertion).filter(rest), ...picked, ...items.slice(insertion).filter(rest)];
    if (next.every((r,i) => r === items[i])) return;
  }
  if (loopOrderAllowed(list, next)) return next;
}
function moveBatch(step, insertion, control) {
  if (modal.open) return;
  const next = batchOrder(step, insertion);
  if (!next) return;
  active().rows = next;
  audit('batch.move',active().id,{count:batchIds.size});
  change();
  focusSelected();
  if (control && !control.disabled) control.focus({preventScroll:true});
}
function move(r, to, button) {
  const items = active().rows, from = items.indexOf(r);
  if (batchIds.size || modal.open || !canMove(from, to)) return;
  items.splice(from, 1);
  items.splice(to, 0, r);
  audit('item.move',r.id,{from,to});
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
  if (!item || (batchIds.size && !batchIds.has(item.id))) return e.preventDefault();
  dragging = { node, list, item, selection:batchIds, token: crypto.randomUUID() };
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
  if (!files && (!dragging || !dragging.node.isConnected || dragging.list !== list || dragging.selection !== batchIds ||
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
  if (batchIds.size) {
    if (batchOrder(0, index)) return { node, side, index, effect: 'move' };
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
    if (e.dataTransfer.getData(rowType) !== source.token) return;
    if (batchIds.size) moveBatch(0, target.index);
    else move(source.item, target.to);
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
function changeEnd(r,value) {
  if (!r || locked(r) || loopIndex(active())?.has(r.id) || !Object.hasOwn(endNames,value) || r.end===value) return;
  unlinkCue(r);
  r.end = value;
  audit('item.end',r.id,{end:value});
  change();
}
rows.onchange = (e) => changeEnd(row(e.target.closest('tr')?.dataset.id),e.target.value);
$('itemEnd').onpointerdown = $('itemEnd').onfocus = () => { endTarget=visibleItem(); };
$('itemEnd').onchange = (event) => {
  const r=visibleItem();
  if (!r || r!==endTarget || itemReserved(r) || modal.open || importing || job) return renderItemTools();
  changeEnd(r,event.target.value);
};
rows.onclick = (e) => {
  const r = row(e.target.closest('tr')?.dataset.id);
  if (!r || e.target.closest('select')) return;
  const act = e.target.closest('button')?.dataset.act;
  if (act==='cue' && framing.active() && selected===r.id)
    return say(t('احفظ التحجيم أو ألغِه قبل التجهيز.'));
  if (act==='notes') {
    if (selectedRow()!==r) choose(r.id);
    return itemNotes.open(r);
  }
  if (!act && (e.ctrlKey || e.shiftKey)) return pickBatchItem(r, e);
  if (!act || act === 'cue') {
    choose(r.id);
    if (act) armRow(r.id);
    return;
  }
  return runItemAction(r, act);
};
let itemPress, batchPress;
$('itemTools').onpointerdown = () => { itemPress = visibleItem(); batchPress = batchIds; };
$('itemTools').onclick = (event) => {
  const control = event.target.closest('button'), r = visibleItem();
  if (!control || control.disabled || !r || modal.open || importing || job) return;
  // A transition may change the selection between pointer down and click.
  if (event.detail && (r !== itemPress || batchIds !== batchPress)) return;
  if (control.id==='itemReveal') return revealItem(r);
  if (itemReserved(r)) return;
  if (batchIds.size) {
    if (control === $('itemUp') || control === $('itemDown')) moveBatch(control === $('itemUp') ? -1 : 1, undefined, control);
    return;
  }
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
    if (!active().rows.includes(r)) return;
    if (control && (visibleItem() !== r || itemReserved(r))) return;
    if (matchesSearch(r)) await insert(selection, r);
  }
  if (act === 'prepare' && canTranscode(r)) prepare([r], 'prepare');
  if (act === 'fetch') prepare([r], 'fetch');
  if (act === 'edit') editRow(r);
  if (act === 'toggle' && !itemReserved(r) && !loopIndex(active())?.has(r.id)) {
    r.disabled = !r.disabled;
    audit(r.disabled?'item.disable':'item.enable',r.id);
    change();
    choose(r.id);
  }
  if (act === 'remove') removeRow(r);
}
function removeRow(r) {
  const list = active(), visible = list.rows.filter(matchesSearch), index = visible.indexOf(r);
  if (index < 0 || itemReserved(r) || loopIndex(list)?.has(r.id)) return;
  list.rows = list.rows.filter((m) => m !== r);
  audit('item.remove',r.id);
  // A removed first row must never silently retarget a bounded schedule.
  state.events = state.events.filter((e) => e.rowId !== r.id || e.scope === 'single' || e.scope === 'range');
  if (modal.open) modal.close();
  change();
  choose((visible[index + 1] || visible[index - 1])?.id);
  say(t('أزيل الصف من القائمة. بقي الملف على الجهاز.'));
}
$('trim').onclick=()=>{
  const item=selectedRow();
  if (!item || cutter.pending()) return;
  if (!playable(item) || item.kind==='image') return editRow(item);
  if (cutter.active()) return $('cutCancel').click();
  cutter.open(item,live(item));
};
$('trimLive').onclick=()=>{
  const item=row(stage.currentId);
  if (!item || !stage.mayTrimLive || cutter.pending()) return;
  const list=state.lists.find(list=>list.rows.includes(item));
  if (!list) return;
  if (view!=='list') showView('list');
  if (active()!==list) switchList(list.id);
  choose(item.id,true);
  cutter.open(item,true);
};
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
    audit('item.edit',r.id,{inSec:r.inSec,outSec:r.outSec});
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
  $('deleteRow').disabled = itemReserved(r) || !!loopIndex(active())?.has(r.id);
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
      // A range may have been prepared while the cache job was running.
      // Keep its exact source and marks rather than invalidating its cue.
      if (loopBusy(owner)) {
        failure = t('المادة محجوزة للتشغيل.');
        break;
      }
      if (info.error && playable(r)) {
        failure = t('فشلت تهيئة الملف. بقيت النسخة السابقة.');
        break;
      }
      const was = playable(r),
        start = r.inSec,
        end = r.outSec;
      unlinkCue(r);
      Object.assign(r, slot(r, info, { action, digest: result.digest }));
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
          list.bulletin=chosen.kind==='bulletin';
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
  $('direct').disabled = !!stage.mixer?.detached || !!stage.mixer?.moving || !playable(selectedRow()) || !matchesSearch(selectedRow());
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
  if (!scope || scope === 'playlist') {
    const loops=rows.filter(r=>r.range?.index===0);
    return [label(0),...loops.map(r=>t('نطاق التكرار')+' · '+r.title+' × '+(r.range.count||'∞'))].join(' · ');
  }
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

const routeNames = { get test() {return t('اختبار محلي');}, get ndiTest(){return t('NDI · اختبار');}, ndi: 'NDI', srt: 'SRT', rtmps: 'RTMPS', rtmp: 'RTMP', decklink: 'DeckLink SDI' };
function wire(s) {
  const before = output.state;
  output = s;
  const running = ['starting', 'sending'].includes(s.state);
  const ndi = running && (s.mode === 'ndi' || s.mode === 'ndiTest');
  const network = running && ['srt','rtmp','rtmps'].includes(s.mode);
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
        (ndi || network ? ' — ' + verify : '')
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
    '<p><bdi dir="ltr">1920 × 1080 · 25p · Stereo 48 kHz</bdi></p><div id="routeStatus"></div>' +
      btn('endRoute', 'CircleStop', t('إيقاف المرسل')) +
      '<form class="form" id="routeForm" autocomplete="off"><p>' + t('جارٍ فحص المتطلبات…') + '</p></form>',
  );
  const form = $('routeForm');
  $('endRoute').onclick = () => api.transport({ action: 'stop' });
  wire(output);
  const caps = await api.transport({ action: 'inspect' });
  if (!form.isConnected || !modal.open) return;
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
    '<div class="line" id="caller" hidden><label>IPv4<input id="host" required dir="ltr" placeholder="' + t('عنوان المستقبل') + '"></label><label>' + t('المنفذ') + '<input id="port" type="number" dir="ltr" required value="9000" min="1" max="65535"></label></div>' +
    '<div class="line" id="srtOptions" hidden><label>'+t('التأخير بالمللي ثانية')+'<input id="srtLatency" dir="ltr" required type="number" value="250" min="20" max="5000"></label>'+
    '<label>'+t('تشفير SRT')+'<select id="srtCipher"><option value="none">'+t('دون تشفير')+'</option><option value="aes">AES-256</option></select></label></div>'+
    '<label id="publishServer" hidden>'+t('عنوان الخادم دون مفتاح البث')+'<input id="rtmpServer" dir="ltr" required spellcheck="false" maxlength="380"></label>'+
    '<label id="publishKey" hidden><span id="keyName"></span><input id="routeSecret" dir="ltr" type="password" autocomplete="new-password" required spellcheck="false"></label>'+
    '<select id="device" hidden aria-label="' + t('بطاقة الإخراج') + '">' +
    caps.devices.map((d) => option(d, d, false)).join('') +
    '</select><p id="info"></p><button id="send" class="primary">' + t('بدء الاختبار') + '</button>';
  const secret=$('routeSecret');
  modal.addEventListener('close',()=>{secret.value=''},{once:true});
  $('dest').onchange = $('srtCipher').onchange = () => {
    const d = $('dest').value;
    const rtmp=d==='rtmps'||d==='rtmp';
    const encrypted=d==='srt'&&$('srtCipher').value==='aes';
    $('caller').hidden = $('srtOptions').hidden = d !== 'srt';
    for(const id of ['host','port','srtLatency','srtCipher'])$(id).disabled=d!=='srt';
    $('publishServer').hidden=$('rtmpServer').disabled=!rtmp;
    $('rtmpServer').placeholder=d+'://server.example/live';
    $('rtmpServer').value='';
    $('keyName').textContent=rtmp?t('مفتاح البث'):t('عبارة المرور من 10 إلى 79 حرفًا');
    secret.value='';
    secret.minLength=rtmp?1:10;
    secret.maxLength=rtmp?768:79;
    $('publishKey').hidden=secret.disabled=!rtmp&&!encrypted;
    $('device').hidden = d !== 'decklink';
    $('info').textContent = {
      test: t('فك الصورة والصوت محليًا دون إرسال أو حفظ ملف.'),
      srt: encrypted?t('استخدم عبارة مرور المستقبل نفسها. لا يُحفظ المفتاح.'):t('SRT Caller غير مشفّر. استخدمه داخل شبكة موثوقة فقط.'),
      rtmp: t('RTMP غير مشفّر. استخدم RTMPS إن كان متاحًا.'),
      rtmps: t('اتصال مشفّر مع التحقق من شهادة الخادم. لا يُحفظ المفتاح.'),
      ndi: t('سيظهر المصدر على شبكة الاستوديو.'),
      ndiTest: t('مصدر مستقل باسم Madar TEST 105 في مجموعة MadarTEST105. يظهر على الشبكة ويتوقف تلقائيًا خلال أربع دقائق.'),
      decklink: t('تأكّد من تخصيص البطاقة وإعداد نمط 1080p25.'),
    }[d];
    $('send').textContent = d === 'test' ? t('بدء الاختبار المحلي') : t('بدء الإرسال عبر ') + routeNames[d];
  };
  $('dest').onchange();
  form.onkeydown=e=>{if(e.key==='Enter'&&e.target!==$('send')&&$('dest').value!=='test')e.preventDefault()};
  form.onsubmit = async (e) => {
    e.preventDefault();
    const b = $('send');
    if (b.disabled || !modal.open || form.hidden) return;
    const mode=$('dest').value;
    const network=mode==='srt'?{
      host:$('host').value.trim(),port:Number($('port').value),latency:Number($('srtLatency').value),
      encrypted:$('srtCipher').value==='aes',passphrase:secret.value,
    }:mode==='rtmps'||mode==='rtmp'?{server:$('rtmpServer').value.trim(),streamKey:secret.value}:{};
    secret.value='';
    b.disabled = true;
    try {
      wire(
        await api.transport({
          action: 'start',
          mode,...network,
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
$('logBtn').onclick = () => {
  const lines=state.log.map(e=>'<div class="entry"><bdi class="digits">'+dt(e.time)+'</bdi> · '+esc(e.text)+'</div>');
  dialog(t('آخر عمليات التشغيل'),
    (api.audit ? '<details id="audit"><summary>'+icon('ShieldCheck')+t('سجل التدقيق')+
      '<span id="auditStatus"></span></summary><form id="auditForm" class="form">'+
      '<div class="line"><label>'+t('حجم الملف بالميغابايت')+'<input id="auditSize" type="number" required dir="ltr" min="1" max="100"></label>'+
      '<label>'+t('مدة الاحتفاظ بالأيام')+'<input id="auditDays" type="number" required dir="ltr" min="1" max="365"></label></div>'+
      '<label class="auditArchive"><input type="checkbox" id="auditArchive">'+t('أرشفة السجلات السابقة وضغطها')+'</label>'+
      '<small id="auditHint"></small><small id="auditUsage"></small>'+
      '<div class="line">'+btn('auditOpen','FolderOpen',t('مجلد السجل'))+btn('auditRotate','RefreshCw',t('أرشفة الآن'))+
      '<span class="spacer"></span><button class="primary" id="auditSave">'+t('حفظ')+'</button></div></form></details>':'')+
      (lines.join('') || t('لم يبدأ التشغيل بعد.')));
  if (!api.audit) return;
  const panel=$('audit'), form=$('auditForm');
  const available=()=>modal.open && panel.isConnected;
  let busy=false, enabled=false;
  function hint() {
    $('auditHint').textContent=$('auditArchive').checked
      ? t('تُحذف ملفات التدقيق القديمة تلقائيًا بعد المدة المحددة، أو عند تجاوز 100 أرشيف أو 512 ميغابايت.')
      : t('دون الأرشفة يُستبدل ملف التدقيق يوميًا أو عند بلوغ الحجم المحدد. تبقى الأرشيفات السابقة حتى انتهاء مدتها.');
    $('auditRotate').disabled=busy || !enabled || !$('auditArchive').checked;
  }
  async function send(action,data) {
    if (busy) return;
    busy=true;
    for (const input of form.elements) input.disabled=true;
    try {
      const info=await api.audit(action,data);
      if (!available()) return;
      if (!info) throw Error();
      if (action==='open') return;
      if (!Number.isInteger(info.days)) throw Error();
      enabled=info.archive;
      if (action!=='rotate') {
        $('auditSize').value=info.sizeMB;
        $('auditDays').value=info.days;
        $('auditArchive').checked=enabled;
      }
      const size=n=>(n/1048576).toFixed(2)+' MiB';
      $('auditStatus').textContent=info.days+' '+t('يوم')+' · '+info.sizeMB+' MiB';
      $('auditUsage').textContent=t('الملف الجاري')+' '+size(info.bytes)+' · '+t('الأرشيفات')+' '+info.archives+' · '+size(info.archiveBytes);
      if (info.error || info.dropped) {
        panel.open=true;
        problem(t('تحقّق من مساحة السجل وصلاحية الكتابة.')+' '+(info.error||'')+' · '+t('أحداث لم تُحفظ')+' '+info.dropped);
      } else {
        problem('');
        if (action==='configure') $('auditStatus').textContent=t('حُفظت الإعدادات')+' · '+$('auditStatus').textContent;
      }
    } catch {
      if (available()) problem(t('تعذّر الوصول إلى سجل التدقيق المحلي.'));
    } finally {
      busy=false;
      if (available()) {
        for (const input of form.elements) input.disabled=false;
        hint();
      }
    }
  }
  $('auditArchive').onchange=hint;
  $('auditOpen').onclick=()=>send('open');
  $('auditRotate').onclick=()=>send('rotate');
  form.onsubmit=e=>{
    e.preventDefault();
    send('configure',{sizeMB:$('auditSize').valueAsNumber,days:$('auditDays').valueAsNumber,archive:$('auditArchive').checked});
  };
  send('info');
};
const desktopVersion = await api.appVersion?.();
$('shortcuts').onclick = () => {
  dialog(
    'Madar Playout ' + (desktopVersion || '') + ' · ' + t('اختصارات لوحة المفاتيح'),
    '<p>' + t('↑ و ↓ لاختيار مادة · Enter لتجهيزها') + '</p><p>' + batchHelp() + '</p><p>' + t('F9 لنقل المادة المجهّزة إلى البرنامج · مسافة لإيقاف مؤقت أو استئناف') + '</p><p>' + t('Ctrl + O لإضافة ملفات · Ctrl + F للبحث · Ctrl + Shift + X لإيقاف الكل وإلغاء الجدولة') + '</p>',
  );
  const offline = language === 'ar'
    ? 'للتدريب شغّل \u2066MadarPlayout.exe --training\u2069 أو افتح MadarTraining.cmd إن وُجد. تأكد من ظهور «تدريب محلي» قبل إضافة مادة ومراجعة المعاينة. زر × يخفي النافذة. قبل التحديث اختر «إنهاء البرنامج» من أيقونة مدار بجوار الساعة وأكّد الإنهاء.'
    : 'Run MadarPlayout.exe --training or open MadarTraining.cmd if included. Check for “Local training” before adding a clip and reviewing the preview. The × button hides the window. Before updating, choose Quit Playout from the tray icon and confirm.';
  const guide = document.createElement('p');
  guide.textContent = offline;
  $('content').append(guide);
  if (desktopVersion) {
    const image = new Image();
    image.src = 'assets/playout-help.png';
    image.alt = language === 'ar' ? 'قائمة تشغيل تجريبية ومعاينة المادة التالية' : 'Training playlist and preview of the next item';
    image.style.maxWidth = '100%';
    $('content').append(image);
  }
};
document.addEventListener('keydown', (e) => {
  if (!modal.open && e.code === 'F1' && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    $('shortcuts').click();
    return;
  }
  if (!modal.open && cutter.key(e)) {e.preventDefault();return;}
  if (e.ctrlKey && e.code === 'KeyS') {
    // Never allow Chromium's Save Page dialog to export the operator workspace.
    e.preventDefault();
    return;
  }
  if (e.ctrlKey && e.code==='KeyF' && !modal.open && !e.altKey && !e.metaKey) {
    e.preventDefault();
    if (view==='plan') showView('list');
    $('query').focus();
    $('query').select();
    return;
  }
  if (e.repeat || modal.open || e.altKey || e.metaKey || e.target.closest('input,textarea,select,[contenteditable]'))
    return;
  if (e.key === 'Escape' && batchIds.size) $('clearBatch').click();
  else if (e.ctrlKey && e.code === 'Space' && e.target.matches('#rows tr')) pickBatchItem(row(e.target.dataset.id), e);
  else if (e.ctrlKey) {
    if (e.code === 'KeyO') $('open').click();
    else if (e.shiftKey && e.code === 'KeyX') $('stop').click();
    else return;
  } else if (e.code === 'F9') $('take').click();
  else if (e.target.closest('button')) return;
  else if (e.code === 'Space') $('pause').click();
  else if (view === 'list' && e.key === 'Enter') $('cue').click();
  else if (view === 'list' && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
    const ids = [...rows.children].map((el) => el.dataset.id);
    const idx = ids.indexOf(selected);
    const id = ids[Math.max(0, Math.min(ids.length - 1, idx + (e.key === 'ArrowUp' ? -1 : 1)))];
    if (e.shiftKey) pickBatchItem(row(id), e);
    else choose(id, true);
  } else return;
  e.preventDefault();
});
// Keep focus, pointer targets and drag handles stable on every clock tick.
const timeCells = new Set();
const timeObserver = new IntersectionObserver(entries=>{
  for (const {target,isIntersecting} of entries) {
    if (isIntersecting && target.isConnected) timeCells.add(target);
    else timeCells.delete(target);
  }
  updateAirTimes(Date.now());
},{root:$('list'),rootMargin:'90px'});
function observeTimings() {
  timeObserver.disconnect();
  timeCells.clear();
  for (const cell of $('rows').querySelectorAll('.airTimes')) timeObserver.observe(cell);
}
function updateAirTimes(now) {
  const list = active();
  const planned = requestingPlan ? null : plan;
  const whatIf = !requestingPlan && !planned?.armed && stage.state === 'idle' && !stage.taking;
  const previewId = whatIf ? stage.cueId || list.rows.find(r=>!r.disabled)?.id : undefined;
  const {rows:times,finish} = rundownTiming({state,stage,plan:planned,now,list,previewId});
  const notes = {manual:t('ينتظر TAKE'),skipped:t('معطّلة'),gap:t('غير جاهز'),loop:t('تكرار'),paused:t('توقّف مؤقت')};
  const put = (el,value) => { if (el.textContent !== value) el.textContent = value; };
  const shortTime = value => clockTime(value,now).slice(-8);
  for (const cell of timeCells) {
    const value = times.get(cell.parentElement?.dataset.id);
    if (!value) continue;
    const {mode,start,end} = value;
    const known = Number.isFinite(start);
    const note = notes[mode] || '—';
    const prefix = mode === 'scheduled' ? '' : '≈';
    const startText = known ? prefix + shortTime(start) : note;
    const endText = Number.isFinite(end) ? shortTime(end) : note;
    if (cell.dataset.mode !== mode) cell.dataset.mode = mode;
    cell.toggleAttribute('data-note',!known);
    cell.children[0].toggleAttribute('data-time',known);
    cell.children[1].toggleAttribute('data-time',known && Number.isFinite(end));
    put(cell.children[0],startText);
    put(cell.children[1],known ? endText : '');
    const title = known ? (whatIf ? t('لو بدأت الآن') : mode === 'scheduled' ? t('موعد') : t('توقيت تقديري'))+
      ' · '+clockTime(start,now)+' – '+(Number.isFinite(end) ? clockTime(end,now) : note) : note;
    if (cell.title !== title) cell.title = title;
  }
  const info = times.get(selected);
  const entry = Number.isFinite(info?.start) && selected!==stage.currentId
    ? (whatIf ? t('لو بدأت الآن') : info.mode==='scheduled' ? t('موعد') : t('دخول ≈')) + ' ' + shortTime(info.start)
    : info && selected!==stage.currentId ? notes[info.mode] || '' : '';
  put($('previewEntry'),entry);
  put($('listFinishLabel'),t('نهاية القائمة'));
  put($('listFinishAt'),Number.isFinite(finish) ? '≈'+shortTime(finish) : '—');
  $('listFinish').title = Number.isFinite(finish)
    ? (whatIf ? t('لو بدأت الآن') : t('توقيت تقديري'))+' · '+clockTime(finish,now)
    : t('تتحدد النهاية بعد اكتمال مسار التشغيل.');
  if ($('groupSummary')) refreshGroups(times,now);
}
const clock = () => {
  const now = Date.now();
  const hint = playTiming({ state, stage, selected, plan:requestingPlan ? null : plan, now });
  const [label, help] = {
    start:[t('بدء المحدد ≈'),t('بدء المادة المحددة تقديريًا')],
    finish:[t('نهاية الحالية ≈'),t('نهاية المادة الجارية تقديريًا')],
    scheduled:[t('موعد'),t('موعد المادة المحددة في الجدول المفعّل')],
    protect:[t('مشروط'),t('يُتخطّى الموعد إذا كان المشغل مشغولًا')],
    cut:[t('موعد قطع'),t('موعد قطع مجدول قبل نهاية المسار')],
    manual:[t('يدوي')], loop:[t('تكرار')], paused:[t('توقّف مؤقت')],
  }[hint.mode];
  const time = hint.at ? clockTime(hint.at,now) : '—';
  const detail = [help || label, hint.id && row(hint.id)?.title, time].filter(Boolean).join(' · ');
  setText($('clock'),clockTime(now,now));
  $('clock').title = t('ساعة الجهاز') + ' · ' + $('zone').textContent;
  $('timing').dataset.mode = hint.mode;
  setText($('timingMode'),label);
  setText($('timingAt'),time);
  $('timingAt').classList.toggle('nextDay',time.length>8);
  $('timing').title = detail;
  updateAirTimes(now);
};
setInterval(clock, 500);
clock();
levels();
consoleMix=mountMixPanel({api,say,dialog,modal,training,problem,active,stage:()=>stage,
  sceneStore:{getItem:()=>state.sceneBank,setItem:(_,value)=>{
    state.sceneBank=value;
    void persist().then(ok=>{if(!ok)say(t('تعذّر الحفظ المحلي'));});
  }},
  audioStore:{getItem:()=>state.audioPreset,setItem:(_,value)=>{
    if(typeof value!=='string' || value.length>512)throw Error('Invalid audio settings');
    state.audioPreset=value;
    void persist().then(ok=>{if(!ok)say(t('تعذّر الحفظ المحلي'));});
  }},
  selectedRow,rows:()=>selectedBatch().length?selectedBatch():[visibleItem()].filter(Boolean),
  blocked:r=>itemReserved(r)||!!job||importing||requestingPlan,change});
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
      setPendingCue(null);
    }
  }
  if (s.mix && !stage.mix) {
    $('master').value = s.mix.mainGain * 100;
    $('bed').value = s.mix.bedGain * 100;
    levels();
  }
  report(s);
  consoleMix.update(s);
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
    consoleMix.language();
    // Do not reload the controller or re-cue media while switching languages.
    if (!selectedRow()) $('previewTitle').textContent = t('اختر مادة');
    const selectedItem=selectedRow();
    if (!$('previewBlank').hidden) $('previewBlank').textContent = !selectedItem ? t('اختر مادة للمعاينة') :
      t(selectedItem.error) || (!playable(selectedItem) ? t('اربط ملفًا صالحًا للمعاينة') : t('معاينة صوتية صامتة'));
    $('show').querySelector('span').textContent = mode === 'hide' ? t('شاشة الخرج') : t('إخفاء الخرج');
    if(!training) $('cgLink').querySelector('span').textContent=stage.graphicsLinked?t('فصل الكنترول'):t('ربط الكنترول');
    render();
    report(stage);
    clock();
    wire(output);
    if (!job && !output.message && !training) say(t(stage.message) || t('تم تغيير لغة الواجهة.'));
  } catch { say(t('تعذّر حفظ لغة الواجهة.')); }
  finally { toggle.disabled = false; }
};

function applyLayout(layout) {
  const root = document.documentElement;
  root.style.setProperty('--monitor-height', layout.height + 'vh');
  root.dataset.pgm = layout.position;
  applyScale(layout.density);
  columns.apply(layout.columns,layout.times);
  showView(layout.home);
}
$('layouts').onclick = () => {
  if (layouts.readOnly) {
    dialog(t('تخطيطات الواجهة'), '<p role="alert" id="layoutReadError">' +
      t('تعذّر فتح التخطيطات المحفوظة. نستخدم تخطيط المصنع مؤقتًا. تحقّق من ملف التخطيطات ثم أعد فتح البرنامج.') + '</p>');
    return;
  }
  const scaleNames={studio:t('استوديو'),compact:t('مضغوط'),normal:t('عادي'),large:t('واسع')};
  dialog(t('تخطيطات الواجهة'),
    '<form class="form" id="layoutForm"><div class="line"><label>' + t('التخطيطات المحفوظة') + '<select id="preset"></select></label>' +
    '<label>' + t('اسم التخطيط') + '<input id="layoutName" dir="auto" maxlength="48"></label></div>' +
    '<label>' + t('ترتيب الشاشتين') + '<select id="pgmSide">' +
    option('left',t('المعاينة يمينًا · على الهواء يسارًا')) +
    option('right',t('المعاينة يسارًا · على الهواء يمينًا')) + '</select></label>' +
    '<div class="line"><label>' +
    t('ارتفاع الصفوف') + '<select id="rowSize">' +
    rowScales.map(scale=>option(scale, scaleNames[scale]+' · '+rowPixels(scale))).join('') +
    '</select></label><label>' + t('مساحة البدء') + '<select id="homeView">' +
    option('list',t('التشغيل')) + option('mix',t('المازج')) + option('plan',t('الجدولة')) + '</select></label>' +
    '<label>' + t('أعمدة الوقت') + '<select id="timeColumns">' +
    option('auto',t('تلقائي')) + option('split',t('عمودان')) + option('compact',t('عمود موحّد')) +
    option('hidden',t('مخفية')) + '</select></label></div>' +
    '<label><span>' + t('مساحة الشاشتين') + ' <output id="sizeText"></output></span><input type="range" id="screenHeight" min="30" max="55" dir="ltr"></label>' +
    '<label class="presetDefault"><input type="checkbox" id="makeDefault">' + t('اجعله الافتراضي عند الفتح') + '</label>' +
    '<div class="line">' + btn('factory','RefreshCw',t('تخطيط المصنع')) + btn('eraseLayout','Trash2',t('حذف التخطيط')) +
    '<span class="spacer"></span><button class="primary" id="useLayout"></button></div></form>');
  const form=$('layoutForm'), preset=$('preset'), name=$('layoutName'), height=$('screenHeight');
  let tableColumns;
  function label(id, title) { return id === layouts.preferred ? '★ ' + title : title; }
  preset.innerHTML = option('factory',label('factory', t('تخطيط المصنع')), activeLayout === 'factory') +
    layouts.custom.map(item=>option(item.name,label(item.name,item.name),activeLayout===item.name)).join('');
  const update = () => {
    const original = resolveLayout(layouts,preset.value);
    const changing = !sameLayout(fields(),original);
    $('sizeText').textContent = height.value + '%';
    $('useLayout').textContent = name.value.trim() !== (original.name || '') ? t('حفظ وتطبيق')
      : changing ? t('حفظ التغييرات') : t('تطبيق');
  };
  function fields() {
    return {height:Number(height.value),position:$('pgmSide').value,density:$('rowSize').value,
      home:$('homeView').value,times:$('timeColumns').value,columns:tableColumns};
  }
  function load(useCurrent=false) {
    const item=resolveLayout(layouts,preset.value);
    name.value=item.name||'';
    height.value=item.height;
    $('pgmSide').value=item.position;
    $('rowSize').value=useCurrent ? document.documentElement.dataset.density : item.density;
    $('homeView').value=item.home;
    $('timeColumns').value=useCurrent ? document.documentElement.dataset.times : item.times;
    tableColumns=useCurrent ? structuredClone(columns.current) : item.columns;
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
  preset.onchange=()=>load();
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
    const builtIn=!title && sameLayout(factory,item);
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
  load(true);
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
      stage.currentId || stage.cueId || stage.taking || stage.graphicsLinked || stage.mixer?.owned ||
      stage.mixer?.moving || stage.audioDesk?.mic || stage.mix?.bedSrc ||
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
