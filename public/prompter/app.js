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
  const settings = { size: 56, marker: 36, mirror: false, vertical: false, advance: false };
  try {
    const saved = JSON.parse(localStorage.getItem("madar.prompter.display.v1"));
    if (saved) {
      for (const key of ["vertical", "mirror", "advance"]) settings[key] = saved[key] === true;
      if (Number.isInteger(saved.size)) settings.size = limit(saved.size, 24, 112);
      if (Number.isInteger(saved.marker)) settings.marker = limit(saved.marker, 20, 62);
    }
  } catch {
    /* isolated display settings are optional */
  }
  let data = null,
    count = 0,
    lines = [],
    word = 0,
    index = 0,
    wpm = 130,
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
  function draw() {
    if (!lines.length) return;
    let l = 0,
      r = lines.length - 1;
    while (l < r) {
      const mid = Math.ceil((l + r) / 2);
      if (lines[mid].start <= word) l = mid;
      else r = mid - 1;
    }
    const here = lines[l],
      next = lines[l + 1];
    // Scroll continuously to the next baseline as the current line is read.
    const delta = next ? (next.y - here.y) * limit((word - here.start) / (next.start - here.start), 0, 1) : 0;
    $("paper").style.transform = "translate3d(0," + (-(here.y + delta)).toFixed(2) + "px,0)";
  }
  function measure() {
    const paper = $("paper");
    const max = Math.max(22, Math.min($("stage").clientWidth / 11, $("stage").clientHeight / 3.7));
    paper.style.fontSize = Math.min(settings.size, max) + "px";
    lines = [];
    for (const span of paper.children) {
      const y = span.offsetTop + span.offsetHeight / 2;
      if (!lines.length || Math.abs(y - lines[lines.length - 1].y) > 2)
        lines.push({ start: +span.dataset.word, y });
    }
    draw();
  }
  function view() {
    const root = document.documentElement.style;
    root.setProperty("--guide", settings.marker + "%");
    root.setProperty("--flip-x", settings.mirror ? "-1" : "1");
    root.setProperty("--flip-y", settings.vertical ? "-1" : "1");
    $("px").textContent = settings.size + " px";
    $("mark").textContent = settings.marker + "%";
    for (const name of Object.keys(settings)) {
      $(name)[typeof settings[name] === "boolean" ? "checked" : "value"] = settings[name];
    }
    measure();
  }
  function controls() {
    const locked = follower() || !data;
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
    icon($("toggle"), playing ? "pause" : "play", playing ? "إيقاف" : "تشغيل");
    $("blank").setAttribute("aria-pressed", String(blank));
    icon($("blank"), blank ? "monitor" : "eye", blank ? "إظهار النص" : "حجب الشاشة");
    document.body.classList.toggle("black", blank);
    $("rate").textContent = wpm + " كلمة/د";
    $("speed").value = wpm;
    $("empty").hidden = !!data;
    $("prev").disabled = locked || !index;
    $("next").disabled = locked || index >= data.items.length - 1;
    for (const key of ["restart", "up", "down", "speed", "blank", "advance"]) $(key).disabled = locked;
    for (const key of ["toggle", "seek"]) $(key).disabled = locked || !count || blank;
    $("open").disabled = follower();
    $("chooseMadar").hidden = !data || fileMode;
    $("chooseMadar").disabled = follower();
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
  function load(raw, local = true) {
    const script = validate(raw);
    if (local && remote) disconnect();
    data = script;
    playing = false;
    // Loading another script must not unblank a glass the operator has hidden.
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
    setStory(script.active);
    if (local) {
      for (const [key, w] of screens) sendScreen(key, w, true);
      update();
    }
  }
  function update() {
    tick = clock();
    version++;
    controls();
    if (!screenId) publishScreens();
    if (remote?.role === "host") sendPosition();
  }
  function command(action, value) {
    if (!data || follower()) return;
    if (action === "select" || action === "prev" || action === "next") {
      const dest = action === "select" ? value : index + (action === "next" ? 1 : -1);
      if (dest < 0 || dest >= data.items.length) return;
      playing = false;
      setStory(dest);
    } else if (action === "play") {
      if (!count || blank) return;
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
    } else return;
    update();
  }
  function advanceClock() {
    const now = clock();
    if (playing) {
      word = Math.min(count, word + (Math.max(0, now - tick) * wpm) / 60000);
      if (word >= count) {
        if (!follower() && settings.advance && index + 1 < data.items.length) {
          setStory(index + 1);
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
    screenPorts
      .get(id)
      ?.postMessage({ type: "prompt:frame", id, settings, state: state(), script: init ? data : undefined });
  }
  function publishScreens() {
    for (const [id, w] of screens) sendScreen(id, w);
    if (!remote && !screenId && !portable && !$("connection").classList.contains("warn")) {
      $("connection").textContent = screens.size ? "شاشات العرض · " + screens.size : "";
    }
  }
  if (screenId) {
    document.body.classList.add("presenter", "black");
    let last = clock();
    const channel = new MessageChannel();
    channel.port1.onmessage = (e) => {
      if (e.data?.type !== "prompt:frame" || e.data.id !== screenId) return;
      if (e.data.script) load(e.data.script, false);
      if (!data) return;
      last = clock();
      const opts = e.data.settings;
      if (Object.keys(settings).some((k) => settings[k] !== opts[k])) {
        Object.assign(settings, opts);
        view();
      }
      apply(e.data.state);
    };
    opener?.postMessage({ type: "prompt:ready", id: screenId }, target, [channel.port2]);
    setInterval(() => {
      if (!opener || opener.closed || clock() - last > 3600) {
        playing = false;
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
      screenPorts.set(e.data.id, e.ports[0]);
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
      if (document.hidden && playing) advanceClock();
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
  // Hosted reads use the signed-in browser session. The portable window
  // handles its own login and passes only the selected copy to the page.
  function catalog() {
    const form = $("catalogForm"),
      panel = $("catalog"),
      list = $("shows"),
      note = $("catalogNote");
    let current = null;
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
          load(value);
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
          ? "افتح النص مجددًا عند تعديله في مدار."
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
  }
  function desktop() {
    const client = crypto.randomUUID();
    let ack = 0;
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
    async function receive() {
      if (closing) return;
      try {
        const r = await fetch("./control", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ client, ack, playing, blank, wpm, title: data ? storyName(index) : "" }),
          signal: AbortSignal.timeout(1800),
        });
        if (r.status === 409) {
          command("pause");
          netLabel("انتقل التحكم إلى نافذة أخرى", true);
          return;
        }
        if (!r.ok) throw new Error("desktop");
        for (const entry of (await r.json()).commands) {
          if (!Number.isSafeInteger(entry.id) || entry.id <= ack) continue;
          if (entry.action === "load") {
            try {
              load(entry.script);
              $("notice").hidden = true;
              document.querySelector("dialog[open]")?.close();
            } catch {
              notice("تعذّر فتح النسخة من مدار. تحقّق من النص ثم أعد المحاولة.");
            }
          } else command(entry.action);
          ack = entry.id;
        }
        netLabel("كنترول ويندوز");
      } catch {
        if (playing) command("pause");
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
    for (const k of Object.keys(settings))
      $(k).oninput = () => {
        settings[k] = typeof settings[k] === "boolean" ? $(k).checked : Number($(k).value);
        try {
          localStorage.setItem("madar.prompter.display.v1", JSON.stringify(settings));
        } catch {}
        view();
        publishScreens();
      };
    $("full").onclick = full;
    const toggle = () => command(playing ? "pause" : "play");
    $("toggle").onclick = toggle;
    $("blank").onclick = () => command(blank ? "show" : "black");
    for (const [k, a] of Object.entries({
      prev: "prev",
      next: "next",
      restart: "restart",
      down: "slower",
      up: "faster",
    }))
      $(k).onclick = () => command(a);
    $("speed").oninput = (e) => command("speed", Number(e.target.value));
    $("seek").oninput = (e) => command("seek", (count * Number(e.target.value)) / 1000);
    window.addEventListener("keydown", (e) => {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        document.querySelector("dialog[open]") ||
        e.target.matches("input,textarea,select")
      )
        return;
      if (e.key === " " && e.target.matches("button")) return;
      const act = {
        " ": playing ? "pause" : "play",
        ArrowRight: "prev",
        ArrowLeft: "next",
        ArrowUp: "faster",
        ArrowDown: "slower",
        Home: "restart",
      }[e.key];
      if (!act) return;
      e.preventDefault();
      if (!e.repeat || act === "faster" || act === "slower") command(act);
    });
    const stage = $("stage");
    const perPixel = () =>
      count / (Math.max(1, lines.length) * parseFloat(getComputedStyle($("paper")).lineHeight));
    stage.addEventListener(
      "wheel",
      (e) => {
        if (e.ctrlKey || !count || follower()) return;
        e.preventDefault();
        command("seek", word + e.deltaY * (e.deltaMode ? 18 : 1) * perPixel());
      },
      { passive: false },
    );
    let drag;
    stage.onpointerdown = (e) => {
      if (!count || follower() || !e.isPrimary || e.button !== 0) return;
      command("pause");
      stage.setPointerCapture(e.pointerId);
      drag = { y: e.clientY, word, id: e.pointerId };
    };
    stage.onpointermove = (e) => {
      if (drag?.id === e.pointerId) command("seek", drag.word + (drag.y - e.clientY) * perPixel());
    };
    stage.onlostpointercapture = () => {
      drag = null;
    };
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
      disconnect();
      for (const win of screens.values()) win.close();
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) location.reload();
    });
  }
  if (!screenId) input();
  view();
  controls();
  new ResizeObserver(measure).observe($("stage"));
  document.fonts.ready.then(measure);
  document.addEventListener("visibilitychange", () => {
    tick = clock();
  });
  requestAnimationFrame(frame);
})();
