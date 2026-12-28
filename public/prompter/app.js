// This page has no on-air actions. A reader follows a word offset, never a pixel offset.
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const limit = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const clock = () => performance.now();
  const screenKey = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  const sid = (name) => new URLSearchParams(location.hash.slice(1)).get(name);
  const fileMode = location.protocol === "file:";
  const target = fileMode ? "*" : location.origin;
  const sameOrigin = (e) => e.origin === (fileMode ? "null" : location.origin);
  const screenId = sid("screen");
  const portable =
    location.hostname === "127.0.0.1" && new URLSearchParams(location.search).get("portable") === "1";
  const icons = {
    station: "M4 4h16v16H4zM8 8h8M8 12h8M8 16h5",
    refresh: "M4 10a8 8 0 1 1 1 7M4 4v6h6",
    file: "M3 18V5h7l2 3h9v10zM7 12h9m-9 3h6",
    save: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
    monitor: "M2 4h20v13H2zM8 21h8m-4-4v4M7 9h10m-8 4h8",
    settings: "M3 6h7m4 0h7M3 12h1m4 0h13M3 18h11m4 0h3M10 4h4v4h-4zM4 10h4v4H4zM14 16h4v4h-4z",
    link: "M10 14l4-4M9 7l2-2a6 6 0 0 1 8 8l-2 2m-2 2-2 2a6 6 0 0 1-8-8l2-2",
    full: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
    eye: "M3 3l18 18M9 5q7-2 13 7l-3 4m-3 2Q8 21 2 12l4-5m3 3a4 4 0 0 0 5 5",
    play: "M6 3v18l15-9z",
    pause: "M7 4h3v16H7zm8 0h3v16h-3z",
    next: "M5 5v14m14-14L8 12l11 7z",
    prev: "M19 5v14M5 5l11 7-11 7z",
    restart: "M4 4v6h6M4 10a8 8 0 1 1 1 7",
    minus: "M4 12h16",
    plus: "M4 12h16m-8-8v16",
    lineUp: "m5 15 7-7 7 7",
    lineDown: "m5 9 7 7 7-7",
    close: "M6 6l12 12M6 18 18 6",
    list: "M3 6h18M3 12h18M3 18h18",
  };
  function icon(button, name, label) {
    if (button.dataset.currentIcon === name && button.title === label) return;
    button.dataset.currentIcon = name;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", icons[name]);
    svg.append(path);
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    button.replaceChildren(svg, label || "");
    if (label) {
      button.setAttribute("aria-label", label);
      button.title = label;
    }
  }
  document.querySelectorAll("[data-icon]").forEach((b) => icon(b, b.dataset.icon, b.textContent));
  document.querySelectorAll(".close").forEach((b) => (b.onclick = () => b.closest("dialog").close()));
  const presets = {
    near: { size: 48, width: 84, lineGap: 155 },
    studio: { size: 76, width: 80, lineGap: 155 },
    far: { size: 116, width: 86, lineGap: 145 },
  };
  const defaults = {
    ...presets.studio, marker: 36, font: 0, ink: 0, guide: 0, bold: true,
    mirror: false, vertical: false, advance: false, manual: false,
  };
  const settings = { ...defaults };
  const inputOf = (key) => $(key === "guide" ? "guideStyle" : key);
  const displayKey = "madar.prompter.display.v1";
  let wpm = 130, displayRevision = 0, storePortable = null;
  function restore(saved) {
    if (!saved) return;
    for (const key of Object.keys(defaults)) {
      if (typeof defaults[key] === "boolean") {
        if (typeof saved[key] === "boolean") settings[key] = saved[key];
      } else if (Number.isInteger(saved[key])) {
        const input = inputOf(key);
        settings[key] = limit(saved[key], Number(input.min || 0), Number(input.max || 2));
      }
    }
    if (Number.isInteger(saved.wpm)) wpm = limit(saved.wpm, 60, 240);
  }
  function remember() {
    displayRevision++;
    const prefs = { ...settings, wpm };
    if (portable) storePortable?.(prefs);
    else if (!screenId) {
      try { localStorage.setItem(displayKey, JSON.stringify(prefs)); } catch {}
    }
  }
  try {
    if (!screenId && !portable) restore(JSON.parse(localStorage.getItem(displayKey)));
  } catch {
    /* isolated display settings are optional */
  }
  // Only a successful bulletin import establishes a refresh source. It never travels in a script.
  let bulletinSource = null, refreshRequest = null;
  let data = null,
    count = 0,
    lines = [],
    word = 0,
    index = 0,
    playing = false,
    blank = false;
  let tick = clock(),
    prevSecond = -1,
    version = 0,
    remote = null,
    closing = false,
    alertTimer;
  const screens = new Map(),
    screenPorts = new Map();
  const state = () => ({ index, word, wpm, playing, blank });
  const follower = () => Boolean(screenId || remote?.role === "reader");
  // Local presenter privileges never travel in the preferences file, script or remote session.
  let presenterPort, presenterAllowed = false, lastFrame = 0, scriptNumber = 0;
  function notice(text) {
    clearTimeout(alertTimer);
    $("notice").textContent = text;
    $("notice").hidden = false;
    alertTimer = setTimeout(() => {
      $("notice").hidden = true;
    }, 7000);
  }
  function validate(raw) {
    const error = () => {
      throw new Error("اختر ملف ملقّن مدار الصحيح. الحد ٥٠٠ فقرة ونصف مليون حرف.");
    };
    const str = (v, max, empty = false) => {
      if (typeof v !== "string" || v.length > max || (!empty && !v.trim())) error();
      return v;
    };
    if (
      raw?.version !== 1 ||
      !Array.isArray(raw.items) ||
      !raw.items.length ||
      raw.items.length > 500 ||
      !Number.isInteger(raw.active) ||
      raw.active < 0 ||
      raw.active >= raw.items.length
    )
      error();
    let total = 0;
    const items = raw.items.map((r) => {
      const text = str(r?.text, 40000, true);
      total += text.length;
      return { id: str(r.id, 256), title: str(r.title, 300, true), text };
    });
    if (total > 500000) error();
    return { version: 1, title: str(raw.title, 300, true), active: raw.active, items };
  }
  function fromText(text, title) {
    const parts = text
      .trim()
      .split(/\r?\n[ \t]*\r?\n+/)
      .filter((v) => v.trim());
    return validate({
      version: 1,
      title,
      active: 0,
      items: parts.map((text, i) => ({
        id: "line-" + i,
        title: text.slice(0, 52).replace(/\s+/g, " "),
        text,
      })),
    });
  }
  function storyName(i) {
    return data?.items[i]?.title || "فقرة " + (i + 1);
  }
  function readout() {
    const seconds = Math.ceil((Math.max(0, count - word) * 60) / wpm);
    if (seconds !== prevSecond) {
      $("left").textContent = [Math.floor(seconds / 60), seconds % 60]
        .map((n) => String(n).padStart(2, "0"))
        .join(":");
      prevSecond = seconds;
    }
    const progress = count ? Math.round((word / count) * 1000) : 0;
    if (
      $("percent").textContent !== Math.round(progress / 10) + "%" ||
      $("seek").value !== String(progress)
    ) {
      $("percent").textContent = Math.round(progress / 10) + "%";
      $("seek").value = String(progress);
    }
  }
  function activeLine() {
    let l = 0,
      r = lines.length - 1;
    while (l < r) {
      const mid = Math.ceil((l + r) / 2);
      if (lines[mid].start <= word) l = mid;
      else r = mid - 1;
    }
    return l;
  }
  function draw() {
    if (!lines.length) return;
    const l = activeLine(), here = lines[l],
      next = lines[l + 1];
    // Scroll continuously to the next baseline as the current line is read.
    const delta = next ? (next.y - here.y) * limit((word - here.start) / (next.start - here.start), 0, 1) : 0;
    $("paper").style.transform = "translate3d(0," + (-(here.y + delta)).toFixed(2) + "px,0)";
  }
  function measure() {
    const paper = $("paper");
    const stage = $("stage");
    const columnWidth = (stage.clientWidth * settings.width) / 100;
    const byHeight = stage.clientHeight / (2.5 * settings.lineGap / 100);
    const maximum = Math.max(24, Math.floor(Math.min(columnWidth / 6.8, byHeight)));
    const size = Math.min(settings.size, maximum);
    paper.style.fontSize = size + "px";
    $("guide").style.setProperty("--row-height", size * settings.lineGap / 100 + "px");
    $("quickSize").textContent = size;
    $("quickSize").title = "حجم الخط في هذه المعاينة " + size + " بكسل";
    $("fitNote").hidden = size === settings.size;
    $("fitNote").textContent = "المعاينة هنا " + size + " بكسل. تتكيّف كل شاشة مع مساحتها حتى الحجم المطلوب.";
    lines = [];
    for (const span of paper.children) {
      const fragments = span.getClientRects();
      if (fragments.length <= 1) {
        const y = span.offsetTop + span.offsetHeight / 2;
        if (!lines.length || Math.abs(y - lines[lines.length - 1].y) > 2)
          lines.push({ start: +span.dataset.word, y });
      } else {
        // A long word can wrap, and bidirectional runs can share a baseline.
        const flip = screenId && settings.vertical;
        const box = paper.getBoundingClientRect();
        let part = 0;
        for (const rect of fragments) {
          const mid = (rect.top + rect.bottom) / 2;
          const y = flip ? box.bottom - mid : mid - box.top;
          if (!lines.length || Math.abs(y - lines[lines.length - 1].y) > 2)
            lines.push({ start: +span.dataset.word + part / fragments.length, y });
          part++;
        }
      }
    }
    draw();
  }
  function view() {
    const root = document.documentElement.style;
    root.setProperty("--guide", settings.marker + "%");
    root.setProperty("--screen-guide", (settings.vertical ? 100 - settings.marker : settings.marker) + "%");
    root.setProperty("--margin", (100 - settings.width) / 2 + "%");
    root.setProperty("--flip-x", settings.mirror ? "-1" : "1");
    root.setProperty("--flip-y", settings.vertical ? "-1" : "1");
    $("px").textContent = settings.size + " px";
    $("mark").textContent = settings.marker + "%";
    $("column").textContent = settings.width + "%";
    $("spacing").textContent = settings.lineGap + "%";
    $("guide").dataset.style = settings.guide;
    $("paper").dataset.font = settings.font;
    $("paper").style.color = ["#fff","#ffefd2","#ffe16a"][settings.ink];
    $("paper").style.lineHeight = settings.lineGap / 100;
    $("paper").style.fontWeight = settings.bold ? "700" : "400";
    $("fontUp").disabled = settings.size >= 180;
    $("fontDown").disabled = settings.size <= 24;
    for (const button of document.querySelectorAll("[data-distance]")) {
      const match = Object.entries(presets[button.dataset.distance]).every(([k,v]) => settings[k] === v);
      button.setAttribute("aria-pressed",String(match));
    }
    for (const name of Object.keys(settings)) {
      if (name !== "manual") inputOf(name)[typeof settings[name] === "boolean" ? "checked" : "value"] = settings[name];
    }
    measure();
  }
  function controls() {
    const locked = follower() || !data;
    const manual = settings.manual && !follower();
    document.body.classList.toggle("manual",manual);
    $("motion").textContent = manual ? "يدوي" : "آلي";
    $("motion").setAttribute("aria-pressed", String(manual));
    $("motion").disabled = follower();
    $("presenterControl").disabled = follower();
    $("title").textContent = data ? storyName(index) : "";
    $("upcoming").textContent = data?.items[index + 1] ? "التالي · " + storyName(index + 1) : "";
    $("program").textContent = data?.title || "جلسة محلية";
    $("count").textContent = data?.items.length || "";
    $("mode").textContent = blank
      ? "محجوب"
      : playing
        ? "يقرأ الآن"
        : count && word >= count
          ? "انتهت الفقرة"
          : "متوقف";
    $("mode").classList.toggle("run", playing);
    $("toggle").classList.toggle("run", playing);
    icon($("toggle"), manual ? "lineDown" : playing ? "pause" : "play", manual ? "سطر تالٍ" : playing ? "إيقاف" : "تشغيل");
    icon($("down"), manual ? "lineUp" : "minus", "");
    icon($("up"), manual ? "lineDown" : "plus", "");
    $("down").setAttribute("aria-label", manual ? "السطر السابق" : "إبطاء");
    $("up").setAttribute("aria-label", manual ? "السطر التالي" : "تسريع");
    $("blank").setAttribute("aria-pressed", String(blank));
    icon($("blank"), blank ? "monitor" : "eye", blank ? "إظهار النص" : "حجب الشاشة");
    document.body.classList.toggle("black", blank);
    $("rate").textContent = manual ? "سطر بسطر" : wpm + " كلمة/د";
    $("speed").value = wpm;
    $("empty").hidden = !!data;
    $("prev").disabled = locked || !index;
    $("next").disabled = locked || index >= data.items.length - 1;
    for (const key of ["restart", "up", "down", "speed", "blank", "advance"]) $(key).disabled = locked;
    $("advance").disabled = locked || manual;
    for (const key of ["toggle", "seek"]) $(key).disabled = locked || !count || blank;
    $("open").disabled = follower();
    $("chooseMadar").hidden = !data || fileMode;
    $("chooseMadar").disabled = follower();
    $("refreshNext").hidden = !bulletinSource?.query;
    $("refreshNext").disabled = !!remote || !!refreshRequest;
    $("refreshNext").title = remote ? "افصل مزامنة الجهازين قبل التحديث" : "تحديث الأخبار التالية دون تغيير الفقرة الحالية";
    $("display").disabled = !data;
    $("save").disabled = !data;
    for (const el of document.querySelectorAll("nav button")) {
      el.disabled = locked;
      el.setAttribute("aria-current", String(+el.dataset.num === index));
    }
    readout();
    draw();
  }
  function setStory(i) {
    index = limit(i, 0, data.items.length - 1);
    word = 0;
    prevSecond = -1;
    const plain = data.items[index].text.replace(/\[[^\]]*\]/g, " ").trim();
    let parts = plain.match(/\S+\s*/gu) || [];
    count = parts.length;
    const content = document.createDocumentFragment();
    if (!count) parts = ["—"];
    for (let n = 0; n < parts.length; n++) {
      const span = document.createElement("span");
      span.dataset.word = n;
      span.textContent = parts[n].trimEnd();
      content.append(span, document.createTextNode(parts[n].slice(span.textContent.length)));
    }
    $("paper").replaceChildren(content);
    measure();
    controls();
    $("list").children[index]?.scrollIntoView({ block: "nearest" });
  }
  function buildLists() {
    for (const nav of [$("list"), $("mobileList")]) {
      nav.replaceChildren();
      data.items.forEach((row, n) => {
        const button = document.createElement("button"),
          seq = document.createElement("i"),
          name = document.createElement("span");
        name.textContent = storyName(n);
        seq.textContent = String(n + 1).padStart(2, "0");
        button.append(seq, name);
        button.dataset.num = n;
        button.onclick = () => {
          $("chapters").close();
          command("select", n);
        };
        nav.append(button);
      });
    }
  }
  function load(raw, local = true, source = null) {
    const script = validate(raw);
    refreshRequest?.abort();
    refreshRequest = null;
    bulletinSource = source;
    if (local) {
      scriptNumber++;
      $("presenterControl").checked = false;
      $("presenterHelp").hidden = true;
    }
    if (local && remote) disconnect();
    data = script;
    playing = false;
    // Loading another script must not unblank a glass the operator has hidden.
    buildLists();
    setStory(script.active);
    if (local) {
      for (const [key, w] of screens) sendScreen(key, w, true);
      update();
    }
  }
  function refreshUpcoming(raw) {
    if (!data || !bulletinSource || remote || screenId || closing) return;
    const fresh = validate(raw);
    // The reader may have advanced while the request was in flight. Pin the prefix at application time.
    advanceClock();
    const prefix = data.items.slice(0, index + 1);
    if (prefix.some((row, n) => row.id !== fresh.items[n]?.id) ||
        new Set(fresh.items.map(row => row.id)).size !== fresh.items.length) {
      notice("تغيّر ترتيب الفقرات حتى موضع القراءة. بقي النص كما هو. افتح النشرة مجددًا لمراجعة الترتيب.");
      return;
    }
    const tail = fresh.items.slice(index + 1);
    if (data.items.length === fresh.items.length && tail.every((row, n) => {
      const old = data.items[index + 1 + n];
      return old.id === row.id && old.title === row.title && old.text === row.text;
    })) {
      notice("لا تغييرات في الأخبار التالية.");
      return;
    }
    // Recheck the combined copy against the normal limits. Never rebuild the running paper or reset the clock.
    data = validate({ ...data, active: index, items: [...prefix, ...tail] });
    scriptNumber++;
    buildLists();
    controls();
    $("list").children[index]?.scrollIntoView({ block: "nearest" });
    for (const [key, win] of screens) sendScreen(key, win, true);
    notice("حُدّثت الأخبار التالية. بقيت الفقرة الحالية كما هي.");
  }
  function update() {
    tick = clock();
    version++;
    controls();
    if (!screenId) publishScreens();
    if (remote?.role === "host") sendPosition();
  }
  function resizeText(step) {
    if (screenId) return;
    const from = step < 0 && !screens.size ? Number($("quickSize").textContent) || settings.size : settings.size;
    settings.size = limit(Math.ceil(from / 2) * 2 + step,24,180);
    remember();
    view();
    publishScreens();
  }
  function setMotion(manual) {
    if (follower() || settings.manual === manual) return;
    settings.manual = manual;
    playing = false;
    remember();
    update();
  }
  function linePosition(delta) {
    const pos = activeLine() + delta;
    return pos < 0 ? 0 : lines[pos]?.start ?? count;
  }
  function trigger(action, value) {
    if (!screenId) return command(action,value);
    if (!presenterAllowed || blank || !data || clock() - lastFrame > 3600) return;
    if (action === "lineDown" || action === "lineUp") {
      value = linePosition(action === "lineUp" ? -1 : 1);
      action = "seek";
    }
    presenterPort?.postMessage({action,value,index,scriptNumber});
  }
  function primaryAction() {
    trigger(settings.manual ? "lineDown" : playing ? "pause" : "play");
  }
  function command(action, value) {
    if (action === "manual" || action === "auto") return setMotion(action === "manual");
    if (action === "fontUp" || action === "fontDown") return resizeText(action === "fontUp" ? 4 : -4);
    if (!data || follower()) return;
    if (action === "lineUp" || action === "lineDown") {
      if (blank) return;
      value = linePosition(action === "lineUp" ? -1 : 1);
      action = "seek";
    }
    if (action === "select" || action === "prev" || action === "next") {
      const dest = action === "select" ? value : index + (action === "next" ? 1 : -1);
      if (dest < 0 || dest >= data.items.length) return;
      playing = false;
      setStory(dest);
    } else if (action === "play") {
      if (!count || blank || settings.manual) return;
      if (word >= count) word = 0;
      playing = true;
    } else if (action === "pause") playing = false;
    else if (action === "black") {
      playing = false;
      blank = true;
    } else if (action === "show") blank = false;
    else if (action === "restart") {
      playing = false;
      word = 0;
    } else if (action === "seek") {
      playing = false;
      word = limit(value, 0, count);
    } else if (["faster", "slower", "speed"].includes(action)) {
      wpm = limit(action === "speed" ? value : wpm + (action === "faster" ? 5 : -5), 60, 240);
      remember();
    } else return;
    update();
  }
  function advanceClock() {
    const now = clock();
    if (playing) {
      const progressed = word + (Math.max(0, now - tick) * wpm) / 60000;
      word = Math.min(count, progressed);
      if (word >= count) {
        if (!follower() && settings.advance && index + 1 < data.items.length) {
          const carry = Math.min(progressed - count, wpm / 60);
          setStory(index + 1);
          word = Math.min(count, carry);
          playing = count > 0;
        } else playing = false;
        update();
      }
      draw();
      if (!screenId) readout();
    }
    tick = now;
  }
  function frame() {
    advanceClock();
    requestAnimationFrame(frame);
  }
  async function full() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await (screenId ? document.documentElement : $("stage")).requestFullscreen();
    } catch {
      notice("تعذّر فتح ملء الشاشة في هذا المتصفح.");
    }
  }
  function apply(s, age = 0) {
    if (!data || !Number.isInteger(s.index) || !data.items[s.index]) return;
    const different = index !== s.index || s.playing !== playing || s.blank !== blank || s.wpm !== wpm;
    if (index !== s.index) setStory(s.index);
    playing = s.playing;
    blank = s.blank;
    wpm = s.wpm;
    const next = limit(s.word + (playing ? (age * wpm) / 60000 : 0), 0, count);
    if (!playing || different || Math.abs(word - next) > 0.12) word = next;
    tick = clock();
    if (different) controls();
    else {
      draw();
      readout();
    }
    if (!screenId) publishScreens();
  }
  function sendScreen(id, win, init = false) {
    if (win.closed) {
      screenPorts.get(id)?.close();
      screenPorts.delete(id);
      screens.delete(id);
      return;
    }
    // A transferred channel belongs to this document, even if the popup navigates.
    screenPorts.get(id)?.postMessage({
      type: "prompt:frame", id, settings, state: state(), scriptNumber,
      canControl: $("presenterControl").checked && !follower(),
      script: init ? data : undefined
    });
  }
  function publishScreens() {
    for (const [id, w] of screens) sendScreen(id, w);
    if (!remote && !screenId && !portable && !$("connection").classList.contains("warn")) {
      $("connection").textContent = screens.size ? "شاشات العرض · " + screens.size : "";
    }
  }
  if (screenId) {
    document.body.classList.add("presenter", "black");
    const channel = new MessageChannel();
    presenterPort = channel.port1;
    channel.port1.onmessage = (e) => {
      if (e.data?.type !== "prompt:frame" || e.data.id !== screenId) return;
      if (e.data.script) load(e.data.script, false);
      if (!data) return;
      lastFrame = clock();
      scriptNumber = e.data.scriptNumber;
      presenterAllowed = e.data.canControl === true;
      document.body.classList.toggle("canDrive",presenterAllowed);
      const opts = e.data.settings;
      if (Object.keys(settings).some((k) => settings[k] !== opts[k])) {
        Object.assign(settings, opts);
        view();
      }
      apply(e.data.state);
    };
    opener?.postMessage({ type: "prompt:ready", id: screenId }, target, [channel.port2]);
    setInterval(() => {
      if (!opener || opener.closed || clock() - lastFrame > 3600) {
        playing = false;
        presenterAllowed = false;
        if (!opener || opener.closed) document.body.classList.add("black");
      }
    }, 500);
    $("stage").ondblclick = full;
    window.onkeydown = (e) => {
      if (e.key.toLowerCase() === "f") full();
    };
  } else {
    window.addEventListener("message", (e) => {
      if (
        !sameOrigin(e) ||
        e.data?.type !== "prompt:ready" ||
        !e.source ||
        screens.get(e.data.id) !== e.source ||
        !e.ports[0]
      )
        return;
      screenPorts.get(e.data.id)?.close();
      const {id}=e.data, port=e.ports[0];
      screenPorts.set(id,port);
      port.onmessage=({data:msg})=>{
        if (screenPorts.get(id)!==port || !screens.has(id) || screens.get(id).closed ||
            follower() || !data || !$("presenterControl").checked || blank ||
            msg?.scriptNumber!==scriptNumber || msg.index!==index) return;
        const {action,value}=msg;
        if (action==="seek" && Number.isFinite(value)) command("seek",value);
        if (["play","pause","prev","next","restart","faster","slower"].includes(action)) command(action);
      };
      sendScreen(e.data.id, e.source, true);
    });
    $("display").onclick = () => {
      if (screens.size >= 8) {
        notice("يمكن فتح ثماني شاشات مذيع. أغلق شاشة قبل فتح أخرى.");
        return;
      }
      const id = screenKey(),
        url = new URL(location.href);
      url.search = "";
      url.hash = "screen=" + id;
      const win = window.open(url.href, "_blank", "popup,width=1280,height=720");
      if (!win) {
        notice("اسمح بالنوافذ المنبثقة لفتح شاشة المذيع.");
        return;
      }
      screens.set(id, win);
    };
    setInterval(() => {
      if (playing && (document.hidden || clock() - tick > 100)) advanceClock();
      publishScreens();
    }, 650);
    const nonce = sid("load");
    if (nonce && opener && !fileMode) {
      const receive = (e) => {
        if (
          e.source !== opener ||
          e.origin !== location.origin ||
          e.data?.type !== "madar:prompter:load" ||
          e.data.nonce !== nonce
        )
          return;
        window.removeEventListener("message", receive);
        try {
          load(e.data.script);
        } catch (err) {
          notice(err.message);
        }
        history.replaceState(null, "", location.pathname + location.search);
        window.opener = null;
      };
      window.addEventListener("message", receive);
      opener.postMessage({ type: "madar:prompter:ready", nonce }, target);
    }
  }

  const sessions = "/api/v1/prompter/sessions";
  const csrf = { "X-NRCS-Client": "web", "Content-Type": "application/json" };
  const canPair = !portable && location.protocol !== "file:" && Boolean(crypto.subtle);
  function netLabel(text, warn = false) {
    $("connection").classList.toggle("warn", warn);
    $("connection").textContent = text;
    $("pairNote").textContent = text;
  }
  function syncUI() {
    $("host").disabled = $("join").disabled = !data || !!remote;
    $("room").readOnly = !!remote;
    $("leave").disabled = !remote;
    $("copyRoom").disabled = !$("room").value;
    $("webPair").hidden = !canPair;
    if (!canPair)
      $("pairNote").textContent =
        "الربط بين الأجهزة متاح من نسخة الويب في مدار عبر اتصال آمن. يعمل البرنامج المحمول على شاشات هذا الكمبيوتر.";
    else if (!data) $("pairNote").textContent = "افتح نصًا أولًا لربط الأجهزة.";
  }
  function disconnect(message = "") {
    const old = remote;
    if (!old) return;
    remote = null;
    clearInterval(old.timer);
    clearTimeout(old.followUp);
    old.abort?.abort();
    if (old.role === "host" && old.id) {
      fetch(sessions + "/" + old.id, {
        method: "DELETE",
        headers: { "X-NRCS-Client": "web" },
        keepalive: true,
      }).catch(() => {});
    }
    if (closing) return;
    playing = false;
    netLabel(message, !!message);
    if (message) notice(message);
    $("room").value = "";
    syncUI();
    update();
  }
  function fault(error, session) {
    if (remote !== session) return;
    if (error.status === 401 || error.status === 403)
      return disconnect("تحقق من دخولك وصلاحية الملقّن في هذه المحطة.");
    if ([404, 409, 400].includes(error.status))
      return disconnect("انتهت الجلسة أو اختلفت نسخة النص. افتح النص المطابق ثم أعد الربط.");
    if (clock() - session.last > 12000) return disconnect("توقفت المزامنة. أعد الربط عند عودة الاتصال.");
    netLabel("تعذّر الاتصال", true);
    if (session.role === "reader" && playing) {
      playing = false;
      update();
    }
  }
  async function exchange(session, method, body) {
    const controller = (session.abort = new AbortController());
    const timer = setTimeout(() => controller.abort(), 2300);
    try {
      const resp = await fetch(sessions + (session.id ? "/" + session.id : ""), {
        method,
        signal: controller.signal,
        cache: "no-store",
        redirect: "error",
        headers: method === "GET" ? { "X-Prompter-Digest": session.digest } : csrf,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!resp.ok) throw Object.assign(new Error("sync"), { status: resp.status });
      return resp.status === 204 ? null : await resp.json();
    } finally {
      clearTimeout(timer);
    }
  }
  async function sendPosition() {
    const s = remote;
    if (!s || s.role !== "host" || !s.id || s.inFlight) return;
    clearTimeout(s.followUp);
    const remaining = 180 - (clock() - (s.sentAt || 0));
    if (remaining > 0) {
      s.followUp = setTimeout(sendPosition, remaining);
      return;
    }
    s.sentAt = clock();
    s.inFlight = true;
    const sent = version;
    try {
      await exchange(s, "PUT", { digest: s.digest, state: { ...state(), seq: ++s.seq } });
      s.last = clock();
      if (remote === s) netLabel("مشاركة الموضع");
    } catch (err) {
      fault(err, s);
    } finally {
      s.inFlight = false;
      if (remote === s && sent !== version) s.followUp = setTimeout(sendPosition, 100);
    }
  }
  async function pollPosition() {
    const s = remote;
    if (!s || s.role !== "reader" || s.inFlight) return;
    s.inFlight = true;
    try {
      const out = await exchange(s, "GET");
      if (remote !== s) return;
      if (!out?.state || !Number.isFinite(out.ageMs) || out.ageMs > 3200) throw new Error("stale");
      if (out.state.seq >= s.seq) {
        s.last = clock();
        s.seq = out.state.seq;
        netLabel("متصل بالكنترول");
        apply(out.state, out.ageMs);
        if (!s.received) {
          s.received = true;
          $("sync").close();
        }
      }
    } catch (err) {
      fault(err, s);
    } finally {
      s.inFlight = false;
    }
  }
  async function pair(role) {
    if (!data || remote || !canPair) return;
    const id = role === "host" ? "" : $("room").value.trim();
    if (role === "reader" && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
      $("pairNote").textContent = "الصق معرّف الجلسة من شاشة الكنترول.";
      return;
    }
    playing = false;
    clearTimeout(alertTimer);
    $("notice").hidden = true;
    const s = (remote = { role, id, seq: 0, last: clock() });
    netLabel("جارٍ الربط…");
    controls();
    syncUI();
    try {
      const bytes = new TextEncoder().encode(JSON.stringify(data.items));
      const result = await crypto.subtle.digest("SHA-256", bytes);
      if (remote !== s) return;
      s.digest = Array.from(new Uint8Array(result), (v) => v.toString(16).padStart(2, "0")).join("");
      if (role === "host") {
        const room = await exchange(s, "POST", { digest: s.digest, state: { ...state(), seq: 0 } });
        if (remote !== s) return;
        if (!room?.id) throw new Error("session");
        s.id = room.id;
        $("room").value = s.id;
        netLabel("مشاركة الموضع");
        s.timer = setInterval(sendPosition, 1000);
        syncUI();
      } else {
        s.timer = setInterval(pollPosition, 950);
        await pollPosition();
      }
    } catch (err) {
      fault(err, s);
      if (remote === s) disconnect("لم يبدأ الربط. راجع اتصالك بمدار.");
    }
  }
  // Only hosted control pages advertise this app. The portable host and the presenter glass share the HTML.
  function webInstall(requested) {
    const open = $("installOpen"), guide = $("installGuide"), install = $("installNow"), status = $("installStatus");
    let pending = null;
    let installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    open.hidden = installed;
    open.onclick = () => guide.showModal();
    window.addEventListener("beforeinstallprompt", event => {
      if (installed) return;
      event.preventDefault();
      pending = event;
      install.hidden = false;
      status.textContent = "ثبّت ملقّن مدار لفتحه مباشرة من جهازك.";
    });
    window.addEventListener("appinstalled", () => {
      installed = true;
      pending = null;
      open.hidden = install.hidden = $("installSteps").hidden = true;
      status.textContent = "تم تثبيت ملقّن مدار.";
    });
    install.onclick = async () => {
      const prompt = pending;
      if (!prompt || installed) return;
      pending = null;
      install.hidden = true;
      try {
        await prompt.prompt();
        const { outcome } = await prompt.userChoice;
        if (!installed) status.textContent = outcome === "accepted"
          ? "وافق المتصفح على الطلب. انتظر اكتمال التثبيت على جهازك."
          : "لم يكتمل التثبيت. يمكنك الاستمرار من المتصفح.";
      } catch {
        if (!installed) status.textContent = "تعذّر فتح نافذة التثبيت. جرّب قائمة المتصفح.";
      }
    };
    for (const [rel, href] of [["manifest", "./manifest.webmanifest"], ["apple-touch-icon", "./icon-192.png"]]) {
      const link = document.createElement("link");
      link.rel = rel;
      link.href = href;
      document.head.append(link);
    }
    if (requested) {
      if (installed) {
        status.textContent = "الملقّن مفتوح بالفعل في نافذة تطبيق مستقلة.";
        $("installSteps").hidden = true;
      }
      guide.showModal();
    }
  }
  // Hosted reads use the signed-in browser session. The portable window
  // handles its own login and passes only the selected copy to the page.
  function catalog() {
    const form = $("catalogForm"),
      panel = $("catalog"),
      list = $("shows"),
      note = $("catalogNote");
    let current = null;
    $("refreshNext").onclick = async () => {
      const source = bulletinSource;
      if (!source?.query || refreshRequest || remote || follower()) return;
      const request = new AbortController();
      refreshRequest = request;
      $("refreshNext").disabled = true;
      const timeout = setTimeout(() => request.abort(), 15000);
      try {
        const response = await fetch("/api/v1/prompter/script?" + source.query, {
          signal: request.signal, cache: "no-store", redirect: "error", credentials: "same-origin",
        });
        if (!response.ok) throw Object.assign(new Error("refresh"), { status: response.status });
        const raw = await response.json();
        if (bulletinSource === source && refreshRequest === request && !request.signal.aborted) refreshUpcoming(raw);
      } catch (err) {
        if (bulletinSource !== source || refreshRequest !== request || closing || remote) return;
        notice(({
          401: "سجّل الدخول إلى مدار ثم أعد التحديث.",
          403: "لا تتوفر صلاحية قراءة هذه النشرة.",
          404: "النشرة أو النص المعتمد غير متاح.",
          429: "طلبات كثيرة. انتظر قليلًا ثم أعد التحديث.",
        }[err.status] || "تعذّر تحديث الأخبار التالية.") + " بقي النص كما هو.");
      } finally {
        clearTimeout(timeout);
        if (refreshRequest === request) {
          refreshRequest = null;
          $("refreshNext").disabled = !!remote;
        }
      }
    };
    const reset = () => {
      current?.abort();
      current = null;
      $("login").hidden = true;
      $("find").disabled = false;
      list.replaceChildren();
      list.disabled = $("receive").disabled = true;
      note.textContent = "اضغط تحديث لعرض القائمة.";
    };
    const query = async (script) => {
      if (!panel.open || follower() || (script && !list.value)) return;
      if (!form.reportValidity()) return;
      if (!script) reset();
      const request = new AbortController();
      current?.abort();
      current = request;
      const timeout = setTimeout(() => request.abort(), 15000);
      const params = new URLSearchParams({ date: $("date").value, kind: $("kind").value });
      if (script) params.set("id", list.value);
      list.disabled = $("find").disabled = $("receive").disabled = true;
      $("login").hidden = true;
      note.textContent = script ? "جارٍ جلب النص…" : "جارٍ جلب القائمة…";
      try {
        const response = await fetch("/api/v1/prompter/" + (script ? "script?" : "catalog?") + params, {
          signal: request.signal,
          cache: "no-store",
          redirect: "error",
          credentials: "same-origin",
        });
        if (!response.ok) throw Object.assign(new Error("catalog"), { status: response.status });
        const value = await response.json();
        if (current !== request || !panel.open || follower()) return;
        if (script) {
          load(value, true, params.get("kind") === "bulletin" ? { query: params.toString() } : null);
          panel.close();
          return;
        }
        if (!Array.isArray(value.items)) throw new Error("bad catalog");
        for (const item of value.items) {
          const title = [item.time, item.title].filter(Boolean).join(" · ");
          const option = new Option(title, item.id);
          option.title = title;
          list.add(option);
        }
        if (list.length) list.selectedIndex = 0;
        note.textContent = list.length
          ? params.get("kind") === "bulletin" ? "يمكنك تحديث الأخبار التالية أثناء القراءة." : "افتح النص مجددًا عند تعديله في مدار."
          : "لا توجد مواد متاحة لهذا التاريخ. جرّب يومًا آخر أو افتح نسخة محلية.";
      } catch (err) {
        if (current !== request || !panel.open) return;
        $("login").hidden = err.status !== 401;
        note.textContent =
          {
            401: "سجّل الدخول إلى مدار في المتصفح ثم اضغط تحديث.",
            403: "لا تسمح صلاحياتك بفتح هذا النص. راجع المحطة وصلاحيات الملقّن.",
            404: "المادة غير متاحة أو لا يوجد نص معتمد للقراءة. حدّث القائمة.",
            429: "طلبات كثيرة. انتظر قليلًا ثم أعد المحاولة.",
          }[err.status] || "تعذّر جلب البيانات من مدار. تحقّق من الاتصال أو افتح نسخة محلية.";
      } finally {
        clearTimeout(timeout);
        if (current === request) {
          current = null;
          $("find").disabled = false;
          list.disabled = !list.length;
          $("receive").disabled = !list.value;
        }
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      void query(false);
    };
    list.onchange = () => {
      $("receive").disabled = !list.value;
    };
    $("date").oninput = $("kind").onchange = reset;
    $("receive").onclick = () => query(true);
    $("useLocal").onclick = () => {
      panel.close();
      files();
    };
    panel.onclose = reset;
    $("madar").onclick = $("chooseMadar").onclick = () => {
      if (follower()) return;
      if (playing) command("pause");
      if (!$("date").value) {
        const day = new Date();
        day.setMinutes(day.getMinutes() - day.getTimezoneOffset());
        $("date").value = day.toISOString().slice(0, 10);
      }
      $("replaceNote").hidden = !data;
      panel.showModal();
      void query(false);
    };
    const params = new URLSearchParams(location.search);
    const install = !sid("load") && params.get("install") === "1";
    webInstall(install);
    const kind = params.get("catalog");
    if (!install && !sid("load") && (kind === "bulletin" || kind === "episode")) {
      $("kind").value = kind;
      $("madar").click();
    }
  }
  function desktop() {
    const client = crypto.randomUUID();
    let ack = 0, saving = false, pending, saveTimer, interrupted = false;
    let restored = false;
    async function flush() {
      if (!pending || saving || !restored) return;
      const prefs = pending;
      pending = null;
      saving = true;
      try {
        const result = await fetch("./display-prefs", {
          method:"POST", headers:{"Content-Type":"application/json"},
          body: JSON.stringify({client,prefs}), redirect:"error",
          signal:AbortSignal.timeout(3000), keepalive: true
        });
        if (!result.ok && result.status !== 409) throw new Error("preferences");
      } catch {
        notice("تعذّر حفظ إعدادات العرض على الجهاز. تبقى فعّالة لهذه الجلسة.");
      } finally {
        saving = false;
        if (pending) flush();
      }
    }
    storePortable = prefs => {
      pending = prefs;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flush,220);
    };
    window.addEventListener("pagehide",flush);
    async function openPreferences() {
      try {
        const result=await fetch("./display-prefs",{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(2000)});
        const prefs=result.ok && await result.json();
        if (prefs && !displayRevision && !playing) {
          restore(prefs);
          view();
          controls();
          publishScreens();
        }
      } catch {
        notice("تعذّر استرجاع إعدادات العرض المحفوظة. يمكنك ضبطها من الإعدادات.");
      } finally {
        restored = true;
        flush();
      }
    }
    openPreferences();
    $("madar").onclick = $("chooseMadar").onclick = async () => {
      try {
        const res = await fetch("./open-madar", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ client }),
          redirect: "error",
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) throw new Error("desktop");
        notice("اختر النشرة أو الحلقة في نافذة برنامج ويندوز.");
      } catch {
        notice("تعذّر فتح نافذة مدار. استخدم «فتح من مدار» في برنامج ويندوز أو افتح نسخة محلية.");
      }
    };
    // Retry only a lost transport response, using the same acknowledged command.
    // Stay inside the controller's 2100 ms lease (300 ms between polls).
    async function poll() {
      const started = clock();
      const payload = JSON.stringify({ client, ack, playing, blank, wpm, manual: settings.manual,
        title: data ? storyName(index) : "", selection: bulletinSource?.selection });
      const request = timeout => fetch("./control", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: payload, signal: AbortSignal.timeout(timeout), redirect: "error"
      });
      try {
        return await request(900);
      } catch (error) {
        const remaining = Math.floor(1650 - (clock() - started));
        if (closing || remaining < 100) throw error;
        return request(remaining);
      }
    }
    async function receive() {
      if (closing) return;
      try {
        const r = await poll();
        if (r.status === 409) {
          command("pause");
          $("presenterControl").checked = false;
          $("presenterHelp").hidden = true;
          publishScreens();
          netLabel("انتقل التحكم إلى نافذة أخرى", true);
          return;
        }
        if (!r.ok) throw new Error("desktop");
        for (const entry of (await r.json()).commands) {
          if (!Number.isSafeInteger(entry.id) || entry.id <= ack) continue;
          if (entry.action === "load") {
            try {
              // Echo Windows' compact GUID or a legacy hyphenated GUID exactly as supplied.
              const selection = typeof entry.selection === "string" &&
                /^(?:[0-9a-f]{32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(entry.selection) ? entry.selection : null;
              load(entry.script, true, selection ? { selection } : null);
              $("notice").hidden = true;
              document.querySelector("dialog[open]")?.close();
            } catch {
              notice("تعذّر فتح النسخة من مدار. تحقّق من النص ثم أعد المحاولة.");
            }
          } else if (entry.action === "refreshUpcoming") {
            if (bulletinSource?.selection && entry.selection === bulletinSource.selection) {
              try { refreshUpcoming(entry.script); }
              catch { notice("تعذّر تحديث الأخبار التالية. بقي النص كما هو."); }
            } else notice("تغيّرت النسخة المفتوحة. لم تُحدّث الأخبار التالية.");
          } else command(entry.action);
          ack = entry.id;
        }
        netLabel("كنترول ويندوز");
        if (interrupted) {
          interrupted=false;
          if (!playing) notice("عاد الاتصال. توقّفت القراءة لحماية موضعك. اضغط تشغيل للمتابعة.");
        }
      } catch {
        if (playing) {
          interrupted=true;
          command("pause");
        }
        netLabel("انقطع كنترول ويندوز", true);
      }
      setTimeout(receive, 300);
    }
    receive();
  }
  function files() {
    if (playing) command("pause");
    $("file").value = "";
    $("fileMessage").textContent = "";
    $("files").showModal();
  }
  function input() {
    $("open").onclick = $("import").onclick = files;
    $("queue").onclick = () => $("chapters").showModal();
    $("options").onclick = () => $("settings").showModal();
    $("connect").onclick = () => {
      syncUI();
      $("sync").showModal();
    };
    $("host").onclick = () => pair("host");
    $("join").onclick = () => pair("reader");
    $("leave").onclick = () => disconnect();
    $("room").oninput = syncUI;
    $("copyRoom").onclick = async () => {
      try {
        await navigator.clipboard.writeText($("room").value);
        $("pairNote").textContent = "نُسخ معرّف الجلسة.";
      } catch {
        $("room").select();
        $("pairNote").textContent = "انسخ المعرّف المحدد.";
      }
    };
    $("editor").onsubmit = async (e) => {
      e.preventDefault();
      const chosen = $("file").files[0],
        text = $("copy").value;
      try {
        if (chosen?.size > 4 * 1024 * 1024) throw new Error("اختر ملفًا أصغر من ٤ ميغابايت.");
        if (chosen && text.trim()) throw new Error("اختر ملفًا أو امسح النص الملصق أولًا.");
        if (text.length > 500000) throw new Error("يتجاوز النص نصف مليون حرف. قسّمه إلى أكثر من جلسة.");
        if (!chosen && !text.trim()) throw new Error("اختر ملفًا أو الصق النص.");
        const content = chosen ? await chosen.text() : text;
        if (!$("files").open) return;
        load(
          chosen && /\.json$/i.test(chosen.name)
            ? JSON.parse(content)
            : fromText(content, chosen?.name || "نص محلي"),
        );
        $("copy").value = "";
        $("file").value = "";
        $("files").close();
      } catch (err) {
        $("fileMessage").textContent =
          err instanceof SyntaxError ? "ملف التلقين غير صالح. تأكد من تصديره من مدار." : err.message;
      }
    };
    $("save").onclick = () => {
      if (!data) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify({ ...data, active: index })], { type: "application/json" }),
      );
      a.download = "Madar.prompter.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    };
    function customize(changes) {
      Object.assign(settings,changes);
      remember();
      view();
      publishScreens();
    }
    for (const k of Object.keys(settings)) {
      if (k==="manual") continue;
      const field=inputOf(k);
      field.oninput=()=>customize({[k]:typeof settings[k]==="boolean"?field.checked:Number(field.value)});
    }
    for(const button of document.querySelectorAll("[data-distance]"))
      button.onclick=()=>customize(presets[button.dataset.distance]);
    $("fontUp").onclick=()=>resizeText(4);
    $("fontDown").onclick=()=>resizeText(-4);
    $("motion").onclick=()=>setMotion(!settings.manual);
    $("presenterControl").onchange=()=>{
      $("presenterHelp").hidden=!$("presenterControl").checked;
      publishScreens();
    };
    $("resetLayout").onclick=()=>{
      if(follower()) return;
      playing=false;
      wpm=130;
      $("presenterControl").checked=false;
      $("presenterHelp").hidden=true;
      customize(defaults);
      update();
    };
    $("full").onclick = full;
    $("toggle").onclick = primaryAction;
    $("blank").onclick = () => command(blank ? "show" : "black");
    for (const [k, a] of Object.entries({
      prev: "prev",
      next: "next",
      restart: "restart",
    }))
      $(k).onclick = () => command(a);
    $("down").onclick=()=>command(settings.manual?"lineUp":"slower");
    $("up").onclick=()=>command(settings.manual?"lineDown":"faster");
    $("speed").oninput = (e) => command("speed", Number(e.target.value));
    $("seek").oninput = (e) => command("seek", (count * Number(e.target.value)) / 1000);
    if (portable) desktop();
    else if (!fileMode) catalog();
    else {
      $("madar").hidden = true;
      $("intro").textContent =
        "افتح ملف الملقّن أو الصق النص. لجلب نشرة مباشرة شغّل برنامج ويندوز أو افتح الملقّن داخل مدار.";
      $("import").classList.add("primary");
    }
    window.addEventListener("pagehide", () => {
      closing = true;
      refreshRequest?.abort();
      disconnect();
      for (const win of screens.values()) win.close();
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) location.reload();
    });
  }
  function motionInputs(){
    const allowed = () => screenId ? presenterAllowed && !blank && clock()-lastFrame<=3600 : !follower();
    window.addEventListener("keydown", (e) => {
      if (
        !allowed() || e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        document.querySelector("dialog[open]") ||
        e.target.matches("input,textarea,select")
      )
        return;
      if (e.key === " " && e.target.matches("button")) return;
      if (!screenId && (e.key === "+" || e.key === "-" || e.code === "KeyM")) {
        e.preventDefault();
        if (e.code === "KeyM") { if (!e.repeat) setMotion(!settings.manual); }
        else resizeText(e.key==="+"?4:-4);
        return;
      }
      const act = {
        " ": settings.manual ? "lineDown" : playing ? "pause" : "play",
        ArrowRight: "prev",
        ArrowLeft: "next",
        ArrowUp: settings.manual ? "lineUp" : "faster",
        ArrowDown: settings.manual ? "lineDown" : "slower",
        PageDown: "lineDown",
        PageUp: "lineUp",
        Home: "restart",
      }[e.key];
      if (!act) return;
      e.preventDefault();
      if (!e.repeat || ["faster","slower","lineDown","lineUp"].includes(act)) trigger(act);
    });
    const stage = $("stage");
    const perPixel = () =>
      count / (Math.max(1, lines.length) * parseFloat(getComputedStyle($("paper")).lineHeight));
    stage.addEventListener(
      "wheel",
      (e) => {
        if (e.ctrlKey || !count || !allowed()) return;
        e.preventDefault();
        trigger("seek", word + e.deltaY * (e.deltaMode ? 18 : 1) * perPixel());
      },
      { passive: false },
    );
    let drag, tap;
    stage.onpointerdown = (e) => {
      if (!count || !allowed() || !e.isPrimary || e.button !== 0) return;
      clearTimeout(tap);
      if (!screenId) command("pause");
      stage.setPointerCapture(e.pointerId);
      drag = { y: e.clientY, word, id: e.pointerId, moved:false };
    };
    stage.onpointermove = (e) => {
      if (drag?.id !== e.pointerId || !allowed()) return;
      const dy=drag.y-e.clientY;
      if (!drag.moved && Math.abs(dy)<4) return;
      drag.moved=true;
      trigger("seek",drag.word + dy*perPixel()*(screenId && settings.vertical?-1:1));
    };
    stage.onpointerup=e=>{
      if (screenId && allowed() && drag?.id===e.pointerId && !drag.moved && e.pointerType==="touch"){
        const at=index,revision=scriptNumber;
        tap=setTimeout(()=>{if (index===at && scriptNumber===revision && allowed()) primaryAction();},320);
      }
    };
    stage.addEventListener("dblclick",()=>clearTimeout(tap));
    stage.onlostpointercapture = () => {
      drag = null;
    };
  }
  if (!screenId) input();
  motionInputs();
  view();
  controls();
  new ResizeObserver(measure).observe($("stage"));
  document.fonts.ready.then(measure);
  document.addEventListener("visibilitychange", () => {
    tick = clock();
  });
  requestAnimationFrame(frame);
})();
