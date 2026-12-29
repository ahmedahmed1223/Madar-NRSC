import { t } from './language.mjs';
import { duration, playable } from './model.mjs';

const $ = id => document.getElementById(id);
const maxNotes = 50, maxChars = 2000;

// Return detached records. Keep source offsets even when a later trim excludes them.
export function notesFor(row) {
  if (!Array.isArray(row?.notes)) return [];
  const result = [], ids = new Set();
  for (const entry of row.notes) {
    if (typeof entry?.text !== 'string' || !entry.text.trim()) continue;
    let id = entry.id;
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) {
      id = 'note-' + result.length;
      while (ids.has(id)) id += '-';
    }
    ids.add(id);
    const note = {id, text:entry.text};
    if (Number.isFinite(entry.at) && entry.at >= 0) note.at = entry.at;
    result.push(note);
  }
  return result;
}

export function setupItemNotes({dialog, modal, preview, selected, active, render, persist, icon, say, seek}) {
  const button = $('itemNotes');
  function refresh() {
    const row = selected(), count = notesFor(row).length;
    button.disabled = !row;
    button.title = t('ملاحظات المادة') + (count ? ' · ' + count : '');
    button.setAttribute('aria-label', button.title);
    button.classList.toggle('has-notes', count > 0);
  }

  function open(row = selected()) {
    if (modal.open || !row || !active().rows.includes(row)) return;
    const src = row.src;
    let original = row.notes, notes = notesFor(row);
    let editing, at, deleting = false, saving = false;
    dialog(t('ملاحظات المادة'), `
      <div id="notePanel">
        <strong id="noteTitle" dir="auto" class="clip"></strong>
        <small id="noteInfo"></small>
        <div class="noteBar">
          <label for="noteText" id="noteLabel"></label>
          <small class="digits" id="noteChars"></small>
        </div>
        <textarea id="noteText" rows="3" dir="auto" aria-describedby="noteChars noteWarning"></textarea>
        <div class="noteBar">
          <label id="noteTiming"><input type="checkbox" id="noteStamp">
            <span id="noteTimeLabel"></span><bdi class="digits" id="noteTime"></bdi>
          </label>
          <button type="button" id="noteCancel"></button>
          <button type="button" class="primary" id="noteSave"></button>
          <button type="button" class="danger" id="noteConfirmDelete"></button>
        </div>
        <button type="button" class="danger" id="noteDiscard" hidden></button>
        <small id="noteWarning" role="alert"></small>
        <div class="noteBar"><small id="noteSaved"></small><small id="noteCount" class="digits"></small></div>
        <fieldset id="noteList" aria-labelledby="noteSaved"></fieldset>
      </div>`);
    const panel = $('notePanel'), list = $('noteList'), text = $('noteText'), stamp = $('noteStamp');
    const save = $('noteSave'), cancel = $('noteCancel'), discard = $('noteDiscard');
    const remove = $('noteConfirmDelete'), warning = $('noteWarning');
    $('noteTitle').textContent = $('noteTitle').title = row.title;
    $('noteInfo').textContent = t('ملاحظات داخلية تُحفظ مع قائمة التشغيل ولا تظهر على الهواء.');
    $('noteTimeLabel').textContent = t('توقيت المعاينة');
    $('noteSaved').textContent = t('ملاحظات محفوظة');
    cancel.textContent = t('إلغاء');
    remove.textContent = t('حذف');
    discard.textContent = t('تجاهل التغييرات وإغلاق');

    const current = () => modal.open && panel.isConnected;
    function validItem() {
      if (active().rows.includes(row) && row.src === src && row.notes === original) return true;
      warning.textContent = t('تغيّرت المادة. افتح الملاحظات مجددًا.');
      return false;
    }
    const dirty = () => text.value !== (editing?.text ?? '') || at !== editing?.at;
    const timed = () => playable(row) && (row.kind === 'video' || row.kind === 'audio');
    const inside = seconds => seconds >= row.inSec && seconds < row.outSec;
    function position() {
      if (selected() === row && timed() && preview.getAttribute('src') && !preview.error &&
          Number.isFinite(preview.currentTime) && inside(preview.currentTime)) return preview.currentTime;
    }
    function showTime() {
      if (!current()) return;
      const time = at ?? position() ?? editing?.at;
      $('noteTiming').hidden = deleting || time === undefined;
      stamp.checked = at !== undefined;
      stamp.disabled = saving || deleting || time === undefined;
      $('noteTime').textContent = time === undefined ? '' : duration(time, true);
    }
    function update() {
      const size = text.value.length, changed = dirty();
      const full = !editing && notes.length >= maxNotes;
      const tooLong = size > maxChars;
      $('noteChars').textContent = size + ' / ' + maxChars;
      text.setAttribute('aria-invalid', String(tooLong));
      text.readOnly = deleting || saving;
      cancel.hidden = !editing && !changed;
      cancel.disabled = remove.disabled = saving;
      save.disabled = saving || full || tooLong || !text.value.trim() || !changed;
      list.disabled = saving || !!editing || changed;
      warning.textContent = full ? t('بلغت الحد الأقصى للملاحظات. احذف ملاحظة لإضافة أخرى.')
        : tooLong ? t('تجاوزت الحد الأقصى للأحرف.') : '';
      discard.hidden = true;
      showTime();
    }
    function edit(note, deletingNote = false) {
      editing = note;
      deleting = deletingNote;
      text.value = note?.text ?? '';
      at = note?.at;
      $('noteLabel').textContent = deleting ? t('حذف هذه الملاحظة؟') : note ? t('تعديل الملاحظة') : t('ملاحظة جديدة');
      save.textContent = note ? t('حفظ التغييرات') : t('إضافة ملاحظة');
      save.hidden = deleting;
      remove.hidden = !deleting;
      update();
      (deleting ? cancel : text).focus();
    }
    function action(className, name, label, run) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = className;
      el.title = label;
      el.setAttribute('aria-label', label);
      el.innerHTML = icon(name);
      el.onclick = run;
      return el;
    }
    function draw() {
      list.replaceChildren();
      list.hidden = !notes.length;
      $('noteCount').textContent = notes.length + ' / ' + maxNotes;
      for (const note of notes) {
        const item = document.createElement('div'), body = document.createElement('div');
        item.className = 'noteEntry';
        const copy = document.createElement('div');
        copy.dir = 'auto';
        copy.className = 'noteText';
        copy.textContent = note.text;
        if (note.at !== undefined) {
          const time = duration(note.at, true);
          const jump = action('noteSeek digits', 'Clock3', t('الانتقال إلى التوقيت في المعاينة') + ' · ' + time, () => {
            if (!current() || list.disabled || !validItem() || !timed() || !inside(note.at)) return;
            modal.close();
            seek(row, note.at);
          });
          jump.append(time);
          jump.disabled = !timed() || !inside(note.at);
          body.append(jump);
          if (timed() && !inside(note.at)) {
            const outside = document.createElement('small');
            outside.textContent = t('خارج نطاق القص');
            body.append(outside);
          }
        }
        body.append(copy);
        item.append(body, action('noteEdit', 'Pencil', t('تعديل الملاحظة'), () => edit(note)),
          action('noteDelete', 'Trash2', t('حذف الملاحظة'), () => edit(note, true)));
        list.append(item);
      }
    }

    // Only update playlist metadata. A failed local write keeps the full draft available.
    async function store(next) {
      if (!current() || saving || !validItem()) return;
      saving = true;
      update();
      row.notes = next;
      let ok;
      try { ok = await persist(); } catch { ok = false; }
      saving = false;
      if (!ok) {
        if (row.notes === next) {
          if (original === undefined) delete row.notes;
          else row.notes = original;
        }
        if (!current()) return say(t('تعذّر الحفظ المحلي'));
        update();
        warning.textContent = t('تعذّر الحفظ المحلي');
        return;
      }
      original = notes = next;
      render();
      if (!current()) return;
      draw();
      edit();
    }
    save.onclick = () => {
      if (deleting || save.disabled) return;
      const note = {id:editing?.id ?? crypto.randomUUID(), text:text.value};
      if (at !== undefined) note.at = at;
      return store(editing ? notes.map(n => n === editing ? note : n) : [note, ...notes]);
    };
    remove.onclick = () => deleting && store(notes.filter(n => n !== editing));
    cancel.onclick = () => edit();
    text.oninput = update;
    stamp.onchange = () => {
      at = stamp.checked ? position() ?? editing?.at : undefined;
      update();
    };
    discard.onclick = () => modal.close();
    function beforeClose(e) {
      if (!current() || (!saving && !dirty())) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!saving) discard.hidden = false;
    }
    const events = new AbortController();
    const {signal} = events;
    $('close').addEventListener('click', beforeClose, {capture:true, signal});
    modal.addEventListener('cancel', beforeClose, {signal});
    modal.addEventListener('close', () => events.abort(), {once:true});
    preview.addEventListener('timeupdate', showTime, {signal});
    preview.addEventListener('error', showTime, {signal});
    draw();
    edit();
  }
  button.onclick = () => open();
  return {open, refresh};
}
