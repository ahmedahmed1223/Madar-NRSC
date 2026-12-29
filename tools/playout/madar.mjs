// Electron main process only. Node fetch has no shared browser cookie jar.
// The renderer selects an authorized row, never an arbitrary URL or upload.
const invalid = 'تلقّى المشغّل ردًا غير صالح من مدار.';
const unsupported = 'هذه النسخة من خادم مدار لا تدعم قوائم التشغيل. حدّث خادم مدار ثم أعد المحاولة.';
const unavailable = 'حدّث القوائم ثم اختر المادة مجددًا.';
const maxLists = 12;
const maxRows = 10000; // Same upper bound as the local media library.
const reselect = 'أعد اختيار القائمة من مدار. تتذكّر الجلسة آخر ' + maxLists + ' قائمة مستخدمة بحدّ ' +
  maxRows + ' مادة قابلة للتنزيل. تُمسح الاختيارات عند الخروج.';
const errors = new Map([
  ['TOTP_REQUIRED', 'أدخل رمز التحقق من تطبيق المصادقة.'],
  ['TOTP_INVALID', 'راجع رمز التحقق من تطبيق المصادقة.'],
  ['TOTP_POLICY', 'يتطلّب الحساب إعداد التحقق بخطوتين في مدار.'],
  ['INVALID_CREDENTIALS', 'راجع البريد الإلكتروني وكلمة المرور.'],
  ['INACTIVE', 'هذا الحساب موقوف. راجع مدير النظام.'],
  ['TEMP_PASSWORD_EXPIRED', 'انتهت صلاحية كلمة المرور المؤقتة. راجع مدير النظام.'],
  ['PASSWORD_CHANGE_REQUIRED', 'غيّر كلمة المرور في مدار ثم سجّل الدخول مجددًا.'],
  ['SHARE_FETCHING', 'ينتظر مدار جلب الملف من المجلّد المشترك. أعد المحاولة لاحقًا.'],
  ['PRIMARY_MEDIA_UNAVAILABLE', 'تعذّر الوصول إلى ملف التخزين الخارجي. أعد المحاولة لاحقًا.'],
  [401, 'سجّل الدخول إلى مدار مجددًا.'],
  [403, 'تحقّق من صلاحية عرض الرانداون والوسائط ومن نطاق الحساب والمحطة.'],
  [404, 'لم تعد المادة متاحة لهذا الحساب. حدّث القوائم.'],
  [409, 'تغيّرت القائمة أو حالة المواد. حدّث القوائم واخترها مجددًا.'],
  [413, 'تجاوزت القائمة الحدّ المسموح به.'],
  [423, 'الحساب مقفل مؤقتًا. أعد المحاولة لاحقًا.'],
  [429, 'تكرّرت الطلبات. انتظر قليلًا قبل المحاولة.'],
]);
class Refusal extends Error {}
function check(condition, reason = invalid) {
  if (!condition) throw new Refusal(reason);
}

// The same canonical origins accepted by the 10.4 Windows controllers.
function checkedOrigin(value) {
  const reason = 'أدخل عنوان HTTPS الأساسي فقط. يُقبل HTTP على هذا الجهاز وحده.';
  check(typeof value === 'string' && value.length <= 320 &&
    /^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?\/?$/i.test(value) && URL.canParse(value), reason);
  const url = new URL(value);
  const raw = value.toLowerCase().replace(/\/$/, '');
  check(url.port !== '0' && !url.hostname.endsWith('.') &&
    (raw === url.origin || raw === url.origin + (url.protocol === 'https:' ? ':443' : ':80')) &&
    (url.protocol === 'https:' || ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)), reason);
  return url.origin;
}

async function readJson(response) {
  const limit = 8 * 1024 * 1024;
  check(response.body && !(Number(response.headers.get('content-length')) > limit), errors.get(413));
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    check(total <= limit, errors.get(413));
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total)));
  } catch { throw new Refusal(invalid); }
}

function display(value) {
  check(typeof value === 'string' && value.trim() && value.length <= 240 &&
    !/[<>\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|\b(?:file|javascript|https?|data):/iu.test(value));
  return value;
}

function rows(data, query) {
  check(data && query.date === data.date && query.kind === data.kind && Array.isArray(data.items) && data.items.length <= 5000);
  const result = new Map();
  for (const item of data.items) {
    check(item && typeof item.id === 'string' && !result.has(item.id));
    const { id, version, time = '', reference, duration, kind, downloadable } = item;
    const title = display(item.title);
    if (query.id === undefined) {
      check(/^[\w.:-]{1,128}$/.test(id) && typeof version === 'string' && /^[a-f0-9]{64}$/.test(version) &&
        typeof time === 'string' && (!time || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)));
      result.set(id, { id, title, time, version });
    } else {
      check(/^[\w.:-]{1,257}$/.test(id) && typeof reference === 'string' && /^[\w-][\w.-]{0,127}$/.test(reference) &&
        ['video', 'image', 'audio'].includes(kind) && Number.isFinite(duration) && duration > 0 && duration <= 86400 &&
        typeof downloadable === 'boolean');
      result.set(id, { id, title, reference, kind, duration, downloadable, mediaName: display(item.mediaName) });
    }
  }
  return result;
}

function media(response, item, mediaType) {
  const disposition = response.headers.get('content-disposition') ?? '';
  const match = /^attachment;\s*filename\*=UTF-8''([^;]+)$/i.exec(disposition);
  const size = Number(response.headers.get('x-madar-media-size'));
  check(response.body && match && mediaType.startsWith(item.kind + '/') &&
    /^(?:image\/(?:png|jpe?g|webp|gif|avif|bmp)|(?:video|audio)\/[a-z0-9.+-]+)$/.test(mediaType) &&
    Number.isSafeInteger(size) && size > 0 && !response.headers.has('content-range') &&
    (!response.headers.has('content-length') || Number(response.headers.get('content-length')) === size));
  let filename;
  try { filename = display(decodeURIComponent(match[1])); } catch { throw new Refusal(invalid); }
  check(!/[:*?"|]|[. ]$/.test(filename));
  return { ok: true, body: response.body, filename, mediaType, size };
}

function sameShow(a, b) {
  return a.kind === b.kind && a.date === b.date && a.id === b.id;
}

// Keep only identifiers and the expected MIME family. Transfer authorization
// always belongs to the server, including after switching local playlists.
function remember(session, selection) {
  const others = session.recent.filter(entry => !sameShow(entry, selection));
  if (selection.items.size) others.unshift(selection);
  let count = 0;
  session.recent = others.slice(0, maxLists).filter(entry => (count += entry.items.size) <= maxRows);
}

async function request(session, path, { body, item, query, closing = false } = {}) {
  const login = path === 'auth/login';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), closing ? 3000 : item ? 60000 : 15000);
  const payload = body && Buffer.from(JSON.stringify(body));
  let response;
  try {
    response = await fetch(session.origin + '/api/v1/' + path, {
      method: payload ? 'POST' : 'GET', body: payload, cache: 'no-store', redirect: 'manual',
      signal: closing ? controller.signal : AbortSignal.any([session.stop.signal, controller.signal]),
      headers: {
        'X-NRCS-Client': 'web', Origin: session.origin, Accept: item ? '*/*' : 'application/json',
        ...(payload && { 'Content-Type': 'application/json; charset=utf-8' }),
        ...(!login && { Cookie: session.cookie }),
      },
    });
    const { headers, status } = response;
    check(status < 300 || status >= 400, 'رُفضت إعادة التوجيه. أدخل عنوان الخادم النهائي.');
    if (closing) { await response.body?.cancel(); return; }
    const type = headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
    if (!login && (status === 200 || status === 404)) check(headers.get('x-madar-playout') === '1', unsupported);
    if (item && status === 200) return media(response, item, type);
    const data = type === 'application/json' ? await readJson(response) : null;
    if (status !== 200 || data?.success === false) {
      const code = errors.has(data?.code) ? data.code : status;
      if (!login && (status === 401 || code === 'PASSWORD_CHANGE_REQUIRED')) session.expired = true;
      if (query && [403, 404, 409].includes(status)) {
        session.recent = session.recent.filter(entry => query.id ? !sameShow(entry, query) :
          entry.date !== query.date || entry.kind !== query.kind);
      }
      throw new Refusal(errors.get(code) || 'تعذّر إتمام الطلب في مدار.');
    }
    check(data);
    if (login) {
      const cookies = headers.getSetCookie().filter(header => /^nrcs_sid=[\w-]{43}(?:;|$)/.test(header));
      check(cookies.length === 1 && data.success === true, 'تعذّر إثبات جلسة مدار.');
      session.cookie = cookies[0].split(';')[0];
      check(!data.mustChangePassword, errors.get('PASSWORD_CHANGE_REQUIRED'));
    }
    return data;
  } catch (error) {
    await response?.body?.cancel().catch(() => {});
    if (error instanceof Refusal) throw error;
    throw new Refusal(controller.signal.aborted || session.stop.signal.aborted ? 'انتهت مهلة الطلب أو أُلغي.' :
      'تعذّر الاتصال بمدار. راجع عنوان الخادم والشبكة والشهادة.');
  } finally {
    payload?.fill(0);
    clearTimeout(timeout);
  }
}

export function createMadarLink() {
  let active;
  async function logout(session) {
    if (!session) return;
    if (active === session) active = undefined;
    session.stop.abort();
    session.recent = [];
    session.catalog = undefined;
    if (session.cookie) await request(session, 'auth/logout', { body: {}, closing: true }).catch(() => {});
    session.cookie = undefined;
  }
  return async function link(action, params = {}) {
    if (action === 'logout') { await logout(active); return { ok: true }; }
    if (active?.busy) return { ok: false, error: 'انتظر اكتمال الطلب الجاري.' };
    let session = active;
    const login = action === 'login';
    if (login && active) return { ok: false, error: 'سجّل الخروج قبل تبديل الحساب أو الخادم.' };
    try {
      check(params && typeof params === 'object' && !Array.isArray(params));
      if (login) {
        const { origin, email, password, totp = '' } = params;
        check(typeof email === 'string' && email.trim() && email.length <= 320 && typeof password === 'string' &&
          password.length && password.length <= 4096 && typeof totp === 'string' && totp.length <= 16, 'راجع بيانات تسجيل الدخول.');
        active = session = { origin: checkedOrigin(origin), stop: new AbortController(), busy: true, recent: [] };
        await request(session, 'auth/login', { body: { email: email.trim(), password, totp: totp.trim(), rememberMe: false } });
        check(active === session, errors.get(401));
        return { ok: true };
      }
      check(session?.cookie, errors.get(401));
      session.busy = true;
      const { date, kind, id, itemId, reference } = params;
      const read = (path, query, item) => request(session, 'playout/' + path + '?' + new URLSearchParams(query), { item, query });
      if (action === 'catalog') {
        session.catalog = undefined;
        check(['bulletin', 'episode'].includes(kind) && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
          Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date, 'حدّد نوع القائمة والتاريخ.');
        const query = { date, kind };
        const items = rows(await read('catalog', query), query);
        check(active === session, errors.get(401));
        session.recent = session.recent.filter(entry => entry.date !== date || entry.kind !== kind ||
          items.get(entry.id)?.version === entry.version);
        session.catalog = { date, kind, items };
        return { ok: true, items: [...items.values()] };
      }
      if (action === 'download') {
        const saved = session.recent.find(entry => sameShow(entry, params) && entry.version === params.version);
        check(saved, reselect);
        const item = saved.items.get(itemId);
        check(item && item.reference === reference, unavailable);
        const result = await read('download', { id, kind, date, version: saved.version, itemId, reference }, item);
        check(active === session, errors.get(401));
        remember(session, saved);
        return result;
      }
      check(action === 'rundown', unavailable);
      const catalog = session.catalog;
      const selected = catalog?.items.get(id);
      check(selected && catalog.date === date && catalog.kind === kind &&
        (params.version === undefined || params.version === selected.version), unavailable);
      const query = { id, kind, date, version: selected.version };
      const data = await read('rundown', query);
      check(active === session && data.id === id && data.version === selected.version && data.title === selected.title);
      const items = rows(data, query);
      check(items.size);
      const downloadable = new Map();
      for (const row of items.values()) {
        if (row.downloadable) downloadable.set(row.id, { reference: row.reference, kind: row.kind });
      }
      remember(session, { ...query, items: downloadable });
      return { ok: true, title: selected.title, items: [...items.values()] };
    } catch (error) {
      if (login || session?.expired) await logout(session);
      return { ok: false, error: error instanceof Refusal ? error.message : invalid };
    } finally {
      if (session) session.busy = false;
    }
  };
}
