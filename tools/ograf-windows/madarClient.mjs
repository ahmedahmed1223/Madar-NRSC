import { createHash, randomUUID } from 'node:crypto';
import { open, lstat } from 'node:fs/promises';
import { join } from 'node:path';

export const defaultMadar = 'https://aqwork.tech';
const maxZip = 104857600;
const maxJson = 2 * 1024 * 1024;
const base = '/api/v1/';
const path = 'graphics-control/ograf/';
const invalid = 'تلقّى المشغّل ردًا غير صالح من مدار.';
const messages = new Map([
  ['TOTP_REQUIRED','أدخل رمز التحقق من تطبيق المصادقة.'],
  ['TOTP_INVALID','أدخل رمز تحقق جديدًا من تطبيق المصادقة.'],
  ['TOTP_POLICY','يتطلّب حسابك إعداد التحقق بخطوتين في مدار.'],
  ['TEMP_PASSWORD_EXPIRED','انتهت صلاحية كلمة المرور المؤقتة. راجع مدير النظام.'],
  ['PASSWORD_CHANGE_REQUIRED','غيّر كلمة المرور في مدار ثم سجّل الدخول مجددًا.'],
  ['INVALID_CREDENTIALS','راجع البريد الإلكتروني وكلمة المرور.'],
  ['INACTIVE','هذا الحساب موقوف. راجع مدير النظام.'],
  [401,'انتهت الجلسة. سجّل الدخول مجددًا.'],
  [403,'لا يتيح حسابك الوصول إلى هذه المادة.'],
  [404,'لم تعد المادة متاحة أو لا يدعم الخادم استيراد الجرافيك.'],
  [409,'تغيّرت القائمة أو اعتمادها. حدّث النتائج واخترها مجددًا.'],
  [413,'تتجاوز الحزمة الحدّ المسموح به.'],
  [423,'الحساب مقفل مؤقتًا. أعد المحاولة لاحقًا.'],
  [429,'تكرّرت الطلبات. انتظر قليلًا قبل المحاولة.'],
]);
export class MadarError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

export function madarOrigin(value) {
  const reject = () => { throw new MadarError('أدخل عنوان HTTPS الأساسي فقط. يُقبل HTTP على هذا الجهاز وحده.'); };
  if (typeof value !== 'string' || value.length > 320 ||
      !/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?\/?$/i.test(value)) reject();
  let url;
  try { url = new URL(value); } catch { reject(); }
  const raw = value.toLowerCase().replace(/\/$/, '');
  if (url.port === '0' || url.hostname.endsWith('.') || (raw !== url.origin &&
      raw !== url.origin + (url.protocol === 'https:' ? ':443' : ':80')) ||
      (url.protocol === 'http:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname))) reject();
  return url.origin;
}

// The download can suggest a server, never an account or a saved session.
export async function initialMadarOrigin(directory) {
  const file = join(directory, 'madar-origin.json');
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > 2048) return defaultMadar;
    const handle = await open(file, 'r');
    try {
      const buffer = Buffer.alloc(2049);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== info.size) return defaultMadar;
      // Use the Windows installer schema, rejecting duplicates and escaped
      // properties so the two applications cannot interpret different hosts.
      const raw = buffer.toString('utf8', 0, bytesRead);
      const fields = raw.trim().slice(1, -1).split(',');
      const hint = JSON.parse(raw);
      if (fields.length === 2 && fields.some(field => /^\s*"version"\s*:\s*1\s*$/.test(field)) &&
          fields.some(field => /^\s*"origin"\s*:\s*"https?:\/\/[a-zA-Z0-9.:\[\]-]{1,312}"\s*$/.test(field))) {
        return madarOrigin(hint.origin);
      }
    } finally { await handle.close(); }
  } catch { /* Missing or invalid hint uses the visible default. */ }
  return defaultMadar;
}

async function bounded(response, limit) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new MadarError(messages.get(413));
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > limit) throw new MadarError(messages.get(413));
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,total);
}

function label(value, limit, optional = false) {
  if (typeof value !== 'string' || value.length > limit || (!optional && !value.trim()) ||
      /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value)) throw new MadarError(invalid);
  return value;
}

function checkedZip(bytes, sha256) {
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256) || !bytes.length ||
      bytes.length > maxZip || createHash('sha256').update(bytes).digest('hex') !== sha256.toLowerCase()) {
    throw new MadarError('لم تتطابق بصمة الحزمة. أعد طلبها من مدار.');
  }
  return { bytes, expected: sha256.toLowerCase() };
}

// This client lives exclusively in Electron's main process. Node's fetch has
// no shared browser cookie jar. Retain just this login's session in memory.
export class MadarClient {
  #server;
  #cookie;
  #items = new Map();
  #pending;
  #studioReader;
  #device = false;

  constructor(studioReader) { this.#studioReader = studioReader; }

  get signedIn() { return !!this.#cookie || this.#device; }
  cancel() { this.#pending?.abort(); }

  async #request(route, body, zip = false) {
    if (this.#pending) throw new MadarError('انتظر اكتمال الطلب الجاري.');
    const login = route === 'auth/login';
    if (!login && !this.signedIn) throw new MadarError(messages.get(401));
    const controller = this.#pending = new AbortController();
    const timeout = setTimeout(() => controller.abort(), zip ? 90000 : route === 'auth/logout' ? 3000 : 15000);
    const payload = body && Buffer.from(JSON.stringify(body));
    try {
      const response = await fetch(this.#server + base + route, {
        method: payload ? 'POST' : 'GET', redirect: 'manual', cache: 'no-store', signal: controller.signal,
        headers: { 'X-NRCS-Client': 'web', Origin: this.#server, Accept: zip ? 'application/zip' : 'application/json',
          ...(payload && { 'Content-Type': 'application/json; charset=utf-8' }),
          ...(!login && { Cookie: this.#cookie }) },
        body: payload,
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        throw new MadarError('رُفضت إعادة التوجيه. راجع عنوان الخادم النهائي في الإعدادات.');
      }
      if (login) {
        const sid = response.headers.getSetCookie().find(header => /^nrcs_sid=[\w-]{43}(?:;|$)/.test(header));
        this.#cookie = sid?.split(';')[0];
      }
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (zip && response.status === 200) {
        const expected = response.headers.get('x-madar-package-sha256')?.toLowerCase();
        if (type !== 'application/zip' || !expected || !/^[a-f0-9]{64}$/.test(expected)) {
          await response.body?.cancel();
          throw new MadarError('لم يرسل مدار حزمة وبصمة صالحتين. حدّث الخادم أو أعد المحاولة.');
        }
        return checkedZip(await bounded(response, maxZip), expected);
      }
      let data;
      if (type === 'application/json') {
        const raw = await bounded(response, maxJson);
        try { data = JSON.parse(raw.toString('utf8')); } catch { /* use status below */ }
      } else await response.body?.cancel();
      if (response.status !== 200 || data?.success === false) {
        if (response.status === 401 && !login) { this.#cookie = undefined; this.#items.clear(); }
        if ([403, 404, 409].includes(response.status)) this.#items.clear();
        const code = messages.has(data?.code) ? data.code : response.status;
        throw new MadarError(messages.get(code) ?? 'تعذّر إكمال الطلب في مدار.', code);
      }
      if (!data) throw new MadarError(invalid);
      return data;
    } catch (error) {
      if (error instanceof MadarError) throw error;
      throw new MadarError(controller.signal.aborted ? 'انتهت مهلة الطلب أو أُلغي.' :
        'تعذّر الاتصال بمدار. راجع عنوان الخادم والشبكة والشهادة.');
    } finally {
      clearTimeout(timeout);
      payload?.fill(0);
      this.#pending = undefined;
    }
  }

  async deviceCatalog(server, date, kind) {
    if (!this.#studioReader || this.#pending || this.signedIn) throw new MadarError('أنه الجلسة الحالية قبل تبديل الحساب.');
    this.#server = madarOrigin(server);
    this.#device = true;
    try { return await this.catalog(date, kind); }
    catch (error) { await this.logout(); throw error; }
  }

  async #readDevice(action, selection) {
    if (this.#pending) throw new MadarError('انتظر اكتمال الطلب الجاري.');
    const controller = this.#pending = new AbortController();
    const zip = action === 'playlist';
    const timeout = setTimeout(() => controller.abort(), zip ? 95000 : 20000);
    try {
      const { status, sha256, bytes } = await this.#studioReader({ origin: this.#server, action, ...selection },
        controller.signal, zip ? maxZip : maxJson);
      if (status === 401 || status === 403) {
        await this.logout();
        throw new MadarError('تحقّق من ربط الجهاز بهذا الخادم ومن صلاحياته عبر «اتصال مدار» في MadarGraphics.', status);
      }
      if (status !== 200) {
        if (status === 404 || status === 409) this.#items.clear();
        throw new MadarError(messages.get(status) ?? 'تعذّر إكمال طلب الجهاز. راجع الاتصال بمدار.', status);
      }
      if (zip) return checkedZip(bytes, sha256);
      const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!data) throw new MadarError(invalid);
      return data;
    } catch (error) {
      if (error instanceof MadarError || error.message === 'native') throw error;
      throw new MadarError(controller.signal.aborted ? 'انتهت مهلة الجهاز أو أُلغي الطلب.' :
        'تعذّرت قراءة رد الجهاز. راجع اتصال مدار وإصدار البرنامج.');
    } finally {
      clearTimeout(timeout);
      this.#pending = undefined;
    }
  }

  async #read(action, selection) {
    if (this.#device) return this.#readDevice(action, selection);
    try { return await this.#request(path + action + '?' + new URLSearchParams(selection), undefined, action === 'playlist'); }
    catch (error) {
      if (error.code === 'PASSWORD_CHANGE_REQUIRED') await this.logout();
      throw error;
    }
  }

  async login(server, { email, password, totp = '' }) {
    if (this.#pending || this.signedIn) throw new MadarError('سجّل الخروج أولًا لتغيير الحساب أو الخادم.');
    this.#server = madarOrigin(server);
    if (typeof email !== 'string' || !email.trim() || email.length > 320 ||
        typeof password !== 'string' || !password || password.length > 4096 ||
        typeof totp !== 'string' || totp.length > 16) throw new MadarError('راجع بيانات تسجيل الدخول.');
    try {
      const data = await this.#request('auth/login', { email: email.trim(), password, totp: totp.trim(), rememberMe: false });
      if (data.mustChangePassword) throw new MadarError(messages.get('PASSWORD_CHANGE_REQUIRED'));
      if (data.success !== true || !this.signedIn) throw new MadarError('تعذّر التحقّق من جلسة مدار.');
    } catch (error) { await this.logout(); throw error; }
  }

  async catalog(date,kind) {
    if (this.#pending) throw new MadarError('انتظر اكتمال الطلب الجاري.');
    this.#items.clear();
    if (!['bulletin','episode'].includes(kind) || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) {
      throw new MadarError('حدّد التاريخ ونوع القائمة.');
    }
    const data = await this.#read('catalog', { date, kind });
    if (data.date !== date || !Array.isArray(data.items) || data.items.length > 5000) throw new MadarError(invalid);
    const timeZone = label(data.timeZone,100);
    const entries = data.items.map(row => {
      if (!row || row.kind !== kind || !Number.isSafeInteger(row.version) || row.version < 1) throw new MadarError(invalid);
      return { key: randomUUID(), id: label(row.id,256), title: label(row.title,512),
        time: label(row.time ?? '',64,true), version: row.version, kind, date };
    });
    for (const row of entries) this.#items.set(row.key,row);
    return { timeZone, items: entries.map(({key,title,time}) => ({key,title,time})) };
  }

  async playlist(key) {
    const entry = this.#items.get(key);
    if (!entry) throw new MadarError('حدّث النتائج واختر القائمة المطلوبة.');
    const { date, kind, id, version, title } = entry;
    const result = await this.#read('playlist', { date, kind, id, version });
    return { ...result, archive: title.replace(/[\\/:*?"<>|]/g,' ').slice(0,100) + '.zip' };
  }

  async logout() {
    this.#device = false;
    try { if (this.#cookie) await this.#request('auth/logout',{}); }
    catch { /* Local sign-out still completes when the network goes away. */ }
    finally { this.#cookie = undefined; this.#items.clear(); this.#server = undefined; }
  }
}
