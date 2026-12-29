// Runs in the desktop supervisor. Arming is session-only. Never replay a missed
// trigger after sleep or a renderer restart, even if the workstation clock jumps.
export function createScheduler({ send, notify, read, now = Date.now, every = setInterval, cancel = clearInterval }) {
  let pending = [],
    timer,
    recent = [],
    nextRun = 0,
    issued = new Set();
  let dispatchedFrom;
  const snapshot = () => ({
    armed: timer != null,
    recent: recent.slice(),
    events: pending.map(({ rows, ...event }) => event),
  });
  const update = () => {
    const s = snapshot();
    notify(s);
    return s;
  };
  function disarm() {
    if (timer != null) cancel(timer);
    nextRun++;
    timer = undefined;
    pending = [];
    dispatchedFrom = undefined;
    return update();
  }
  function note(ev, result) {
    recent = [{ id: ev.id, title: ev.title, at: ev.at, result }, ...recent].slice(0, 24);
    update();
  }
  function tick() {
    const time = now();
    let dispatched = false;
    while (pending.length && pending[0].at <= time) {
      const ev = pending.shift();
      issued.add(ev.id + ':' + ev.at);
      const s = read?.();
      if (time - ev.at > 2000) {
        note(ev, 'late');
        continue;
      }
      if (s?.mixer?.manualOwner || s?.mixer?.moving) {
        note(ev,'busy');
        continue;
      }
      if (!s || !['playing', 'paused', 'idle', 'held'].includes(s.state)) {
        note(ev, 'offline');
        continue;
      }
      const protect = ev.policy !== 'cut';
      // Each engine report is a new immutable snapshot. Never use the same
      // one twice or dispatch several cuts in a delayed timer callback.
      if (
        dispatched ||
        s === dispatchedFrom ||
        s.taking ||
        (protect &&
          (s.state === 'playing' ||
            s.state === 'paused' ||
            s.cueState === 'loading' ||
            (s.cueState === 'ready' && !s.cueAuto)))
      ) {
        note(ev, 'busy');
        continue;
      }
      const [row, ...following] = ev.rows;
      dispatched = true;
      dispatchedFrom = s;
      try {
        // Acknowledges dispatch only. The actual player reports decoder and programme state.
        Promise.resolve(send({ type: 'switch', row, following, protect })).then(
          (ok) => note(ev, ok === false ? 'rejected' : 'sent'),
          () => note(ev, 'rejected'),
        );
      } catch {
        note(ev, 'rejected');
      }
    }
    if (pending.length === 0) disarm();
    else update();
  }
  function configure(payload) {
    if (payload?.armed === false) return disarm();
    if (timer != null) throw Error('أوقف الجدولة قبل تعديل المواعيد.');
    const events = payload?.events;
    if (!payload?.armed || !Array.isArray(events) || !events.length || events.length > 100)
      throw Error('راجع المواعيد المحددة.');
    const stamp = now();
    const clean = events
      .map(({ id, title, listId, at, policy, rows }) => {
        if (
          typeof id !== 'string' ||
          !id ||
          id.length > 96 ||
          typeof title !== 'string' ||
          title.length > 256 ||
          !Number.isSafeInteger(at) ||
          at <= stamp ||
          at > stamp + 366 * 86400000 ||
          !['cut', 'protect'].includes(policy) ||
          issued.has(id + ':' + at)
        )
          throw Error('الموعد غير صالح أو سبق تنفيذه.');
        if (
          !Array.isArray(rows) ||
          !rows.length ||
          rows.length > 500 ||
          rows.some(
            (r) =>
              !r ||
              !r.src ||
              r.missing ||
              r.error ||
              !Number.isFinite(r.outSec) ||
              !(r.outSec > r.inSec) ||
              r.inSec < 0,
          )
        )
          throw Error('راجع جاهزية مواد الجدول.');
        return { id, title, listId, at, policy, rows };
      })
      .sort((a, b) => a.at - b.at);
    if (clean.some((ev, i) => i && ev.at - clean[i - 1].at < 1000)) throw Error('لا يمكن تشغيل مادتين في الموعد نفسه.');
    pending = clean;
    const run = ++nextRun;
    timer = every(() => {
      if (run === nextRun && pending.length && pending[0].at <= now()) tick();
    }, 100);
    return update();
  }
  return { snapshot, configure, disarm };
}
