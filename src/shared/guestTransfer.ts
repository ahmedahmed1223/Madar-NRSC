import type { Guest } from '../types';
import type { BulletinSheetRow } from './bulletinImport';
import { normalizeArabic } from './search';

const fields = {
  fullName: ['الاسم الكامل', 'الاسم', 'اسم الضيف', 'الاسم الكامل واللقب العلمي', 'name', 'full name', 'fullname'],
  organization: ['الجهة', 'اسم الجهة', 'المؤسسة', 'المؤسسة / الجهة', 'المؤسسة أو الجهة', 'organization', 'institution', 'company'],
  jobTitle: ['المسمى الوظيفي', 'الصفة', 'الوظيفة', 'job title', 'jobtitle', 'title'],
  specialty: ['التخصص', 'مجال التخصص', 'مجال التخصص والخبرة', 'specialty', 'speciality'],
  phone: ['الهاتف', 'رقم الهاتف', 'الجوال', 'phone', 'mobile', 'telephone'],
  email: ['البريد الإلكتروني', 'البريد', 'email', 'e-mail'],
  notes: ['ملاحظات', 'الملاحظات', 'notes'],
};
type GuestKey = keyof typeof fields;
export type GuestProfile = Pick<Guest, 'fullName'> & Partial<Pick<Guest, GuestKey>>;
export type GuestRow = { row: number; guest: GuestProfile };
export type GuestReview = GuestRow & { status: 'ready' | 'invalid' | 'duplicate'; issue?: string };
export const guestKeys = Object.keys(fields) as GuestKey[];
export const guestRowLimit = 1999;
export const organizationName = (name?: string) => name?.trim() || 'مستقل';

export function guestExportRows(guests: GuestProfile[], contacts: boolean) {
  const keys = contacts ? guestKeys : guestKeys.slice(0, 4);
  return [keys.map(key => fields[key][0]), ...guests.map(guest => keys.map(key => guest[key] || ''))];
}

/** One header row, with quoted delimiters, doubled quotes and multiline values. */
export function guestCsvRows(raw: string): BulletinSheetRow[] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const header = text.split('\n', 1)[0];
  const delimiter = header.includes('\t') ? '\t' : header.includes(';') ? ';' : ',';
  const result: BulletinSheetRow[] = [];
  let cells: Record<string, string> = {};
  let value = '', quoted = false, closed = false, column = 0, row = 1;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n';
    if (quoted) {
      if (c !== '"') value += c;
      else if (text[i + 1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === delimiter || c === '\n') {
      if (value.trim()) cells[String(column)] = value;
      value = '';
      closed = false;
      if (c === '\n') {
        if (Object.keys(cells).length) result.push({ row, cells });
        if (result.length > guestRowLimit + 1) throw new Error('قسّم الملف إلى أجزاء من 1999 ضيفًا كحد أقصى.');
        cells = {};
        column = 0;
        row++;
      } else if (++column >= 100) throw new Error('عدد الأعمدة كبير. استخدم نموذج الضيوف.');
    } else if (c === '"' && !value && !closed) quoted = true;
    else if (closed || c === '"') throw new Error('تحقق من علامات الاقتباس في الصف ' + row);
    else value += c;
  }
  if (quoted) throw new Error('علامة اقتباس غير مغلقة في الصف ' + row);
  return result;
}

export function mapGuestSheet([header, ...records]: BulletinSheetRow[]): GuestRow[] {
  const columns = new Map<GuestKey, string>();
  for (const [column, label] of Object.entries(header?.cells ?? {})) {
    const key = guestKeys.find(field => fields[field].some(name => normalizeArabic(name) === normalizeArabic(label)));
    if (!key) continue;
    if (columns.has(key)) throw new Error('تكرّر عمود ' + fields[key][0] + '. احتفظ بعمود واحد فقط.');
    columns.set(key, column);
  }
  if (!columns.has('fullName')) throw new Error('ضع عمود «الاسم الكامل» في صف العناوين أو استخدم النموذج.');
  if (!records.length || records.length > guestRowLimit) throw new Error('اختر ورقة تضم من 1 إلى 1999 ضيفًا بعد العناوين.');
  return records.map(({ row, cells }) => {
    const guest: GuestProfile = { fullName: '' };
    for (const [key, column] of columns) {
      const value = cells[column]?.trim() ?? '';
      guest[key] = key === 'phone' ? value.replace(/^'(?=\+)/, '') : value;
    }
    guest.organization = organizationName(guest.organization);
    return { row, guest };
  });
}

const phoneDigits = (phone?: string) => normalizeArabic(phone).replace(/[^\d]/g, '').replace(/^00/, '');
const limits = { fullName: 160, organization: 160, jobTitle: 160, specialty: 160, phone: 50, email: 254, notes: 2000 };

/** Match the email input used for individual guest edits. */
export function validGuestEmail(email: unknown): boolean {
  return typeof email === 'string' && /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(email);
}

function problem(guest: GuestProfile) {
  if (!guest.fullName.trim()) return 'الاسم مطلوب';
  for (const key of guestKeys) {
    if ((guest[key]?.length ?? 0) > limits[key]) return fields[key][0] + ' يتجاوز ' + limits[key] + ' حرفًا';
  }
  if (guest.email && !validGuestEmail(guest.email)) return 'بريد إلكتروني غير صالح';
  if (guest.phone && (!/^\+?[\d\s().-]+$/.test(normalizeArabic(guest.phone)) ||
    !/^\d{5,18}$/.test(phoneDigits(guest.phone)))) return 'رقم هاتف غير صالح';
}

export function reviewGuestRows(rows: GuestRow[], existing: GuestProfile[]): GuestReview[] {
  const seen = new Map<string, string>();
  function keys(guest: GuestProfile) {
    const phone = phoneDigits(guest.phone);
    return [
      ['name:' + JSON.stringify([normalizeArabic(guest.fullName), normalizeArabic(organizationName(guest.organization))]), 'الاسم والجهة'],
      [phone && 'phone:' + phone, 'رقم الهاتف'],
      [guest.email?.trim() ? 'email:' + guest.email.trim().toLowerCase() : '', 'البريد الإلكتروني'],
    ].filter(([key]) => key);
  }
  for (const guest of existing) for (const [key] of keys(guest)) seen.set(key, 'المكتبة');
  return rows.map(item => {
    const issue = problem(item.guest);
    if (issue) return { ...item, status: 'invalid', issue };
    const tokens = keys(item.guest);
    const duplicate = tokens.find(([key]) => seen.has(key));
    if (duplicate) return { ...item, status: 'duplicate', issue: duplicate[1] + ' يطابق سجلًا في ' + seen.get(duplicate[0]) };
    for (const [key] of tokens) seen.set(key, 'الصف ' + item.row);
    return { ...item, status: 'ready' };
  });
}
