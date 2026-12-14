import { expect, it } from 'vitest';
import { guestCsvRows, guestExportRows, mapGuestSheet, reviewGuestRows } from '../../src/shared/guestTransfer';
import { toCsv } from '../../src/shared/csv';

it('round-trips guest text with Arabic punctuation, leading phone zeros and embedded newlines', () => {
  const guest = { fullName: 'رنا "عبد الله"', organization: 'أفق, الأبحاث', phone: '+970 005566779', notes: 'صباحًا\nبعد العاشرة' };
  const csv = toCsv(guestExportRows([guest], true));
  const rows = mapGuestSheet(guestCsvRows(csv));
  expect(rows[0].guest).toMatchObject(guest);
  expect(toCsv(guestExportRows([guest], false))).not.toContain('970');
});

it('recognises semicolon exports and blocks ambiguous columns or incomplete quotes', () => {
  const rows = mapGuestSheet(guestCsvRows('name;phone;institution\n"رنا";00970555555555;جامعة'));
  expect(rows[0]).toMatchObject({ row: 2, guest: { fullName: 'رنا', phone: '00970555555555', organization: 'جامعة' } });
  expect(() => mapGuestSheet(guestCsvRows('هاتف,اسم الجهة\n123,مؤسسة'))).toThrow();
  expect(() => mapGuestSheet(guestCsvRows('name,الاسم الكامل\nهاني,خالد'))).toThrow();
  expect(() => guestCsvRows('name,phone\n"رنا,0123')).toThrow();
});

it('flags invalid email domains before the save and handles Excel rows with sparse columns', () => {
  const list = mapGuestSheet([{ row: 1, cells: { A: 'الاسم', F: 'البريد' } },
    { row: 6, cells: { A: 'محررة', F: 'guest@-domain.invalid' } }]);
  expect(reviewGuestRows(list, [])).toMatchObject([{ row: 6, status: 'invalid' }]);
});

it('classifies duplicates by normalized name and organization, phone, or email without conflating namesakes', () => {
  const list = mapGuestSheet(guestCsvRows('الاسم,الجهة,الهاتف,البريد الإلكتروني\nأحمد,جامعة,,\nاحمد,البلدية,+970555555555,\nباسل,,٠٠٩٧٠٥٥٥٥٥٥٥٥٥,\nإيمان,,,A@example.org\nهند,,12a,\n,,,,'));
  const result = reviewGuestRows(list, [{ fullName: 'احمد', organization: 'جامعه', email: 'a@example.org' }]);
  expect(result.map(row => row.status)).toEqual(['duplicate','ready','duplicate','duplicate','invalid']);
});
